"""Availability and consent through the API with local CLI stand-ins."""

import asyncio
import json
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app import config, db, deck_chat, grader, jobs, llm_status, main, providers, transcribe, tts
from app.llm_cli import CLI_BACKENDS

FAKE_CLI = """#!/bin/sh
case "$*" in
  --version) echo 'sample CLI 1.2' ;;
  'auth status --json') echo '{"loggedIn":true}' ;;
  models)
    echo 'Default model: grok-4.7'
    echo 'Available models:'
    echo '  * grok-4.7 (default)'
    echo '  - grok-4.6'
    echo '  - composer-2.5' ;;
  *) exit 73 ;;
esac
"""


class LlmGate(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(
            config, DATA_DIR=root, CONFIG_DIR=root / "config", DB_PATH=root / "coach.db", LOG_DIR=root / "logs",
            AUDIO_DIR=root / "audio", EXPORT_DIR=root / "exports", SANDBOX_DIR=root / "sandbox", CODE_DIR=root / "code",
        ))
        self.enterContext(patch.object(deck_chat, "TEXT_ROOT", root / "deck-text"))
        self.enterContext(patch.object(db, "_local", threading.local()))
        self.enterContext(patch.multiple(llm_status, _snapshot=None, _refresh_task=None))
        self.enterContext(patch.object(transcribe, "warm"))
        self.enterContext(patch.object(tts, "warm"))
        self.enterContext(patch.object(main, "setup_logging"))
        self.enterContext(patch.object(jobs, "start_workers", return_value=[]))
        self.inference = self.enterContext(patch.object(grader, "run_claude", new_callable=AsyncMock))
        self.old_health = self.enterContext(patch.object(grader, "check_health"))
        self.keys = self.enterContext(patch.object(providers, "key_status", return_value={
            "openrouter": {"configured": True, "hint": "never expose"},
            "groq": {"configured": False},
        }))
        self.codex = root / ".codex"
        self.grok = root / ".grok"
        self.enterContext(patch.dict(os.environ, {
            "CODEX_HOME": str(self.codex), "GROK_HOME": str(self.grok), "GROK_AUTH_PATH": str(self.grok / "auth.json"),
        }))
        for home in self.codex, self.grok:
            home.mkdir()
            (home / "auth.json").touch()
        (self.codex / "config.toml").write_text('model = "gpt-5.4"')
        self.cli = root / "cli"
        self.cli.write_text(FAKE_CLI)
        self.cli.chmod(0o700)
        self.claude_find = self.enterContext(patch.object(grader, "find_claude", return_value=str(self.cli)))
        for backend in CLI_BACKENDS.values():
            self.enterContext(patch.object(backend, "find", return_value=str(self.cli)))
        self.client = self.enterContext(TestClient(main.app))
        self.addCleanup(lambda: db.connect().close())

    def test_availability_cache_and_metadata_probes(self):
        c = self.client
        config.put_settings(db.connect(), {"model_holistic": "openrouter:default", "model_behavioral": "groq:choice"})
        status = c.get("/api/llm/availability").json()
        backends = status["backends"]
        self.assertEqual(status["ttl_s"], 600)
        self.assertEqual(backends["claude"]["models"], ["opus", "sonnet", "fable", "haiku"])
        self.assertEqual(backends["codex"]["models"], ["gpt-5.4"])
        self.assertEqual(backends["grok"]["models"], ["grok-4.7", "grok-4.6", "composer-2.5"])
        self.assertEqual(backends["openrouter"]["models"], ["default"])
        self.assertEqual(backends["groq"]["models"], ["choice"])
        for name in ("claude", "codex", "grok"):
            self.assertEqual((backends[name]["state"], backends[name]["cost"], backends[name]["version"]),
                             ("ready", "subscription", "sample CLI 1.2"))
        self.assertEqual(backends["openrouter"]["cost"], "metered")
        self.assertEqual(backends["groq"]["state"], "no_key")
        self.assertNotIn("never expose", str(status))
        stored = json.loads(config.get_setting(db.connect(), llm_status.CACHE_KEY))
        self.assertEqual(stored, {**status, "backends": {k: {f: x for f, x in v.items() if f != "limits"}
                                                          for k, v in status["backends"].items()}})

        (self.grok / "auth.json").unlink()
        (self.codex / "config.toml").unlink()
        self.claude_find.return_value = None
        self.assertEqual(c.get("/api/llm/availability?refresh=0").json(), status)
        with patch.object(llm_status, "_snapshot", None):
            self.assertEqual(c.get("/api/llm/availability").json(), status)
        self.keys.assert_called_once()
        fresh = c.get("/api/llm/availability?refresh=1").json()
        self.assertEqual(fresh["backends"]["claude"]["state"], "not_installed")
        self.assertEqual(fresh["backends"]["grok"]["state"], "not_signed_in")
        self.assertEqual(fresh["backends"]["codex"]["models"], ["gpt-5"])
        self.assertFalse(c.post("/api/health/recheck").json()["claude_ok"])
        self.old_health.assert_not_called()
        self.inference.assert_not_called()

    def test_stale_status_serves_while_a_single_refresh_runs(self):
        c = self.client
        old = c.get("/api/llm/availability").json()
        old["checked_at"] = time.time() - 601
        db.execute("UPDATE settings SET value=? WHERE key=?", (json.dumps(old), llm_status.CACHE_KEY))
        llm_status._snapshot = None

        async def check_refresh():
            release = asyncio.Event()
            probe = llm_status._probe_claude

            async def delayed():
                await release.wait()
                return await probe()

            with patch.object(llm_status, "_probe_claude", side_effect=delayed) as mocked:
                self.assertEqual(await llm_status.availability(), old)
                self.assertEqual(await llm_status.availability(), old)
                release.set()
                fresh = await llm_status.availability(wait_for_fresh=True)
                self.assertGreater(fresh["checked_at"], old["checked_at"])
                mocked.assert_awaited_once()

        c.portal.call(check_refresh)
        self.assertEqual(self.keys.call_count, 2)

    def test_gated_routes_reject_absent_model_and_unready_backend(self):
        retry = jobs.enqueue("grade_session", 1, model="sonnet")
        session = "/api/sessions/1"
        section = session + "/sections/scope"
        attempt = "/api/code/attempts/1"
        routes = [
            ("PUT", section + "/transcript", {"text": "some answer"}),
            ("POST", section + "/probe", None),
            ("PUT", section + "/probe/answer", {"text": "answer"}),
            ("DELETE", section + "/probe", None),
            ("POST", session + "/finish", None),
            ("POST", session + "/regrade", None),
            ("POST", f"/api/jobs/{retry}/retry", None),
            ("POST", "/api/code/generate", {"count": 1}),
            ("POST", "/api/code/problems/group-anagrams/generate", None),
            ("POST", attempt + "/coach", None),
            ("POST", attempt + "/review", None),
            ("POST", "/api/behavioral/questions/1/attempts", {"text": "answer"}),
            ("POST", "/api/decks/chat/chat", {"message": "why?"}),
            ("POST", "/api/plan_usage/refresh", None),
            ("POST", "/api/llm/test", {"backend": "groq"}),
        ]
        for verb, url, body in routes:
            with self.subTest(verb=verb, url=url):
                missing = self.client.request(verb, url, json=body)
                self.assertEqual((missing.status_code, missing.json()), (428, {"detail": "model required"}))
                for bad_model in ("default", "groq:no-key", "claude- x", 42):
                    rejected = self.client.request(verb, url, json={**(body or {}), "model": bad_model})
                    self.assertEqual(rejected.status_code, 400, rejected.text)
        self.assertEqual(self.client.put(section + "/transcript").status_code, 428)
        self.assertEqual(self.client.put(section + "/transcript", json={}).status_code, 428)
        self.assertEqual(len(db.rows("SELECT id FROM jobs")), 1)
        self.inference.assert_not_called()

    def test_model_is_pinned_on_the_row_and_used_by_the_worker(self):
        c = self.client
        qid = c.get("/api/questions").json()[0]["id"]
        sid = c.post("/api/sessions", json={"question_id": qid}).json()["id"]
        key = c.get("/api/framework").json()["sections"][0]["key"]
        sec = f"/api/sessions/{sid}/sections/{key}"
        self.assertEqual(c.put(sec + "/transcript", json={"text": "answer", "defer_grading": True}).json(), {"job_id": None})
        self.assertEqual(db.rows("SELECT id FROM jobs"), [])
        job_id = c.post(sec + "/probe", json={"model": "grok:grok-4.7"}).json()["job_id"]
        self.assertEqual(c.get(f"/api/jobs/{job_id}").json()["model"], "grok:grok-4.7")
        c.put("/api/settings", json={"model_section": "haiku"})
        self.inference.return_value = {"ok": True, "structured": {"question": "Why?", "hint": "Consider latency."}}

        async def run_probe():
            await jobs._run(jobs._claim(("probe",)))

        c.portal.call(run_probe)
        self.assertEqual(self.inference.await_args.args[4], "grok:grok-4.7")
        self.assertEqual(c.get(f"/api/jobs/{job_id}").json()["status"], "done")

    def test_explicit_batch_count_and_regrade(self):
        c = self.client
        self.assertEqual(c.post("/api/code/generate", json={"model": "sonnet"}).status_code, 400)
        r = c.post("/api/code/generate", json={"model": "codex:gpt-5.4", "count": 2})
        self.assertEqual(r.json(), {"queued": 2})
        self.assertEqual(db.rows("SELECT model FROM jobs"), [{"model": "codex:gpt-5.4"}] * 2)
        qid = c.get("/api/questions").json()[0]["id"]
        sid = c.post("/api/sessions", json={"question_id": qid}).json()["id"]
        key = c.get("/api/framework").json()["sections"][0]["key"]
        saved = c.put(f"/api/sessions/{sid}/sections/{key}/transcript", json={"text": "answer", "defer_grading": True})
        self.assertEqual(saved.status_code, 200)
        r = c.post(f"/api/sessions/{sid}/regrade", json={"model": "opus"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(db.rows("SELECT model FROM jobs WHERE type LIKE 'grade_%' ORDER BY id"), [{"model": "opus"}] * 2)

    def test_explicit_smoke_and_deck_chat_use_the_chosen_model(self):
        c = self.client
        self.inference.return_value = {"ok": True, "structured": {"ok": True}}
        r = c.post("/api/llm/test", json={"backend": "codex", "model": "codex:gpt-5.4"})
        self.assertEqual(r.json(), {"ok": True})
        self.inference.assert_awaited_once()
        self.assertEqual(self.inference.await_args.args[4], "codex:gpt-5.4")
        self.assertEqual(c.post("/api/llm/test", json={"backend": "claude", "model": "codex:gpt-5.4"}).status_code, 400)
        self.inference.return_value = {"ok": True, "structured": {"reply": "Use a bounded queue."}}
        r = c.post("/api/decks/chat/chat", json={"message": "why?", "model": "openrouter:chosen"})
        self.assertEqual(r.json(), {"reply": "Use a bounded queue."})
        self.assertEqual(self.inference.await_args.args[4], "openrouter:chosen")

    def test_jobs_from_before_model_consent_are_not_run(self):
        conn = db.connect()
        conn.execute("ALTER TABLE jobs DROP COLUMN model")
        jid = db.execute("INSERT INTO jobs(type,ref_id,created_at) VALUES('probe', 1, ?)", (time.time(),))
        db.init_schema()
        jobs.reset_running()
        job = jobs.get_job(jid)
        self.assertEqual((job["model"], job["status"], job["error_kind"]), (None, "failed", "consent"))
        r = self.client.post(f"/api/jobs/{jid}/retry", json={"model": "opus"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual((jobs.get_job(jid)["model"], jobs.get_job(jid)["status"]), ("opus", "queued"))
