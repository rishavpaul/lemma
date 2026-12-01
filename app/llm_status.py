"""Token-free backend discovery and shared validation for explicit model requests."""

import asyncio
import json
import os
import re
import time
import tomllib
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel

from . import config, db, grader, providers
from .llm_cli import CLI_BACKENDS

TTL_S = 600
CACHE_KEY = "llm_availability"
_snapshot: tuple[Path, dict] | None = None
_refresh_task: asyncio.Task | None = None
_refresh_path: Path | None = None


class ModelBody(BaseModel):
    model: Any = None


def _backend(state: str, detail: str, models: list[str], version: str | None = None,
             cost: str = "subscription") -> dict:
    return {"state": state, "detail": detail, "version": version, "cost": cost, "models": models}


async def _command(path: str, *args: str, env: dict | None = None) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        path, *args, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, env=env,
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=10)
    except (TimeoutError, asyncio.CancelledError):
        if proc.returncode is None:
            proc.kill()
        await proc.wait()
        raise
    return proc.returncode, out.decode(errors="replace").strip()


def claude_override() -> str:
    return os.path.expanduser(config.get_setting(db.connect(), "claude_path"))


def claude_path() -> str | None:
    try:
        return grader.find_claude(claude_override())
    except (OSError, RuntimeError):
        return None


async def _probe_claude() -> dict:
    models = list(config.MODEL_CHOICES)
    path = claude_path()
    if not path:
        return _backend("not_installed", "Claude CLI not found. Set its path in Settings.", models)
    version = None
    env = grader.clean_env()
    try:
        code, out = await _command(path, "--version", env=env)
        if code != 0 or not out:
            return _backend("error", "Could not read the Claude CLI version.", models)
        version = out.splitlines()[0]
        # The legacy health check sent a prompt. The CLI can report login status locally.
        _, out = await _command(path, "auth", "status", "--json", env=env)
        login = json.loads(out).get("loggedIn")
        if login is True:
            return _backend("ready", "Claude CLI is signed in.", models, version)
        if login is False:
            return _backend("not_signed_in", "Sign in with the Claude CLI.", models, version)
    except (OSError, TimeoutError, ValueError, AttributeError):
        pass
    return _backend("error", "Could not check Claude CLI availability.", models, version)


def _codex_models(home: Path) -> list[str]:
    try:
        value = tomllib.loads((home / "config.toml").read_text(encoding="utf-8")).get("model")
        if isinstance(value, str) and providers.valid_model_setting(f"codex:{value}"):
            return [value]
    except (OSError, ValueError):
        pass
    return ["gpt-5"]


def _grok_models(output: str) -> list[str]:
    output = re.sub(r"\x1b\[[0-9;]*m", "", output)
    default = re.search(r"^Default model:\s*([\w.:-]+)", output, re.MULTILINE)
    listed = re.findall(r"^\s*[-*]\s+([\w.:-]+)", output, re.MULTILINE)
    return list(dict.fromkeys([default[1] if default else "grok-4.7", *listed]))


async def _probe_cli(name: str) -> dict:
    home = Path(os.environ.get(f"{name.upper()}_HOME") or Path.home() / f".{name}")
    auth = home / "auth.json"
    models = ["grok-4.7"]
    env = None
    if name == "codex":
        models = _codex_models(home)
    else:
        auth = Path(os.environ.get("GROK_AUTH_PATH") or auth)
        env = {**os.environ, "GROK_DISABLE_AUTOUPDATER": "1"}
    path = CLI_BACKENDS[name].find()
    label = name.title()
    if not path:
        return _backend("not_installed", f"{label} CLI not found.", models)
    try:
        code, out = await _command(path, "--version", env=env)
        if code != 0 or not out:
            return _backend("error", f"Could not read the {label} CLI version.", models)
        version = out.splitlines()[0]
        signed_in = auth.is_file()
    except (OSError, TimeoutError):
        return _backend("error", f"Could not check {label} CLI availability.", models)
    if name == "grok" and signed_in:
        try:
            code, out = await _command(path, "models", env=env)
            if code == 0:
                models = _grok_models(out)
        except (OSError, TimeoutError):
            pass  # The catalog is optional. The backend can use its default model.
    if not signed_in:
        return _backend("not_signed_in", f"Sign in with the {label} CLI.", models, version)
    return _backend("ready", f"{label} CLI has a sign-in file.", models, version)


