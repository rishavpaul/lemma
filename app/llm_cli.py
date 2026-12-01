"""Isolated subprocess adapters for subscription-backed structured model calls."""

import asyncio
import json
import math
import os
import shutil
import signal
import tempfile
import time
from pathlib import Path

from . import config

_children: set[asyncio.subprocess.Process] = set()
_JSON_ENVELOPE = {
    "type": "object",
    "properties": {"json": {"type": "string"}},
    "required": ["json"],
    "additionalProperties": False,
}


def _kill(proc: asyncio.subprocess.Process) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def kill_children() -> None:
    for proc in list(_children):
        _kill(proc)
    _children.clear()


def _decode(text: str):
    def reject_constant(value: str):
        raise ValueError(f"{value} is not JSON")

    return json.loads(text, parse_constant=reject_constant)


def _matches_type(value, name: str) -> bool:
    if name == "number":
        return type(value) is int or (type(value) is float and math.isfinite(value))
    if name == "integer":
        return type(value) is int or (type(value) is float and value.is_integer())
    types = {"object": dict, "array": list, "string": str, "boolean": bool, "null": type(None)}
    return type(value) is types.get(name)


def _schema_error(value, schema: dict | bool, path: str = "$") -> str | None:
    """Check Lemma's schema vocabulary, including nested properties and arrays."""
    if isinstance(schema, bool):
        return None if schema else f"{path} is disallowed"
    allowed = {"type", "properties", "required", "items", "enum", "const", "additionalProperties",
               "title", "description", "$schema", "$defs"}
    unsupported = schema.keys() - allowed
    if unsupported:
        return f"{path} uses unsupported schema keywords: {', '.join(sorted(unsupported))}"
    expected = schema.get("type")
    if expected and not any(_matches_type(value, name) for name in ([expected] if isinstance(expected, str) else expected)):
        return f"{path} must match type {expected}"
    if "enum" in schema and value not in schema["enum"]:
        return f"{path} must match an enum value"
    if "const" in schema and value != schema["const"]:
        return f"{path} must match the constant"
    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                return f"{path}.{key} is required"
        properties = schema.get("properties", {})
        extra = schema.get("additionalProperties", True)
        for key, item in value.items():
            rule = properties.get(key, extra)
            if error := _schema_error(item, rule, f"{path}.{key}" if key in properties else path):
                return error
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            if error := _schema_error(item, schema["items"], f"{path}[{index}]"):
                return error
    return None


def _codex_schema(schema: dict | bool) -> dict:
    """Close fully specified objects for the strict Responses API schema."""
    if isinstance(schema, bool):
        raise ValueError("boolean schema")
    strict = dict(schema)
    match schema.get("type"):
        case "object":
            properties = schema.get("properties", {})
            if set(properties) != set(schema.get("required", [])) or isinstance(schema.get("additionalProperties"), dict):
                raise ValueError("open object")
            strict["properties"] = {key: _codex_schema(rule) for key, rule in properties.items()}
            strict["additionalProperties"] = False
        case "array":
            strict["items"] = _codex_schema(schema.get("items", {}))
        case None:
            raise ValueError("unconstrained value")
    return strict


def _isolated_env(home: Path) -> dict[str, str]:
    # Use the real install on PATH, with no inherited CLI settings or session state.
    return {**{key: os.environ[key] for key in ("PATH", "USER", "LOGNAME", "LANG", "LC_ALL") if key in os.environ},
            "HOME": str(home), "TMPDIR": str(home)}


def _copy_auth(source: Path, target: Path) -> None:
    if source.is_file():
        target.parent.mkdir(mode=0o700, exist_ok=True)
        shutil.copyfile(source, target)
        target.chmod(0o600)


