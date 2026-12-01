"""Limit readers and the recommender, with fixture files and a fake grok script. No model call."""

import json
import os
import stat
import tempfile
import threading
import time
import unittest
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

from app import config, db
from app import llm_limits as L

NOW = 1_800_000_000.0


def lim(used, resets=None, state=None):
    w = [{"name": "week", "used": used, "resets_at": resets, "as_of": NOW}]
    return {"windows": w, "headroom": 1 - used, "state": state or ("exhausted" if used >= .95 else "ok"), "note": ""}


def avail(**ready):
    models = {"claude": ["opus", "sonnet", "haiku"], "codex": ["gpt-6.2-sol"], "grok": ["grok-4.7", "grok-4.6"]}
    return {"backends": {k: {"state": "ready" if v else "not_installed", "models": models[k]} for k, v in ready.items()}}


class Readers(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(config, DATA_DIR=self.root, DB_PATH=self.root / "coach.db"))
        self.enterContext(patch.object(db, "_local", threading.local()))  # a fresh connection, dropped on cleanup
        db.init_schema()
        L._cache.clear()

    def test_claude_window_past_reset_counts_zero(self):
        db.record_plan_usage({"status": "allowed", "unifiedWindows": {
            "five_hour": {"utilization": 0.9, "resetsAt": NOW - 10}, "seven_day": {"utilization": 0.4, "resetsAt": NOW + 3600}}})
        got = L.read_claude(now=NOW + 1)
        self.assertEqual([w["used"] for w in got["windows"]], [0, 0.4])
        self.assertAlmostEqual(got["headroom"], 0.6)
        self.assertEqual(got["state"], "ok")

    def test_claude_unknown_and_not_allowed(self):
        self.assertEqual(L.read_claude()["state"], "unknown")
        db.record_plan_usage({"status": "rejected", "unifiedWindows": {"five_hour": {"utilization": 0.5, "resetsAt": time.time() + 99}}})
        self.assertEqual(L.read_claude()["state"], "exhausted")

    def test_codex_tail(self):
        home = self.root / "codex"
        d = home / "sessions/2026/12/01"
        d.mkdir(parents=True)
        rl = {"primary": {"used_percent": 75.0, "window_minutes": 300, "resets_at": NOW + 100},
              "secondary": {"used_percent": 53.0, "window_minutes": 10080, "resets_at": NOW + 5000}}
        (d / "rollout-a.jsonl").write_text("junk\n" + json.dumps({"payload": {"rate_limits": rl}}) + "\nnot json\n")
        with patch.dict(os.environ, {"CODEX_HOME": str(home)}):
            got = L.read_codex(now=NOW)
        self.assertEqual([w["used"] for w in got["windows"]], [0.75, 0.53])
        self.assertAlmostEqual(got["headroom"], 0.25)
        with patch.dict(os.environ, {"CODEX_HOME": str(self.root / "none")}):
            self.assertEqual(L.read_codex()["state"], "unknown")

    def fake_grok(self, body):
        bin_dir = self.root / "bin"
        bin_dir.mkdir(exist_ok=True)
        f = bin_dir / "grok"
        f.write_text(body)
        f.chmod(f.stat().st_mode | stat.S_IXUSR)
        return patch.dict(os.environ, {"PATH": f"{bin_dir}:{os.environ['PATH']}"})

    def test_grok_usage(self):
        resets = datetime.fromtimestamp(NOW + 7200, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        with self.fake_grok(f'#!/bin/sh\necho \'{{"status":"ok","usedPercent":87.4,"resetsAt":"{resets}"}}\'\n'):
            got = L.read_grok(now=NOW)
        self.assertAlmostEqual(got["windows"][0]["used"], 0.874)
        self.assertEqual(got["windows"][0]["resets_at"], NOW + 7200)
        self.assertEqual(got["state"], "low")
        with self.fake_grok("#!/bin/sh\nexit 3\n"):
            self.assertEqual(L.read_grok()["state"], "unknown")

    def test_failures_become_unknown_and_cache(self):
        with patch.dict(L.READERS, {"claude": lambda: 1 / 0}):
            got = L.limits_sync()
        self.assertEqual(got["backends"]["claude"]["state"], "unknown")


class Recommend(unittest.TestCase):
    ALL = avail(claude=1, codex=1, grok=1)

    def rec(self, task, lims, a=None, **kw):
        return L.recommend_from(task, a or self.ALL, {"backends": lims}, now=NOW, **kw)

    def test_exhausted_excluded(self):
        r = self.rec("code_review", {"claude": lim(.99), "codex": lim(.5), "grok": lim(.5)})
        self.assertEqual(r["model"], "codex:gpt-6.2-sol")
        self.assertNotIn("claude", r["reason"].split(",")[0])

    def test_heavy_picks_strongest_with_headroom(self):
        r = self.rec("code_review", {"claude": lim(.3), "codex": lim(.3), "grok": lim(.3)})
        self.assertEqual(r["model"], "opus")
        self.assertIn("70% left", r["reason"])

    def test_light_picks_adequate_with_most_headroom(self):
        r = self.rec("code_hint", {"claude": lim(.5), "codex": lim(.6), "grok": lim(.1)})
        self.assertEqual(r["backend"], "grok")
        self.assertNotEqual(r["model"], "grok:grok-4.7")  # saves the strong model

    def test_use_it_or_lose_it(self):
        l1 = {"claude": lim(.5, NOW + 99999), "codex": lim(.5, NOW + 3600), "grok": lim(.9, NOW + 99999)}
        self.assertEqual(self.rec("grade_section", l1)["backend"], "codex")

    def test_all_exhausted(self):
        r = self.rec("code_review", {k: lim(1.0) for k in ("claude", "codex", "grok")})
        self.assertIn("out of quota", r["reason"])
        r = self.rec("code_review", {k: lim(1.0) for k in ("claude", "codex", "grok")},
                     a={"backends": {**self.ALL["backends"], "groq": {"state": "ready", "models": ["x"]}}})
        self.assertEqual(r["backend"], "groq")

    def test_unknown_limits_count_half(self):
        unk = {"windows": [], "headroom": None, "state": "unknown", "note": ""}
        r = self.rec("code_review", {"claude": unk, "codex": unk, "grok": unk})
        self.assertEqual(r["model"], "opus")
        self.assertIn("unknown", r["reason"])

    def test_only_ready_backends(self):
        r = self.rec("code_review", {"claude": lim(.1), "codex": lim(.1), "grok": lim(.1)}, a=avail(claude=0, codex=0, grok=1))
        self.assertEqual(r["model"], "grok:grok-4.7")
        r = self.rec("code_review", {}, a=avail(claude=0, codex=0, grok=0))
        self.assertIsNone(r["model"])


if __name__ == "__main__":
    unittest.main()