async def _probe_hosted() -> dict:
    models: dict[str, list[str]] = {name: [] for name in providers.PROVIDERS}
    conn = db.connect()
    for setting in config.DEFAULT_SETTINGS:
        if setting.startswith("model_"):
            backend, model = providers.parse_model(config.get_setting(conn, setting))
            if backend in models and not models[backend]:
                models[backend].append(model)
    try:
        keys = await asyncio.to_thread(providers.key_status)
    except (OSError, ValueError):
        return {name: _backend("error", "Could not check the API key.", choices, cost="metered")
                for name, choices in models.items()}
    return {
        name: _backend("ready", "API key configured.", choices, cost="metered") if keys[name]["configured"]
        else _backend("no_key", "Add an API key in Settings.", choices, cost="metered")
        for name, choices in models.items()
    }


async def _refresh(path: Path) -> dict:
    global _snapshot
    claude, codex, grok, hosted = await asyncio.gather(
        _probe_claude(), _probe_cli("codex"), _probe_cli("grok"), _probe_hosted(),
    )
    status = {"checked_at": time.time(), "ttl_s": TTL_S,
              "backends": {"claude": claude, "codex": codex, "grok": grok, **hosted}}
    if _refresh_task is asyncio.current_task():
        db.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (CACHE_KEY, json.dumps(status)))
        _snapshot = path, status
    return status


def _cached(path: Path) -> dict | None:
    global _snapshot
    if _snapshot and _snapshot[0] == path:
        return _snapshot[1]
    row = db.one("SELECT value FROM settings WHERE key=?", (CACHE_KEY,))
    if row:
        try:
            status = json.loads(row["value"])
            if isinstance(status["checked_at"], (int, float)) and set(status["backends"]) == {
                "claude", *CLI_BACKENDS, *providers.PROVIDERS,
            } and status["ttl_s"] == TTL_S:
                _snapshot = path, status
                return status
        except (ValueError, KeyError, TypeError):
            pass
    return None


def invalidate() -> None:
    global _snapshot, _refresh_task
    _snapshot = _refresh_task = None
    db.execute("DELETE FROM settings WHERE key=?", (CACHE_KEY,))


async def availability(*, refresh: bool = False, wait_for_fresh: bool = False) -> dict:
    global _refresh_task, _refresh_path
    path = config.DB_PATH
    cached = _cached(path)
    if cached and not refresh and time.time() - cached["checked_at"] < TTL_S:
        return cached
    if (not _refresh_task or _refresh_task.done() or _refresh_path != path
            or _refresh_task.get_loop() is not asyncio.get_running_loop()):
        _refresh_path = path
        _refresh_task = asyncio.create_task(_refresh(path))
    if cached and not (refresh or wait_for_fresh):
        return cached
    task = _refresh_task
    status = await asyncio.shield(task)
    if task is not _refresh_task:  # Settings changed while this probe was running.
        return await availability(wait_for_fresh=True)
    return status


def model_backend(model: str) -> str:
    return providers.parse_model(model)[0] or "claude"


async def require_model(model: Any, *, backend: str | None = None) -> str:
    if model is None:
        raise HTTPException(428, "model required")
    if not isinstance(model, str) or not (
        model in config.MODEL_CHOICES or re.fullmatch(r"claude-[^\s\x00]+", model)
        or providers.valid_model_setting(model)
    ):
        raise HTTPException(400, "unknown model")
    chosen = model_backend(model)
    if backend is not None and chosen != backend:
        raise HTTPException(400, f"Select a {backend} model.")
    status = (await availability(wait_for_fresh=True))["backends"][chosen]
    if status["state"] != "ready":
        raise HTTPException(400, status["detail"])
    return model


async def _request_model(request: Request) -> str:
    # Run before typed body validation so a missing model consistently returns 428.
    try:
        body = await request.json() if await request.body() else None
    except ValueError:
        raise HTTPException(400, "expected a JSON body") from None
    return await require_model(body.get("model") if isinstance(body, dict) else None)


RequestedModel = Annotated[str, Depends(_request_model)]


async def test_call(model: str, *, kind: str = "llm_test") -> dict:
    schema = {"type": "object", "properties": {"ok": {"type": "boolean"}},
              "required": ["ok"], "additionalProperties": False}
    result = await grader.run_claude(kind, "Reply with the structured output only.", "Return ok=true.",
                                     schema, model, 30, claude_override(), web=False)
    if not result["ok"]:
        return {"ok": False, "error_kind": result["error_kind"], "error": result["error"]}
    if result["structured"].get("ok") is not True:
        return {"ok": False, "error_kind": "schema", "error": "Unexpected test response."}
    return {"ok": True}
