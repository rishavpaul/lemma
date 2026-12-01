"""Custom design, behavioral and coding items. Run: .venv/bin/python -m unittest tests.test_custom"""
import json
import os
import shutil
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("LEMMA_HOME", tempfile.mkdtemp())
os.environ["LEMMA_TTS"] = "0"

from app import config, db, jobs, main  # noqa: E402
from tests.support import TestClient  # noqa: E402

MODEL = "claude-sonnet-4-6"


class CustomTest(unittest.TestCase):
    def setUp(self):
        self._saved = (config.DATA_DIR, config.CONFIG_DIR, config.DB_PATH)
        config.DATA_DIR = Path(tempfile.mkdtemp())
        config.CONFIG_DIR = config.DATA_DIR / "config"
        config.DB_PATH = config.DATA_DIR / "coach.db"
        db._local.conn = None
        self.client = TestClient(main.app)
        self.c = self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        conn = getattr(db._local, "conn", None)
        if conn:
            conn.close()
        db._local.conn = None
        shutil.rmtree(config.DATA_DIR, ignore_errors=True)
        config.DATA_DIR, config.CONFIG_DIR, config.DB_PATH = self._saved

    # ---- design
    def test_design_crud_and_rules(self):
        q = self.c.post("/api/questions", json={"title": "Acme feed", "prompt": "Design a feed."}).json()
        r = self.c.patch(f"/api/questions/{q['id']}", json={"title": "Acme feed v2"})
        self.assertEqual(r.json()["title"], "Acme feed v2")
        self.assertEqual(self.c.patch(f"/api/questions/{q['id']}", json={"prompt": " "}).status_code, 400)
        self.assertEqual(self.c.delete(f"/api/questions/{q['id']}").json(), {"ok": True, "hidden": False})
        self.assertEqual(self.c.patch(f"/api/questions/{q['id']}", json={"title": "x"}).status_code, 404)
        seed = db.one("SELECT id FROM questions WHERE is_custom=0")["id"]
        self.assertEqual(self.c.patch(f"/api/questions/{seed}", json={"title": "x"}).status_code, 409)
        self.assertEqual(self.c.delete(f"/api/questions/{seed}").status_code, 409)

    def test_design_hide_if_used(self):
        q = self.c.post("/api/questions", json={"title": "Acme queue", "prompt": "Design a queue."}).json()
        self.c.post("/api/sessions", json={"question_id": q["id"]})
        self.assertEqual(self.c.delete(f"/api/questions/{q['id']}").json()["hidden"], True)
        self.assertEqual(db.one("SELECT hidden FROM questions WHERE id=?", (q["id"],))["hidden"], 1)
        self.assertNotIn(q["id"], [x["id"] for x in self.c.get("/api/questions").json()])

    # ---- behavioral
    def test_behavioral_crud_and_rules(self):
        comp = config.load_seed_behavioral()["competencies"][0]["key"]
        self.assertEqual(self.c.post("/api/behavioral/questions", json={"competency": "nope", "prompt": "Tell me."}).status_code, 400)
        self.assertEqual(self.c.post("/api/behavioral/questions", json={"competency": comp, "prompt": " "}).status_code, 400)
        a = self.c.post("/api/behavioral/questions", json={"competency": comp, "title": "Acme conflict", "prompt": "Tell me about a conflict."}).json()
        b = self.c.post("/api/behavioral/questions", json={"competency": comp, "title": "Acme conflict", "prompt": "Another."}).json()
        self.assertTrue(a["slug"].startswith("custom-"))
        self.assertNotEqual(a["slug"], b["slug"])
        self.assertEqual(a["source"], "user")
        r = self.c.patch(f"/api/behavioral/questions/{a['id']}", json={"look_for": "ownership"}).json()
        self.assertEqual(r["look_for"], "ownership")
        self.assertEqual(self.c.patch(f"/api/behavioral/questions/{a['id']}", json={"competency": "nope"}).status_code, 400)
        mine = [q for q in self.c.get("/api/behavioral").json()["questions"] if q["id"] == a["id"]][0]
        self.assertTrue(mine["is_custom"])
        self.assertEqual(self.c.delete(f"/api/behavioral/questions/{a['id']}").json(), {"ok": True, "hidden": False})
        seed = db.one("SELECT id FROM behavioral_questions WHERE source='seed'")["id"]
        self.assertEqual(self.c.patch(f"/api/behavioral/questions/{seed}", json={"title": "x"}).status_code, 409)
        self.assertEqual(self.c.delete(f"/api/behavioral/questions/{seed}").status_code, 409)
        # used: hidden, not deleted
        db.execute("INSERT INTO behavioral_attempts(question_id,text,created_at) VALUES(?,?,?)", (b["id"], "answer", time.time()))
        self.assertEqual(self.c.delete(f"/api/behavioral/questions/{b['id']}").json()["hidden"], True)
        self.assertEqual(db.one("SELECT hidden FROM behavioral_questions WHERE id=?", (b["id"],))["hidden"], 1)

    # ---- coding
    def make(self, title="Acme counter", **kw):
        r = self.c.post("/api/code/custom", json={"title": title, "statement": "Count events per key.", **kw})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def test_code_create_validation_and_fields(self):
        p = self.make(follow_ups=["Add expiry."], tags=["hashing"])
        self.assertEqual((p["slug"], p["phase"], p["track"], p["difficulty"], p["source"], p["is_custom"]),
                         ("custom-acme-counter", 200, "practical", "Medium", "user", True))
        self.assertEqual(p["levels"], 2)
        self.assertEqual(self.make()["slug"], "custom-acme-counter-2")
        self.assertEqual(self.c.post("/api/code/custom", json={"title": " ", "statement": "x"}).status_code, 400)
        self.assertEqual(self.c.post("/api/code/custom", json={"title": "t", "statement": ""}).status_code, 400)
        self.assertEqual(self.c.post("/api/code/custom", json={"title": "t", "statement": "s", "difficulty": "Easy!"}).status_code, 400)
        row = db.one("SELECT levels_json FROM problems WHERE slug=?", (p["slug"],))
        self.assertEqual([lv["text"] for lv in json.loads(row["levels_json"])], ["Count events per key.", "Add expiry."])

    def test_single_level_still_designs_four(self):
        from app.code import generate
        p = self.make()
        prob = db.one("SELECT * FROM problems WHERE slug=?", (p["slug"],))
        self.assertEqual(generate._n_levels(prob), 4)
        phase = {"name": "My problems", "why": "x"}
        self.assertIn("design the remaining 3", generate._entry(prob, phase, {}))

    def test_roadmap_catalog_and_program(self):
        p = self.make()
        road = self.c.get("/api/code/roadmap").json()
        mine = [ph for ph in road["phases"] if ph["num"] == 200][0]
        self.assertEqual([x["slug"] for x in mine["problems"]], [p["slug"]])
        cat = self.c.get("/api/catalog", params={"kind": "code", "mine": 1}).json()
        self.assertEqual([(x["ref"], x["mine"]) for x in cat], [(p["slug"], True)])
        pid = self.c.post("/api/programs", json={"name": "Mix"}).json()["id"]
        r = self.c.post(f"/api/programs/{pid}/items/bulk", json={"items": [{"kind": "code", "ref": p["slug"]}]}).json()
        self.assertEqual(len(r["added"]), 1)

    def test_edit_rebuild_and_delete(self):
        p = self.make()
        slug = p["slug"]
        # no spec yet: edits are free
        self.assertEqual(self.c.patch(f"/api/code/custom/{slug}", json={"statement": "Count things."}).status_code, 200)
        pid = db.one("SELECT id FROM problems WHERE slug=?", (slug,))["id"]
        sid = db.execute("INSERT INTO problem_specs(problem_id,status,spec_json,secrets_json,cases_json,created_at) VALUES(?,'ready','{}','{}','[]',?)", (pid, time.time()))
        aid = db.execute("INSERT INTO attempts(problem_id,spec_id,started_at) VALUES(?,?,?)", (pid, sid, time.time()))
        # title / difficulty keep the spec
        self.assertEqual(self.c.patch(f"/api/code/custom/{slug}", json={"title": "Acme tally", "difficulty": "Hard"}).json()["difficulty"], "Hard")
        self.assertEqual(db.one("SELECT COUNT(*) n FROM problem_specs WHERE problem_id=?", (pid,))["n"], 1)
        # statement change needs rebuild
        self.assertEqual(self.c.patch(f"/api/code/custom/{slug}", json={"statement": "New text."}).status_code, 409)
        self.assertEqual(db.one("SELECT COUNT(*) n FROM problem_specs WHERE problem_id=?", (pid,))["n"], 1)
        self.assertEqual(self.c.patch(f"/api/code/custom/{slug}", json={"statement": "New text.", "rebuild": True}).status_code, 200)
        self.assertEqual(db.one("SELECT COUNT(*) n FROM problem_specs WHERE problem_id=?", (pid,))["n"], 0)
        self.assertIsNotNone(db.one("SELECT 1 FROM attempts WHERE id=?", (aid,)))
        self.assertEqual(self.c.patch(f"/api/code/custom/{slug}", json={"difficulty": "Nope"}).status_code, 400)
        # attempts exist: delete hides
        self.assertEqual(self.c.delete(f"/api/code/custom/{slug}").json()["hidden"], True)
        self.assertEqual(db.one("SELECT hidden FROM problems WHERE slug=?", (slug,))["hidden"], 1)
        self.assertEqual(self.c.get("/api/catalog", params={"kind": "code", "mine": 1}).json(), [])
        # no attempts: delete removes
        q = self.make("Acme other")
        self.assertEqual(self.c.delete(f"/api/code/custom/{q['slug']}").json()["hidden"], False)
        self.assertIsNone(db.one("SELECT 1 FROM problems WHERE slug=?", (q["slug"],)))

    def test_seed_problem_rejected(self):
        slug = db.one("SELECT slug FROM problems WHERE source='seed' LIMIT 1")["slug"]
        self.assertEqual(self.c.patch(f"/api/code/custom/{slug}", json={"title": "x"}).status_code, 409)
        self.assertEqual(self.c.delete(f"/api/code/custom/{slug}").status_code, 409)
        self.assertEqual(self.c.patch("/api/code/custom/missing", json={"title": "x"}).status_code, 404)

    def test_build_needs_model(self):
        p = self.make()
        with patch.object(jobs, "enqueue", return_value=7) as enq:
            self.assertEqual(self.c.post(f"/api/code/problems/{p['slug']}/generate", json={}).status_code, 428)
            self.assertEqual(self.c.post("/api/code/custom", json={"title": "Acme two", "statement": "s"}).status_code, 200)
            enq.assert_not_called()
            r = self.c.post(f"/api/code/problems/{p['slug']}/generate", json={"model": MODEL})
            self.assertEqual(r.json(), {"job_id": 7})
            self.assertEqual(enq.call_args.kwargs["model"], MODEL)


if __name__ == "__main__":
    unittest.main()
