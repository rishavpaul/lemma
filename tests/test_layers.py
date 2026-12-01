"""Seed content, conversion of old rows, catalog. Run: .venv/bin/python -m unittest tests.test_layers"""
import os
import shutil
import tempfile
import time
import unittest
from pathlib import Path

os.environ.setdefault("LEMMA_HOME", tempfile.mkdtemp())
os.environ["LEMMA_TTS"] = "0"

import yaml  # noqa: E402

from app import config, content, db, main  # noqa: E402
from tests.support import TestClient  # noqa: E402

OLD_Q = {"questions": [{"slug": "acme-widget-store", "title": "Widget store", "prompt": "Design a widget store.", "stresses": ["estimation"], "crux_hints": ["h"]}]}


class LayersTest(unittest.TestCase):
    def setUp(self):
        self._saved = (config.DATA_DIR, config.CONFIG_DIR, config.DB_PATH)
        config.DATA_DIR = Path(tempfile.mkdtemp())
        config.CONFIG_DIR = config.DATA_DIR / "config"
        config.DB_PATH = config.DATA_DIR / "coach.db"
        db._local.conn = None
        self.client = None

    def tearDown(self):
        if self.client:
            self.client.__exit__(None, None, None)
        conn = getattr(db._local, "conn", None)
        if conn:
            conn.close()
        db._local.conn = None
        shutil.rmtree(config.DATA_DIR, ignore_errors=True)
        config.DATA_DIR, config.CONFIG_DIR, config.DB_PATH = self._saved

    def start(self):
        self.client = TestClient(main.app)
        self.client.__enter__()
        return self.client

    def add_rows(self):
        """One user row of each kind; returns (question id, behavioral id, problem slug)."""
        now = time.time()
        qid = db.execute("INSERT INTO questions(slug,title,prompt,is_custom,created_at,source) VALUES('mine-q','Acme cache','Design a cache.',1,?,'user')", (now,))
        comp = config.load_seed_behavioral()["competencies"][0]["key"]
        bid = db.execute("INSERT INTO behavioral_questions(slug,competency,title,prompt,ord,created_at,source) VALUES('mine-b',?,'Acme conflict','Tell me.',9999,?,'user')", (comp, now))
        db.execute("INSERT INTO problems(slug,title,phase,ord,track,difficulty,tags_json,is_build,created_at,source) VALUES('custom-acme',"
                   "'Acme counter',200,9999,'practical','Easy','[]',0,?,'user')", (now,))
        return qid, bid, "custom-acme"

    def test_seed_only_install_unchanged(self):
        c = self.start()
        for f in config.LAYERED_FILES:
            self.assertFalse((config.CONFIG_DIR / f).exists())
        self.assertTrue((config.CONFIG_DIR / "rubric.md").exists())
        seed = config.load_seed_problems()
        self.assertEqual({q["slug"] for q in config.load_seed_questions()}, {q["slug"] for q in c.get("/api/questions").json()})
        road = c.get("/api/code/roadmap").json()
        self.assertEqual(road["stats"]["total"], len(seed["problems"]))
        self.assertEqual(len(road["phases"]), len(seed["phases"]) + 1)  # seed phases plus the builds
        self.assertEqual(db.one("SELECT COUNT(*) n FROM problems WHERE hidden=1 OR source != 'seed'")["n"], 0)
        self.assertEqual(c.get("/api/packs").status_code, 404)
        self.assertEqual(c.get("/api/plans").status_code, 404)

    def test_pack_rows_converted_once(self):
        self.start()
        now = time.time()
        db.execute("INSERT INTO questions(slug,title,prompt,is_custom,created_at,source,hidden) VALUES('old-q','Old','x',0,?,'pack:team-a',1)", (now,))
        db.execute("INSERT INTO problems(slug,title,phase,ord,track,created_at,source,hidden) VALUES('old-p','Old',100,9998,'practical',?,'pack:team-a',1)", (now,))
        comp = config.load_seed_behavioral()["competencies"][0]["key"]
        db.execute("INSERT INTO behavioral_questions(slug,competency,title,prompt,ord,active,created_at,source,hidden) VALUES('old-b',?,'Old','x',9998,0,?,'pack:team-a',1)", (comp, now))
        self.assertEqual(content.convert_pack_rows(), 3)
        self.assertEqual(content.convert_pack_rows(), 0)
        content.sync()  # user rows survive a sync
        self.assertEqual(db.one("SELECT source, is_custom, hidden FROM questions WHERE slug='old-q'"), {"source": "user", "is_custom": 1, "hidden": 0})
        self.assertEqual(db.one("SELECT source, phase, hidden FROM problems WHERE slug='old-p'"), {"source": "user", "phase": 200, "hidden": 0})
        self.assertEqual(db.one("SELECT source, hidden, active FROM behavioral_questions WHERE slug='old-b'"), {"source": "user", "hidden": 0, "active": 1})
        road = self.client.get("/api/code/roadmap").json()
        self.assertEqual(road["phases"][-1]["name"], "My problems")
        self.assertEqual([p["slug"] for p in road["phases"][-1]["problems"]], ["old-p"])

    def test_old_config_copy_imported_once(self):
        config.ensure_dirs()
        seed_q = config.load_seed_questions()[0]
        (config.CONFIG_DIR / "questions.yaml").write_text(yaml.safe_dump({"questions": [seed_q] + OLD_Q["questions"]}), encoding="utf-8")
        self.start()
        self.assertEqual(db.one("SELECT source, is_custom FROM questions WHERE slug='acme-widget-store'"), {"source": "user", "is_custom": 1})
        self.assertEqual(db.one("SELECT source FROM questions WHERE slug=?", (seed_q["slug"],))["source"], "seed")
        self.assertFalse((config.CONFIG_DIR / "questions.yaml").exists())
        self.assertTrue((config.CONFIG_DIR / "questions.yaml.pre-packs.bak").exists())
        self.assertEqual(content.import_old_config(), [])
        self.assertEqual(db.one("SELECT COUNT(*) n FROM questions WHERE slug='acme-widget-store'")["n"], 1)

    def test_catalog_filters_and_hidden(self):
        qid, bid, slug = self.add_rows() if self.start() else (0, 0, "")
        c = self.client
        allc = c.get("/api/catalog").json()
        self.assertEqual({i["kind"] for i in allc}, {"code", "design", "behavioral"})
        self.assertEqual(set(allc[0]), {"kind", "ref", "title", "subtitle", "source", "mine", "done"})
        mine = c.get("/api/catalog", params={"mine": 1}).json()
        self.assertEqual({(i["kind"], i["ref"]) for i in mine}, {("design", str(qid)), ("behavioral", str(bid)), ("code", slug)})
        self.assertTrue(all(i["mine"] for i in mine))
        self.assertFalse(any(i["mine"] for i in c.get("/api/catalog", params={"mine": 0}).json()))
        self.assertEqual([i["ref"] for i in c.get("/api/catalog", params={"kind": "code", "q": "ACME COUNTER"}).json()], [slug])
        self.assertEqual(c.get("/api/catalog", params={"kind": "design", "q": "no-such-title"}).json(), [])
        self.assertTrue(all(i["kind"] == "behavioral" for i in c.get("/api/catalog", params={"kind": "behavioral"}).json()))
        db.execute("UPDATE questions SET hidden=1 WHERE id=?", (qid,))
        db.execute("UPDATE problems SET hidden=1 WHERE slug=?", (slug,))
        db.execute("UPDATE behavioral_questions SET hidden=1 WHERE id=?", (bid,))
        self.assertEqual(c.get("/api/catalog", params={"mine": 1}).json(), [])

    def test_bulk_add_dedupes_and_skips_unknown(self):
        qid, bid, slug = self.add_rows() if self.start() else (0, 0, "")
        c = self.client
        pid = c.post("/api/programs", json={"name": "Acme round"}).json()["id"]
        items = [{"kind": "code", "ref": slug}, {"kind": "design", "ref": str(qid)}, {"kind": "code", "ref": slug},
                 {"kind": "behavioral", "ref": str(bid)}, {"kind": "code", "ref": "missing"}, {"kind": "design", "ref": "x"}, {"kind": "bogus", "ref": "1"}]
        r = c.post(f"/api/programs/{pid}/items/bulk", json={"items": items}).json()
        self.assertEqual([(i["kind"], i["ref"]) for i in r["added"]], [("code", slug), ("design", str(qid)), ("behavioral", str(bid))])
        self.assertEqual(len(r["skipped"]), 4)
        again = c.post(f"/api/programs/{pid}/items/bulk", json={"items": items[:2]}).json()
        self.assertEqual((again["added"], len(again["skipped"])), ([], 2))
        self.assertEqual([i["kind"] for i in c.get(f"/api/programs/{pid}").json()["items"]], ["code", "design", "behavioral"])
        self.assertEqual(c.post("/api/programs/99999/items/bulk", json={"items": []}).status_code, 404)


if __name__ == "__main__":
    unittest.main()
