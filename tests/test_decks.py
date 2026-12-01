"""Imported reference decks: served from the app bundle and mapped to questions."""
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import config, db, main


class ImportedDeckTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(config, CONFIG_DIR=root / "config", DB_PATH=root / "coach.db"))
        self.enterContext(patch.object(db, "_local", threading.local()))
        config.seed_config()
        db.init_schema()
        self.addCleanup(db.connect().close)
        self.client = self.enterContext(TestClient(main.app))

    def test_every_shipped_deck_serves_and_maps_to_a_question(self):
        decks = self.client.get("/api/decks").json()
        self.assertEqual(len(decks), 12)
        for d in decks:
            self.assertIsNotNone(d["question_id"], d["slug"])
            page = self.client.get(f"/api/decks/{d['slug']}/page")
            self.assertEqual(page.status_code, 200)
            self.assertIn("sandbox", page.headers["content-security-policy"])
        self.assertEqual(self.client.get("/api/decks/missing/page").status_code, 404)
        self.assertEqual(sum(q["has_deck"] for q in self.client.get("/api/questions").json()), 12)

    def test_served_page_reports_the_slide_and_full_screen_key(self):
        page = self.client.get("/api/decks/rate-limiter/page").text
        self.assertIn("lemmaSlide", page)
        self.assertIn("lemmaFull", page)

    def test_progress_tracks_last_and_furthest_slide(self):
        slug = "distributed-cache"
        self.assertIsNone(next(d for d in self.client.get("/api/decks").json() if d["slug"] == slug)["progress"])
        self.assertEqual(self.client.put(f"/api/decks/{slug}/progress", json={"slide_id": "prompt"}).status_code, 200)
        self.assertEqual(self.client.put(f"/api/decks/{slug}/progress", json={"slide_id": "howto"}).status_code, 200)
        p = next(d for d in self.client.get("/api/decks").json() if d["slug"] == slug)["progress"]
        self.assertEqual((p["slide_id"], p["last"], p["furthest"]), ("howto", 2, 4))
        self.assertGreater(p["total"], 100)
        self.assertEqual(self.client.put(f"/api/decks/{slug}/progress", json={"slide_id": "nope"}).status_code, 404)

    def test_notes_are_saved_per_deck_and_listed_together(self):
        a = self.client.post("/api/decks/chat/notes", json={"text": " first ", "slide_id": "x", "slide_title": "X"}).json()["id"]
        self.client.post("/api/decks/news-feed/notes", json={"text": "second"})
        self.assertEqual([n["text"] for n in self.client.get("/api/decks/chat/notes").json()], ["first"])
        everything = self.client.get("/api/decks/notes").json()
        self.assertEqual([n["text"] for n in everything], ["second", "first"])
        self.assertEqual(everything[1]["deck_title"], "Chat and Messaging")
        self.assertEqual(next(d for d in self.client.get("/api/decks").json() if d["slug"] == "chat")["notes"], 1)
        self.assertEqual(self.client.put(f"/api/decks/notes/{a}", json={"text": "edited"}).status_code, 200)
        self.assertEqual(self.client.get("/api/decks/chat/notes").json()[0]["text"], "edited")
        self.assertEqual(self.client.post("/api/decks/chat/notes", json={"text": "  "}).status_code, 400)
        self.client.delete(f"/api/decks/notes/{a}")
        self.assertEqual(self.client.get("/api/decks/chat/notes").json(), [])


class DeckTextTest(unittest.TestCase):
    HTML = ('<main id="deck"><section class="slide" id="a" data-sec="01 · One" data-title="First"><h2>First</h2><style>.x{}</style>'
            '<p>Alpha</p><svg><text>Box A</text><text>Box B</text></svg></section>'
            '<section class="slide" id="b" data-sec="02 · Two" data-title="Second"><p>Beta</p></section></main>')

    def test_slides_are_split_and_cleaned(self):
        from app import deck_chat
        slides = deck_chat.slides_of(self.HTML)
        self.assertEqual([s["id"] for s in slides], ["a", "b"])
        self.assertIn("Box A\n\nBox B", slides[0]["text"])
        self.assertNotIn(".x{}", slides[0]["text"])

    def test_prompt_carries_the_slide_and_recent_history(self):
        from app import deck_chat
        prompt = deck_chat.build_prompt("First", "a", "Alpha", [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "yo"}], "why?")
        self.assertIn('<current_slide id="a" title="First">', prompt)
        self.assertIn("Learner: hi", prompt)
        self.assertTrue(prompt.rstrip().endswith("Learner: why?"))