class _Backend:
    name: str

    def find(self) -> str | None:
        return shutil.which(self.name) or shutil.which(
            self.name, path=os.pathsep.join((str(Path.home() / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"))
        )

    async def once(self, kind: str, system: str, payload: str, schema: dict, model: str, timeout_s: int, web: bool) -> dict:
        # Import here because grader dispatches through the registry and owns the result contract.
        from .grader import _classify, _fail

        path = self.find()
        if not path:
            return _fail("other", f"{self.name} CLI not found", None, 0.0)
        started = time.monotonic()

        def duration() -> float:
            return time.monotonic() - started

        try:
            cwd = config.SANDBOX_DIR.resolve()
            cwd.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix=f"{self.name}-") as directory:
                home = Path(directory)
                env = _isolated_env(home)
                cmd, prompt = self._command(home, cwd, env, system, payload, schema, model, web)
                proc = await asyncio.create_subprocess_exec(
                    path, *cmd, cwd=cwd, env=env, start_new_session=True,
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                )
                _children.add(proc)
                io = asyncio.create_task(proc.communicate(prompt.encode()))
                try:
                    out, err = await asyncio.wait_for(asyncio.shield(io), timeout_s)
                except (TimeoutError, asyncio.CancelledError) as exc:
                    _kill(proc)
                    await io
                    if isinstance(exc, asyncio.CancelledError):
                        raise
                    return _fail("timeout", f"timed out after {timeout_s}s", None, duration())
                finally:
                    _children.discard(proc)

                stdout, stderr = out.decode(errors="replace"), err.decode(errors="replace")
                raw, result, error = self._response(home, stdout)
                if proc.returncode != 0 or error:
                    message = str(error or stderr.strip() or stdout.strip() or f"exit {proc.returncode}")
                    return _fail(_classify(message), message[:2000], raw, duration())
                if not isinstance(result, dict):
                    return _fail("schema", f"{self.name} did not return a JSON object", raw, duration())
                if error := _schema_error(result, schema):
                    return _fail("schema", error, raw, duration())
                return {"ok": True, "structured": result, "raw": raw, "error_kind": None, "error": None,
                        "duration_s": duration()}
        except OSError as exc:
            return _fail("other", f"{self.name} CLI: {exc}", None, duration())


class _Codex(_Backend):
    name = "codex"

    def _command(self, home, cwd, env, system, payload, schema, model, web):
        auth_home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
        cli_home = home / ".codex"
        _copy_auth(auth_home / "auth.json", cli_home / "auth.json")
        env["CODEX_HOME"] = str(cli_home)
        schema_file = home / "schema.json"
        try:
            output_schema = _codex_schema(schema)
        except ValueError:
            # Some tasks use arbitrary JSON as test input and output.
            output_schema = _JSON_ENVELOPE
            schema_file = home / "wrapped-schema.json"
            system += "\nReturn the object encoded as a JSON string in the json field. Inner JSON Schema:\n" + json.dumps(schema)
        schema_file.write_text(json.dumps(output_schema), encoding="utf-8")
        return [
            "--ask-for-approval", "never", *(["--search"] if web else ["-c", 'web_search="disabled"']),
            "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules",
            "--disable", "hooks", "--disable", "memories", "--disable", "shell_tool",
            "--disable", "multi_agent", "--disable", "skill_mcp_dependency_install",
            "-c", "project_doc_max_bytes=0",
            "-s", "read-only", "--skip-git-repo-check", "--json", "--output-schema", str(schema_file),
            "--output-last-message", str(home / "response.json"), "-C", str(cwd), f"--model={model}", "-",
        ], f"<system>\n{system}\n</system>\n\n{payload}"

    def _response(self, home: Path, stdout: str):
        raw, error, message = {}, None, None
        for line in stdout.splitlines():
            try:
                event = _decode(line)
            except ValueError:
                continue
            if not isinstance(event, dict):
                continue
            match event.get("type"):
                case "turn.completed":
                    raw["usage"] = event.get("usage")
                    error = None  # A transport error can be followed by a successful reconnect.
                case "turn.failed":
                    error = event.get("error", {}).get("message") or error
                case "error":
                    error = event.get("message") or error
                case "item.completed" if event.get("item", {}).get("type") == "agent_message":
                    message = event["item"].get("text")
        response = home / "response.json"
        if response.is_file():
            message = response.read_text(encoding="utf-8", errors="replace")
        try:
            result = _decode(message if isinstance(message, str) else stdout)
            if (home / "wrapped-schema.json").exists():
                result = _decode(result["json"]) if isinstance(result, dict) and isinstance(result.get("json"), str) else None
        except ValueError:
            result = None
        return raw, result, error


class _Grok(_Backend):
    name = "grok"

    def _command(self, home, cwd, env, system, payload, schema, model, web):
        auth_home = Path(os.environ.get("GROK_HOME") or Path.home() / ".grok")
        cli_home = home / ".grok"
        source = Path(os.environ.get("GROK_AUTH_PATH") or auth_home / "auth.json")
        _copy_auth(source, cli_home / "auth.json")
        env["GROK_HOME"] = str(cli_home)
        env["GROK_DISABLE_AUTOUPDATER"] = "1"
        return [
            "-p", "--verbatim", "--cwd", str(cwd), "--output-format", "json",
            # --json-schema is refused under Cursor-managed inference (the usual Grok login), so the schema goes in the prompt
            # and the reply is validated locally like every other backend.
            "--system-prompt-override", system + "\n\nReply with ONLY one JSON object (no code fence, no prose) that matches this JSON Schema:\n" + json.dumps(schema), "--no-memory", "--no-subagents", "--no-plan",
            "--permission-mode", "dontAsk", "--tools", "web_search,web_fetch" if web else "",
            *([] if web else ["--disable-web-search"]), f"--model={model}",
        ], payload

    def _response(self, home: Path, stdout: str):
        try:
            raw = _decode(stdout)
        except ValueError:
            return None, None, None
        if not isinstance(raw, dict):
            return None, None, None
        if raw.get("type") == "error":
            return raw, None, str(raw.get("message") or "Grok failed")
        if raw.get("is_error"):
            return raw, None, str(raw.get("result") or raw.get("error") or "Grok failed")
        if raw.get("type") != "result" and not {"sessionId", "structured_output", "structuredOutput"}.intersection(raw):
            return None, raw, None
        result = raw.get("structured_output", raw.get("structuredOutput", raw.get("result", raw.get("text"))))
        if isinstance(result, str):
            try:
                result = _decode(result)
            except ValueError:
                result = None
        return raw, result, None


CLI_BACKENDS = {"codex": _Codex(), "grok": _Grok()}
