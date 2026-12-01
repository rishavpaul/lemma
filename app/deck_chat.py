"""Chat beside a deck slide: plain-text copies of a deck's slides for an agent to read, and the agent call."""
import asyncio
import json
import re
import time
from html.parser import HTMLParser

from . import config, db, grader, llm_status, providers

TEXT_ROOT = config.DATA_DIR / "deck-text"
BLOCKS = {"text", "p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "br", "ul", "ol", "table", "pre", "figcaption", "aside"}
SKIP = {"style", "script"}
TIMEOUT = 180
MAX_SLIDE_CHARS = 6000
ALLOWED = "Read,Grep,Glob"
DISALLOWED = "Bash,Write,Edit,NotebookEdit,Task,Agent,WebSearch,WebFetch"
SYSTEM = """You are a study partner beside a staff-level system design lesson. The learner is reading one slide of a deck and asks you questions.

The deck's slides are plain-text files in your working directory: outline.md lists every slide in order (number, id, section, title), and slides/NN-<id>.md holds each slide. The message names the slide the learner is on and includes its text. Answer from that slide first. When the question needs more (an earlier decision, a number defined elsewhere, a related section), read those files with Grep, Glob and Read before answering, and mention the slide titles you used. If the deck doesn't cover the question, say so, then answer from general knowledge and mark it as such.

Teach the way a staff engineer would: say what decides the matter, the alternatives, and why one wins under these constraints. Be direct and brief (a few short paragraphs at most), with plain language and no filler. Ask a short question back only when it would sharpen the learner's understanding. Never invent numbers the deck does not give. You can only read files; do not try to change anything."""

SLIDE_SYSTEM = """You are a study partner for a staff-level system design lesson. Answer the learner's question using the current
slide and conversation. When the slide does not cover the question, identify what you are adding from general knowledge.
Explain the alternatives and the constraints that drive the decision. Be brief and do not invent numbers."""
REPLY_SCHEMA = {"type": "object", "properties": {"reply": {"type": "string"}},
                "required": ["reply"], "additionalProperties": False}


class _Slides(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.slides: list[dict] = []
        self.cur: dict | None = None
        self.depth = 0
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "section" and "slide" in (a.get("class") or "").split() and self.cur is None:
            self.cur = {"id": a.get("id") or f"slide-{len(self.slides) + 1}", "sec": a.get("data-sec") or "",
                        "title": a.get("data-title") or "", "parts": []}
            self.depth = 1
            return
        if self.cur is None:
            return
        if tag == "section":
            self.depth += 1
        if tag in SKIP:
            self.skip += 1
        if tag in BLOCKS:
            self.cur["parts"].append("\n")

    def handle_endtag(self, tag):
        if self.cur is None:
            return
        if tag in SKIP:
            self.skip = max(0, self.skip - 1)
        if tag in BLOCKS:
            self.cur["parts"].append("\n")
        if tag == "section":
            self.depth -= 1
            if self.depth == 0:
                self.slides.append(self.cur)
                self.cur = None

    def handle_data(self, data):
        if self.cur is not None and not self.skip:
            self.cur["parts"].append(data)


def _clean(parts: list[str]) -> str:
    text = re.sub(r"[ \t ]+", " ", "".join(parts))
    text = re.sub(r" ?\n ?", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def slides_of(html: str) -> list[dict]:
    parser = _Slides()
    parser.feed(html)
    return [{"id": s["id"], "sec": s["sec"], "title": s["title"], "text": _clean(s["parts"])} for s in parser.slides]


def text_dir(slug: str, html_path) -> "config.Path":
    """Per-slide text files for one deck, rebuilt when the deck file changes."""
    root = TEXT_ROOT / slug
    stamp = f"{html_path.stat().st_mtime_ns}"
    if (root / ".stamp").read_text() == stamp if (root / ".stamp").exists() else False:
        return root
    slides = slides_of(html_path.read_text(encoding="utf-8"))
    (root / "slides").mkdir(parents=True, exist_ok=True)
    for old in (root / "slides").glob("*.md"):
        old.unlink()
    outline = [f"# Slides in this deck ({len(slides)})", ""]
    for i, s in enumerate(slides, 1):
        name = f"{i:02d}-{re.sub(r'[^A-Za-z0-9_-]', '-', s['id'])}.md"
        (root / "slides" / name).write_text(f"# {s['title']}\nSection: {s['sec']}\nSlide id: {s['id']}\n\n{s['text']}\n", encoding="utf-8")
        outline.append(f"{i}. slides/{name} | {s['sec']} | {s['title']}")
    (root / "outline.md").write_text("\n".join(outline) + "\n", encoding="utf-8")
    (root / "index.json").write_text(json.dumps([{"id": s["id"], "title": s["title"]} for s in slides]), encoding="utf-8")
    (root / ".stamp").write_text(stamp)
    return root


def slide_text(root, slide_id: str) -> tuple[str, str]:
    """(title, text) of the slide the learner is on, or empty strings if the id is unknown."""
    index = json.loads((root / "index.json").read_text(encoding="utf-8"))
    for i, s in enumerate(index, 1):
        if s["id"] == slide_id:
            f = next((root / "slides").glob(f"{i:02d}-*.md"), None)
            return s["title"], (f.read_text(encoding="utf-8")[:MAX_SLIDE_CHARS] if f else "")
    return "", ""


def build_prompt(title: str, slide_id: str, text: str, history: list[dict], message: str) -> str:
    out = []
    if history:
        out.append("<conversation_so_far>")
        out += [f"{'Learner' if h['role'] == 'user' else 'You'}: {h['content']}" for h in history[-8:]]
        out.append("</conversation_so_far>\n")
    out.append(f'<current_slide id="{slide_id}" title="{title}">\n{text or "(the learner has not opened a slide yet)"}\n</current_slide>\n')
    out.append(f"Learner: {message}")
    return "\n".join(out)


async def ask(root, slide_id: str, history: list[dict], message: str, model: str) -> dict:
    title, text = slide_text(root, slide_id)
    prompt = build_prompt(title, slide_id, text, history, message)
    if providers.parse_model(model)[0]:
        res = await grader.run_claude("deck_chat", SLIDE_SYSTEM, prompt, REPLY_SCHEMA, model, TIMEOUT, web=False)
        if not res["ok"]:
            return {"ok": False, "error": res["error"]}
        reply = res["structured"].get("reply")
        if not isinstance(reply, str) or not reply.strip():
            return {"ok": False, "error": "the model returned no reply"}
        return {"ok": True, "reply": reply.strip()}
    path = llm_status.claude_path()
    if not path:
        return {"ok": False, "error": "claude CLI not found"}
    cmd = [path, "-p", "--system-prompt", SYSTEM, "--output-format", "json", "--model", model,
           "--tools", ALLOWED, "--allowedTools", ALLOWED, "--disallowedTools", DISALLOWED,
           "--strict-mcp-config", "--permission-mode", "dontAsk", "--safe-mode", "--disable-slash-commands"]
    t0 = time.time()
    proc = await asyncio.create_subprocess_exec(*cmd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                                                stderr=asyncio.subprocess.PIPE, cwd=str(root), env=grader.clean_env())
    grader._children.add(proc)
    try:
        out, err = await asyncio.wait_for(proc.communicate(prompt.encode()), TIMEOUT)
    except TimeoutError:
        proc.kill()
        await proc.wait()
        db.record_call("deck_chat", model, False, "timeout", time.time() - t0, None)
        return {"ok": False, "error": f"timed out after {TIMEOUT}s"}
    finally:
        grader._children.discard(proc)
    dur = time.time() - t0
    try:
        data = json.loads(out.decode(errors="replace"))
    except json.JSONDecodeError:
        data = None
    if not isinstance(data, dict):
        db.record_call("deck_chat", model, False, "other", dur, None)
        return {"ok": False, "error": (err.decode(errors="replace") or "no response")[:400]}
    grader._drop_cli_transcript(data.get("session_id"), root)
    failed = bool(data.get("is_error")) or proc.returncode != 0
    db.record_call("deck_chat", model, not failed, grader._classify(str(data.get("result"))) if failed else None, dur, data)
    if failed:
        return {"ok": False, "error": str(data.get("result") or "failed")[:400]}
    return {"ok": True, "reply": str(data.get("result") or "").strip()}
