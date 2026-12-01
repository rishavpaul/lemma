"""Hand-built reference decks (one self-contained HTML page per question) shipped inside the app, and the chat beside them."""
import json
import time
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

from . import db, deck_chat, llm_status, transcribe

router = APIRouter(prefix="/api/decks")
ROOT = Path(__file__).parent / "seed" / "decks"

# Runs inside the deck page (an opaque-origin sandbox): reports the slide on screen to Lemma and jumps to one when asked.
BRIDGE = """<script>(function(){var last='';
function cur(){return document.querySelector('#deck .slide:not([hidden])');}
function tell(){var s=cur();if(s&&s.id!==last){last=s.id;parent.postMessage({lemmaSlide:{id:s.id,title:s.dataset.title||'',sec:s.dataset.sec||''}},'*');}}
setInterval(tell,250);tell();
addEventListener('keydown',function(e){if(e.target&&/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName))return;if(e.altKey||e.ctrlKey||e.metaKey)return;if(e.key==='f'||e.key==='F')parent.postMessage({lemmaFull:'toggle'},'*');else if(e.key==='Escape')parent.postMessage({lemmaFull:'exit'},'*');});
addEventListener('message',function(e){var m=e.data;if(m&&typeof m.lemmaGo==='string'){location.hash='#'+m.lemmaGo;}});
})();</script>"""


def _manifest() -> list[dict]:
    return json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))


def question_ids_with_decks() -> set[int]:
    slugs = {d["question_slug"] for d in _manifest()}
    return {r["id"] for r in db.rows("SELECT id,slug FROM questions") if r["slug"] in slugs}


def _known(slug: str) -> None:
    if slug not in {d["slug"] for d in _manifest()}:
        raise HTTPException(404, "deck not found")


@router.get("")
async def list_decks():
    by_slug = {r["slug"]: r["id"] for r in db.rows("SELECT id,slug FROM questions")}
    progress = {r["slug"]: r for r in db.rows("SELECT * FROM deck_progress")}
    notes = {r["slug"]: r["n"] for r in db.rows("SELECT slug, COUNT(*) n FROM deck_notes GROUP BY slug")}
    out = []
    for d in _manifest():
        p = progress.get(d["slug"])
        out.append({"slug": d["slug"], "title": d["title"], "question_id": by_slug.get(d["question_slug"]), "notes": notes.get(d["slug"], 0),
                    "progress": {"slide_id": p["last_slide_id"], "slide_title": p["last_title"], "last": p["last_index"] + 1,
                                 "furthest": p["furthest_index"] + 1, "total": p["total"], "updated_at": p["updated_at"]} if p else None})
    return out


@router.post("/transcribe")
async def transcribe_question(file: UploadFile = File(...)):
    """Transcribe a spoken question; nothing is stored."""
    try:
        return {"text": await transcribe.transcribe_upload(await file.read(), file.content_type or "")}
    except ValueError as e:
        raise HTTPException(400, str(e))


class ProgressBody(BaseModel):
    slide_id: str = Field(min_length=1, max_length=200)


@router.put("/{slug}/progress")
async def save_progress(slug: str, body: ProgressBody):
    """Remember the slide the reader is on. `furthest` only moves forward, so it measures how far they have read."""
    _known(slug)
    index = json.loads((deck_chat.text_dir(slug, ROOT / slug / "page.html") / "index.json").read_text(encoding="utf-8"))
    pos = next((i for i, s in enumerate(index) if s["id"] == body.slide_id), None)
    if pos is None:
        raise HTTPException(404, "slide not found")
    db.execute("INSERT INTO deck_progress(slug,last_slide_id,last_title,last_index,furthest_index,total,updated_at) VALUES(?,?,?,?,?,?,?) "
               "ON CONFLICT(slug) DO UPDATE SET last_slide_id=excluded.last_slide_id,last_title=excluded.last_title,"
               "last_index=excluded.last_index,furthest_index=MAX(furthest_index,excluded.furthest_index),"
               "total=excluded.total,updated_at=excluded.updated_at",
               (slug, body.slide_id, index[pos]["title"], pos, pos, len(index), time.time()))
    return {"ok": True}


class NoteBody(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    slide_id: str = Field(default="", max_length=200)
    slide_title: str = Field(default="", max_length=300)


class NoteText(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


@router.get("/notes")
async def all_notes():
    """Every note, newest first, with the deck it belongs to."""
    titles = {d["slug"]: d["title"] for d in _manifest()}
    return [dict(n, deck_title=titles.get(n["slug"], n["slug"])) for n in
            db.rows("SELECT id,slug,slide_id,slide_title,text,created_at FROM deck_notes ORDER BY id DESC")]


@router.get("/{slug}/notes")
async def deck_notes(slug: str):
    _known(slug)
    return db.rows("SELECT id,slug,slide_id,slide_title,text,created_at FROM deck_notes WHERE slug=? ORDER BY id DESC", (slug,))


@router.post("/{slug}/notes")
async def add_note(slug: str, body: NoteBody):
    _known(slug)
    text = body.text.strip()
    if not text:
        raise HTTPException(400, "empty note")
    nid = db.execute("INSERT INTO deck_notes(slug,slide_id,slide_title,text,created_at) VALUES(?,?,?,?,?)",
                     (slug, body.slide_id, body.slide_title, text, time.time()))
    return {"id": nid}


@router.put("/notes/{nid}")
async def edit_note(nid: int, body: NoteText):
    text = body.text.strip()
    if not text:
        raise HTTPException(400, "empty note")
    if not db.one("SELECT 1 FROM deck_notes WHERE id=?", (nid,)):
        raise HTTPException(404, "note not found")
    db.execute("UPDATE deck_notes SET text=? WHERE id=?", (text, nid))
    return {"ok": True}


@router.delete("/notes/{nid}")
async def delete_note(nid: int):
    db.execute("DELETE FROM deck_notes WHERE id=?", (nid,))
    return {"ok": True}


@router.get("/{slug}/page")
async def deck_page(slug: str):
    _known(slug)
    html = (ROOT / slug / "page.html").read_text(encoding="utf-8")
    html = html.replace("</body>", BRIDGE + "</body>", 1) if "</body>" in html else html + BRIDGE
    return HTMLResponse(html, headers={"Content-Security-Policy": "sandbox allow-scripts allow-popups"})


class Turn(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(max_length=8000)


class ChatBody(llm_status.ModelBody):
    message: str = Field(min_length=1, max_length=4000)
    slide_id: str = Field(default="", max_length=200)
    history: list[Turn] = Field(default_factory=list, max_length=20)


@router.post("/{slug}/chat")
async def deck_chat_reply(slug: str, body: ChatBody, model: llm_status.RequestedModel):
    _known(slug)
    root = deck_chat.text_dir(slug, ROOT / slug / "page.html")
    res = await deck_chat.ask(root, body.slide_id, [t.model_dump() for t in body.history], body.message.strip(), model)
    if not res["ok"]:
        raise HTTPException(502, res["error"])
    return {"reply": res["reply"]}
