"""Exercise the CLI adapters with local stand-ins for both executable protocols."""

import asyncio
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from textwrap import dedent
from unittest.mock import patch

from app import config, grader, providers
from app.llm_cli import CLI_BACKENDS, _children

SCHEMA = {
    "type": "object",
    "properties": {"answer": {"type": "array", "items": {"type": "integer"}}},
    "required": ["answer"],
    "additionalProperties": False,
}

FAKE = r'''
    import json
    import os
    import sys
    import time
    from pathlib import Path

    name = Path(sys.argv[0]).name
    args = sys.argv[1:]
    home = Path.home()
    cli_home = home / (".codex" if name == "codex" else ".grok")
    assert cli_home == Path(os.environ[f"{name.upper()}_HOME"])
    assert (cli_home / "auth.json").read_text() == "fake auth"
    assert not (cli_home / "config.toml").exists()
    assert "XAI_API_KEY" not in os.environ and "GROK_CONFIG" not in os.environ
    assert Path.cwd().name == "sandbox"
    assert "--model=test:model" in args
    prompt = sys.stdin.read()

    def arg(flag):
        return args[args.index(flag) + 1]

    if name == "codex":
        assert {"exec", "--ephemeral", "--ignore-user-config", "--ignore-rules"}.issubset(args)
        assert arg("-s") == "read-only" and arg("-C") == str(Path.cwd())
        assert prompt.startswith("<system>\nTest system.")
        schema = json.loads(Path(arg("--output-schema")).read_text())
        web = "--search" in args
    else:
        assert {"-p", "--no-memory", "--no-subagents", "--no-plan"}.issubset(args)
        system = arg("--system-prompt-override")
        assert system.startswith("Test system.") and "--json-schema" not in args
        assert arg("--output-format") == "json"
        assert arg("--permission-mode") == "dontAsk"
        schema = json.loads(system.split("JSON Schema:\n", 1)[1])
        web = "--disable-web-search" not in args
        assert arg("--tools") == ("web_search,web_fetch" if web else "")
    assert web == ("WEB_ON" in prompt)

    if "RATE_LIMIT" in prompt:
        print(json.dumps({"type": "error", "message": "429 too many requests"}))
        sys.exit(1)
    if "AUTH_ERROR" in prompt:
        print("Not logged in", file=sys.stderr)
        sys.exit(1)
    if "SLEEP" in prompt:
        Path("started").write_text(str(os.getpid()))
        time.sleep(30)
    data = {"answer": [True if "WRONG_TYPE" in prompt else 42]}
    if "EXTRA" in prompt:
        data["extra"] = "disallowed"
    if name == "codex" and "json" in schema.get("properties", {}):
        assert "Inner JSON Schema" in prompt
        data = {"json": json.dumps(data)}
    message = "{broken" if "BAD_JSON" in prompt else json.dumps(data)
    if name == "codex":
        Path(arg("--output-last-message")).write_text(message)
        print(json.dumps({"type": "turn.completed", "usage": {"input_tokens": 2}}))
    else:
        print(json.dumps({"text": message, "sessionId": "fake", "usage": {"input_tokens": 2}}))
'''


class CliTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.sandbox = root / "sandbox"
        bin_dir = root / "bin"
        bin_dir.mkdir()
        self.enterContext(patch.object(config, "SANDBOX_DIR", self.sandbox))
        auth_dir = root / "actual-config"
        auth_dir.mkdir()
        (auth_dir / "config.toml").write_text("user config", encoding="utf-8")
        (auth_dir / "auth.json").write_text("fake auth", encoding="utf-8")
        self.enterContext(patch.dict(os.environ, {
            "PATH": str(bin_dir), "CODEX_HOME": str(auth_dir),
            "GROK_AUTH_PATH": str(auth_dir / "auth.json"),
            "GROK_CONFIG": "user config", "XAI_API_KEY": "fake key",
        }))
        for name in CLI_BACKENDS:
            path = bin_dir / name
            path.write_text(f"#!{sys.executable}\n" + dedent(FAKE), encoding="utf-8")
            path.chmod(0o700)

    async def call(self, name, payload="Answer.", schema=SCHEMA, timeout=3, web=False):
        record = self.enterContext(patch.object(grader.db, "record_call"))
        result = await grader.run_claude("smoke", "Test system.", payload, schema, f"{name}:test:model", timeout, web=web)
        record.assert_called_once()
        self.assertEqual(record.call_args.args[1:4], (f"{name}:test:model", result["ok"], result["error_kind"]))
        self.assertEqual(set(result), {"ok", "structured", "raw", "error_kind", "error", "duration_s"})
        return result

    async def test_routes_both_backends_and_records_usage(self):
        for name, backend in CLI_BACKENDS.items():
            for web in (False, True):
                with self.subTest(name=name, web=web):
                    self.assertEqual(Path(backend.find()).name, name)
                    result = await self.call(name, "WEB_ON" if web else "Answer.", web=web)
                    self.assertTrue(result["ok"], result)
                    self.assertEqual(result["structured"], {"answer": [42]})
                    self.assertEqual(result["raw"]["usage"]["input_tokens"], 2)

    async def test_codex_handles_optional_properties(self):
        schema = {**SCHEMA, "required": []}
        result = await self.call("codex", schema=schema)
        self.assertEqual(result["structured"], {"answer": [42]})

    async def test_rejects_invalid_json_and_schema_mismatches(self):
        for name in CLI_BACKENDS:
            for payload in ("BAD_JSON", "WRONG_TYPE", "EXTRA"):
                with self.subTest(name=name, payload=payload):
                    result = await self.call(name, payload)
                    self.assertEqual(result["error_kind"], "schema", result)

    async def test_classifies_cli_errors(self):
        for name in CLI_BACKENDS:
            for payload, kind in (("RATE_LIMIT", "rate_limit"), ("AUTH_ERROR", "auth")):
                with self.subTest(name=name, kind=kind):
                    result = await self.call(name, payload)
                    self.assertEqual(result["error_kind"], kind, result)

    async def test_missing_cli(self):
        backend = CLI_BACKENDS["codex"]
        with patch.object(backend, "find", return_value=None):
            result = await self.call("codex")
        self.assertEqual(result["error_kind"], "other")
        self.assertIn("not found", result["error"])

    async def test_timeout_kills_child(self):
        result = await self.call("codex", "SLEEP", timeout=0.5)
        self.assertEqual(result["error_kind"], "timeout")
        self.assertFalse(_children)
        with self.assertRaises(ProcessLookupError):
            os.kill(int((self.sandbox / "started").read_text()), 0)

    async def test_shutdown_and_cancellation_kill_children(self):
        backend = CLI_BACKENDS["grok"]
        marker = self.sandbox / "started"
        for shutdown in (True, False):
            task = asyncio.create_task(backend.once("smoke", "Test system.", "SLEEP", SCHEMA, "test:model", 5, False))
            async with asyncio.timeout(3):
                while not marker.exists():
                    await asyncio.sleep(0.01)
            pid = int(marker.read_text())
            marker.unlink()
            if shutdown:
                grader.kill_children()
                self.assertEqual((await task)["error_kind"], "other")
            else:
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
            self.assertFalse(_children)
            with self.assertRaises(ProcessLookupError):
                os.kill(pid, 0)


class ModelSettingsTests(unittest.TestCase):
    def test_model_setting_values(self):
        with sqlite3.connect(":memory:") as conn:
            conn.execute("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)")
            for provider in (*CLI_BACKENDS, "groq", "openrouter"):
                value = f"{provider}:a/b:test"
                self.assertEqual(providers.parse_model(value), (provider, "a/b:test"))
                self.assertTrue(providers.valid_model_setting(value))
                config.put_settings(conn, {"model_section": value})
                self.assertEqual(config.get_setting(conn, "model_section"), value)
            for value in ("codex:", "grok:bad model", "grok:a\0", "unknown:test"):
                self.assertFalse(providers.valid_model_setting(value))
                with self.assertRaises(ValueError):
                    config.put_settings(conn, {"model_section": value})
            for value in (*config.MODEL_CHOICES, "claude-test"):
                config.put_settings(conn, {"model_section": value})
                self.assertEqual(providers.parse_model(value), (None, value))
