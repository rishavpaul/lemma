"""FastAPI app, routes and startup."""
import asyncio
import json
import logging
import os
import random
import re
import threading
import time
from contextlib import asynccontextmanager
from logging.handlers import RotatingFileHandler
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import PlainTextResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import (
    behavioral,
    config,
    content,
    costs,
    db,
    decks,
    export,
    grader,
    jobs,
    llm_limits,
    llm_status,
    pipeline,  # noqa: F401 (registers design job handlers)
    programs,
    providers,
    transcribe,
    tts,
)
from . import diagram as diagram_mod
from .code import handlers as code_handlers  # noqa: F401  (registers the code_* job handlers)
from .code import routes as code_routes

log = logging.getLogger("coach")


def setup_logging() -> None:
    config.LOG_DIR.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    fh = RotatingFileHandler(config.LOG_DIR / "app.log", maxBytes=2_000_000, backupCount=3)
    fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    root.addHandler(fh)


@asynccontextmanager
async def lifespan(app: FastAPI):
    config.ensure_dirs()
    setup_logging()
    copied = config.seed_config()
    if copied:
        log.info("seeded config files: %s", copied)
    db.init_schema()
    content.startup()
    log.info("db ready")
    swept = transcribe.sweep_audio()
    if swept:
        log.info("removed %d stale audio file(s)/folder(s)", swept)
    model = config.get_setting(db.connect(), "whisper_model")
    threading.Thread(target=tts.warm, daemon=True).start()
    threading.Thread(target=transcribe.warm, args=(model,), daemon=True).start()
    stop = asyncio.Event()
    workers = jobs.start_workers(stop)
    yield
    stop.set()
    for t in workers:
        t.cancel()
    grader.kill_children()


app = FastAPI(title="Lemma", lifespan=lifespan)


@app.get("/api/health")
async def health():
    c = (await llm_status.availability())["backends"]["claude"]
    w = transcribe.whisper_state()
    return {
        "claude_ok": c["state"] == "ready", "claude_version": c["version"], "claude_path": llm_status.claude_path(),
        "claude_error": None if c["state"] == "ready" else c["detail"],
        "ffmpeg_ok": transcribe.ffmpeg_ok(),
        "whisper_loaded": w["whisper_loaded"], "whisper_loading": w["whisper_loading"],
        "whisper_error": w["whisper_error"],
        "data_dir": str(config.DATA_DIR),
    }


@app.get("/api/tts/status")
async def tts_status():
    s = tts.state()
    return {"ready": s["ready"], "loading": s["loading"], "error": s["error"], "voices": s["voices"], "default_voice": tts.DEFAULT_VOICE}


class TtsBody(BaseModel):
    text: str
    voice: str | None = None


@app.post("/api/tts")
async def tts_speak(body: TtsBody):
    """One chunk of speech as WAV. The UI splits long text and plays the chunks in order."""
    text = body.text.strip()
    if not text:
        raise HTTPException(400, "no text")
    if not tts.state()["ready"]:
        raise HTTPException(503, tts.state()["error"] or "The speech model is still loading.")
    try:
        wav = await asyncio.to_thread(tts.synth, text[:1200], body.voice)
    except Exception as e:  # noqa: BLE001
        log.warning("tts failed: %s", e)
        raise HTTPException(500, "Could not generate speech.")
    return Response(wav, media_type="audio/wav", headers={"Cache-Control": "private, max-age=86400"})


@app.post("/api/health/recheck")
async def health_recheck():
    await llm_status.availability(refresh=True)
    return await health()


@app.get("/api/llm/availability")
async def llm_availability(refresh: bool = False):
    status = await llm_status.availability(refresh=refresh)
    lims = (await llm_limits.limits(refresh))["backends"]
    return {**status, "backends": {k: {**v, "limits": lims[k]} if k in lims else v
                                   for k, v in status["backends"].items()}}


@app.get("/api/llm/limits")
async def llm_limits_route(refresh: bool = False):
    return await llm_limits.limits(refresh)


@app.get("/api/llm/recommend")
async def llm_recommend(task: str):
    return await llm_limits.recommend(task)


class LlmTestBody(llm_status.ModelBody):
    backend: str


@app.post("/api/llm/test")
async def llm_test(model: llm_status.RequestedModel, body: LlmTestBody):
    if llm_status.model_backend(model) != body.backend:
        raise HTTPException(400, "model does not match backend")
    return await llm_status.test_call(model)


@app.get("/api/framework")
async def framework():
    return {"sections": config.load_framework()}


# ---- helpers ---------------------------------------------------------------

def _question(qid: int) -> dict:
    q = db.one("SELECT * FROM questions WHERE id=?", (qid,))
    if not q:
        raise HTTPException(404, "question not found")
    q["stresses"] = json.loads(q.pop("stresses_json") or "[]")
    return q


def _latest_job(job_type: str, ref_id: int) -> dict | None:
    return db.one("SELECT id,type,ref_id,model,status,attempts,error_kind,error FROM jobs WHERE type=? AND ref_id=? "
                  "ORDER BY id DESC LIMIT 1", (job_type, ref_id))


def session_payload(sid: int) -> dict:
    ses = db.one("SELECT * FROM sessions WHERE id=?", (sid,))
    if not ses:
        raise HTTPException(404, "session not found")
    q = _question(ses["question_id"])
    q.pop("crux_hints", None)
    secs = db.rows("SELECT * FROM sections WHERE session_id=? ORDER BY ord", (sid,))
    fw = {x["key"]: x for x in config.load_framework()}
    for sec in secs:
        sec["segments"] = json.loads(sec.pop("segments_json") or "[]")
        sec["diagram"] = diagram_mod.normalize(json.loads(sec.pop("diagram_json"))) if sec.get("diagram_json") else None
        sec["title"] = fw.get(sec["key"], {}).get("title", sec["key"])
        sec["cover"] = fw.get(sec["key"], {}).get("cover", [])
        g = db.one("SELECT id,model,status,result_json,duration_s,created_at FROM section_grades "
                   "WHERE section_id=? AND status='done' ORDER BY id DESC LIMIT 1", (sec["id"],))
        sec["cost"] = costs.section_costs(sec["id"], g["model"] if g else None)
        sec["grade"] = json.loads(g["result_json"]) if g else None
        sec["grade_meta"] = {k: g[k] for k in ("id", "model", "duration_s", "created_at")} if g else None
        sec["transcribe_job"] = _latest_job("transcribe", sec["id"])
        sec["grade_job"] = _latest_job("grade_section", sec["id"])
        sec["probe"] = db.one("SELECT question,hint,answer,model,created_at,answered_at FROM probes WHERE section_id=?", (sec["id"],))
        sec["probe_job"] = _latest_job("probe", sec["id"])
    sg = db.one("SELECT id,model,status,result_json,duration_s,created_at FROM session_grades "
                "WHERE session_id=? AND status='done' ORDER BY id DESC LIMIT 1", (sid,))
    return {
        "session": {k: v for k, v in ses.items() if k != "diagram_json"}, "question": q, "sections": secs,
        "diagram": diagram_mod.normalize(json.loads(ses["diagram_json"])) if ses.get("diagram_json") else diagram_mod.empty_diagram(),
        "grade": json.loads(sg["result_json"]) if sg else None,
        "grade_meta": {k: sg[k] for k in ("id", "model", "duration_s", "created_at")} if sg else None,
        "grade_job": _latest_job("grade_session", sid),
        "usage": costs.session_usage(sid),
        "costs": costs.session_costs(sid, sg["model"] if sg else None),
    }


# ---- questions ---------------------------------------------------------------

class NewQuestion(BaseModel):
    title: str
    prompt: str


@app.get("/api/questions")
async def list_questions(include_hints: bool = False):
    out = []
    imported = decks.question_ids_with_decks()
    for q in db.rows("SELECT q.* FROM questions q WHERE q.hidden=0 ORDER BY q.is_custom, q.id"):
        q["has_deck"] = q["id"] in imported
        q["stresses"] = json.loads(q.pop("stresses_json") or "[]")
        if not include_hints:
            q.pop("crux_hints", None)
        stats = db.one("SELECT COUNT(*) n, MAX(started_at) last FROM sessions WHERE question_id=?", (q["id"],))
        q["attempts"] = stats["n"]
        last = db.one("SELECT g.result_json FROM session_grades g JOIN sessions s ON s.id=g.session_id "
                      "WHERE s.question_id=? AND g.status='done' ORDER BY g.id DESC LIMIT 1", (q["id"],))
        q["last_score"] = json.loads(last["result_json"]).get("overall_score") if last else None
        out.append(q)
    return out


@app.post("/api/questions")
async def add_question(body: NewQuestion):
    title, prompt = body.title.strip(), body.prompt.strip()
    if not title or not prompt:
        raise HTTPException(400, "title and prompt required")
    slug = "custom-" + re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40]
    if db.one("SELECT 1 FROM questions WHERE slug=?", (slug,)):
        slug += f"-{int(time.time())}"
    qid = db.execute("INSERT INTO questions(slug,title,prompt,stresses_json,crux_hints,is_custom,created_at,source) "
                     "VALUES(?,?,?,?,'',1,?,'user')", (slug, title, prompt, json.dumps(config.DIMENSIONS), time.time()))
    return _question(qid)


class QuestionPatch(BaseModel):
    title: str | None = None
    prompt: str | None = None


def _custom_question(qid: int) -> dict:
    q = _question(qid)
    if not q["is_custom"]:
        raise HTTPException(409, "only your own questions can be changed")
    return q


@app.patch("/api/questions/{qid}")
async def edit_question(qid: int, body: QuestionPatch):
    q = _custom_question(qid)
    title = q["title"] if body.title is None else body.title.strip()
    prompt = q["prompt"] if body.prompt is None else body.prompt.strip()
    if not title or not prompt:
        raise HTTPException(400, "title and prompt required")
    db.execute("UPDATE questions SET title=?, prompt=? WHERE id=?", (title, prompt, qid))
    return _question(qid)


@app.delete("/api/questions/{qid}")
async def delete_question(qid: int):
    _custom_question(qid)
    if db.one("SELECT 1 FROM sessions WHERE question_id=?", (qid,)):
        db.execute("UPDATE questions SET hidden=1 WHERE id=?", (qid,))
        return {"ok": True, "hidden": True}
    db.execute("DELETE FROM questions WHERE id=?", (qid,))
    return {"ok": True, "hidden": False}


# ---- sessions ------------------------------------------------------------------

class NewSession(BaseModel):
    question_id: int | None = None
    mode: str | None = None
    interactive: bool | None = None  # grade and read feedback aloud after each section; None uses the saved default


@app.post("/api/sessions")
async def create_session(body: NewSession):
    if body.question_id:
        qid = _question(body.question_id)["id"]
    elif body.mode == "random":
        qid = random.choice(db.rows("SELECT id FROM questions WHERE hidden=0"))["id"]
    else:
        raise HTTPException(400, "question_id or mode required")
    conn = db.connect()
    live = int(body.interactive) if body.interactive is not None else int(config.get_setting(conn, "show_feedback_live") == "1")
    sid = db.execute("INSERT INTO sessions(question_id,status,model,started_at,show_feedback_live) "
                     "VALUES(?,'in_progress',NULL,?,?)", (qid, time.time(), live))
    for i, sec in enumerate(config.load_framework()):
        conn.execute("INSERT INTO sections(session_id,key,ord,budget_sec) VALUES(?,?,?,?)",
                     (sid, sec["key"], i + 1, sec["budget_sec"]))
    conn.commit()
    return {"id": sid, "question_id": qid}


@app.get("/api/sessions")
async def list_sessions():
    out = []
    for s in db.rows("SELECT s.*, q.title FROM sessions s JOIN questions q ON q.id=s.question_id ORDER BY s.id DESC"):
        g = db.one("SELECT result_json FROM session_grades WHERE session_id=? AND status='done' ORDER BY id DESC LIMIT 1",
                   (s["id"],))
        r = json.loads(g["result_json"]) if g else {}
        s["overall_score"], s["overall_level"] = r.get("overall_score"), r.get("overall_level")
        s["sections_saved"] = db.one("SELECT COUNT(*) n FROM sections WHERE session_id=? AND status='saved'",
                                     (s["id"],))["n"]
        s["sections_total"] = db.one("SELECT COUNT(*) n FROM sections WHERE session_id=?", (s["id"],))["n"]
        out.append(s)
    return out


class InteractiveBody(BaseModel):
    on: bool


@app.put("/api/sessions/{sid}/interactive")
async def set_interactive(sid: int, body: InteractiveBody):
    """Interactive mode: feedback is shown (and read aloud by the UI) after each section instead of only in the final report."""
    session_payload(sid)  # 404s for an unknown session
    db.execute("UPDATE sessions SET show_feedback_live=? WHERE id=?", (int(body.on), sid))
    return {"interactive": body.on}


@app.get("/api/sessions/{sid}")
async def get_session(sid: int):
    return session_payload(sid)


def _section(sid: int, key: str) -> dict:
    sec = db.one("SELECT * FROM sections WHERE session_id=? AND key=?", (sid, key))
    if not sec:
        raise HTTPException(404, "section not found")
    return sec


@app.post("/api/sessions/{sid}/sections/{key}/audio")
async def upload_audio(sid: int, key: str, file: UploadFile = File(...)):
    sec = _section(sid, key)
    ctype = (file.content_type or "").lower()
    ext = "webm" if "webm" in ctype else "mp4" if ("mp4" in ctype or "m4a" in ctype or "aac" in ctype) else \
        (file.filename or "").rsplit(".", 1)[-1].lower() if file.filename and "." in file.filename else "webm"
    if ext not in ("webm", "mp4", "m4a", "wav", "ogg", "mp3"):
        ext = "webm"
    folder = config.AUDIO_DIR / str(sid)
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob(f"{sec['ord']:02d}-{key}.*"):
        old.unlink()
    audio = folder / f"{sec['ord']:02d}-{key}.{ext}"
    wav = folder / f"{sec['ord']:02d}-{key}.wav"
    data = await file.read()
    if not data:
        raise HTTPException(400, "empty upload")
    audio.write_bytes(data)
    try:
        await transcribe.convert_to_wav(audio, wav)
    except RuntimeError as e:
        raise HTTPException(400, str(e))
    db.execute("UPDATE sections SET audio_path=?, wav_path=?, transcript_raw=NULL, transcript_edited=NULL, "
               "segments_json=NULL, status='recorded' WHERE id=?", (str(audio), str(wav), sec["id"]))
    return {"job_id": jobs.enqueue("transcribe", sec["id"])}


class TranscriptBody(llm_status.ModelBody):
    text: str | None = None
    duration_sec: float | None = None
    diagram: dict | None = None  # canvas as of this save; snapshotted with the section
    defer_grading: bool = False  # the section is about to be probed: it is graded once the probe is answered


class DiagramBody(BaseModel):
    format: str = diagram_mod.FORMAT
    elements: list = []


@app.put("/api/sessions/{sid}/diagram")
async def save_diagram(sid: int, body: DiagramBody):
    """Autosave of the live canvas."""
    if not db.one("SELECT 1 FROM sessions WHERE id=?", (sid,)):
        raise HTTPException(404, "session not found")
    d = diagram_mod.normalize(body.model_dump())
    blob = json.dumps(d)
    if len(blob) > diagram_mod.MAX_SCENE_BYTES:
        raise HTTPException(413, "diagram is too large to save")
    db.execute("UPDATE sessions SET diagram_json=? WHERE id=?", (blob, sid))
    return {"ok": True, "elements": len(d["elements"])}


@app.put("/api/sessions/{sid}/sections/{key}/transcript")
async def save_transcript(sid: int, key: str, body: TranscriptBody | None = None):
    body = body or TranscriptBody()
    model = None if body.defer_grading else await llm_status.require_model(body.model)
    if body.text is None:
        raise HTTPException(422, "text required")
    sec = _section(sid, key)
    dur = body.duration_sec if body.duration_sec and body.duration_sec > 0 else sec["duration_sec"]
    if body.diagram is not None:
        db.execute("UPDATE sessions SET diagram_json=? WHERE id=?", (json.dumps(diagram_mod.normalize(body.diagram)), sid))
    ses = db.one("SELECT diagram_json FROM sessions WHERE id=?", (sid,))
    db.execute("UPDATE sections SET transcript_edited=?, duration_sec=?, status='saved', diagram_json=? WHERE id=?",
               (body.text, dur, ses["diagram_json"], sec["id"]))
    transcribe.purge_audio(sec["id"])  # saved: the transcript is final, the recording is no longer needed
    if body.defer_grading:
        return {"job_id": None}
    return {"job_id": jobs.enqueue("grade_section", sec["id"], model=model)}


class ProbeAnswer(llm_status.ModelBody):
    text: str


@app.post("/api/sessions/{sid}/sections/{key}/probe")
async def start_probe(sid: int, key: str, body: llm_status.ModelBody | None = None):
    """Ask the interviewer to probe this (saved) section. One probe per section."""
    model = await llm_status.require_model(body.model if body else None)
    sec = _section(sid, key)
    if sec["status"] != "saved":
        raise HTTPException(400, "save the section first")
    row = db.one("SELECT question FROM probes WHERE section_id=?", (sec["id"],))
    if row and row["question"]:
        raise HTTPException(409, "this section was already probed")
    if not row:
        db.execute("INSERT INTO probes(section_id,created_at) VALUES(?,?)", (sec["id"], time.time()))
    return {"job_id": jobs.enqueue("probe", sec["id"], model=model)}


@app.post("/api/sessions/{sid}/sections/{key}/probe/transcribe")
async def transcribe_probe_answer(sid: int, key: str, file: UploadFile = File(...)):
    """Transcribe a spoken probe answer and return the text; nothing is stored, the candidate edits then submits it."""
    _section(sid, key)
    try:
        return {"text": await transcribe.transcribe_upload(await file.read(), file.content_type or "")}
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.put("/api/sessions/{sid}/sections/{key}/probe/answer")
async def answer_probe(sid: int, key: str, body: ProbeAnswer, model: llm_status.RequestedModel):
    sec = _section(sid, key)
    row = db.one("SELECT question FROM probes WHERE section_id=?", (sec["id"],))
    if not row or not row["question"]:
        raise HTTPException(400, "no probe to answer")
    if not body.text.strip():
        raise HTTPException(400, "answer is empty")
    db.execute("UPDATE probes SET answer=?, answered_at=? WHERE section_id=?", (body.text.strip(), time.time(), sec["id"]))
    return {"job_id": jobs.enqueue("grade_section", sec["id"], model=model)}


@app.delete("/api/sessions/{sid}/sections/{key}/probe")
async def skip_probe(sid: int, key: str, body: llm_status.ModelBody | None = None):
    """Drop a probe that never produced a question (failed or stuck), so the candidate is not blocked."""
    model = await llm_status.require_model(body.model if body else None)
    sec = _section(sid, key)
    row = db.one("SELECT question FROM probes WHERE section_id=?", (sec["id"],))
    if row and row["question"]:
        raise HTTPException(409, "the probe is already asked: answer it")
    db.execute("DELETE FROM jobs WHERE type='probe' AND ref_id=? AND status!='running'", (sec["id"],))
    db.execute("DELETE FROM probes WHERE section_id=?", (sec["id"],))
    return {"job_id": jobs.enqueue("grade_section", sec["id"], model=model)}


@app.post("/api/sessions/{sid}/finish")
async def finish_session(sid: int, body: llm_status.ModelBody | None = None):
    model = await llm_status.require_model(body.model if body else None)
    session_payload(sid)
    if db.one("SELECT 1 FROM probes p JOIN sections s ON s.id=p.section_id WHERE s.session_id=? AND p.question IS NOT NULL "
              "AND p.answer IS NULL", (sid,)):
        raise HTTPException(400, "answer the open probe first")
    unsaved = db.one("SELECT COUNT(*) n FROM sections WHERE session_id=? AND status!='saved'", (sid,))["n"]
    if unsaved:
        raise HTTPException(400, f"{unsaved} section(s) not saved yet")
    db.execute("UPDATE sessions SET status='grading', finished_at=? WHERE id=?", (time.time(), sid))
    return {"job_id": jobs.enqueue("grade_session", sid, model=model)}


@app.get("/api/jobs/{job_id}")
async def job_status(job_id: int):
    j = jobs.get_job(job_id)
    if not j:
        raise HTTPException(404, "job not found")
    return j


@app.post("/api/jobs/{job_id}/retry")
async def job_retry(job_id: int, body: llm_status.ModelBody | None = None):
    job = jobs.get_job(job_id)
    if not job:
        raise HTTPException(404, "job not found")
    model = None
    if job["type"] in jobs.LLM_TYPES:
        model = await llm_status.require_model(body.model if body else None)
        job = jobs.get_job(job_id)
        if not job:
            raise HTTPException(404, "job not found")
        if job["status"] in ("queued", "running"):
            raise HTTPException(409, "job is already active")
    jobs.retry_job(job_id, model=model)
    return {"ok": True}


@app.get("/api/sessions/{sid}/export.md")
async def export_session(sid: int):
    _, md = export.write_export(session_payload(sid))
    return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")


@app.delete("/api/sessions/{sid}")
async def delete_session(sid: int):
    session_payload(sid)
    conn = db.connect()
    secs = [r["id"] for r in db.rows("SELECT id FROM sections WHERE session_id=?", (sid,))]
    ph = ",".join("?" * len(secs)) or "NULL"
    if db.one(f"SELECT 1 FROM jobs WHERE status='running' AND ((type IN ('transcribe','grade_section','probe') AND ref_id IN ({ph})) "
              "OR (type='grade_session' AND ref_id=?))", (*secs, sid)):
        raise HTTPException(409, "A job for this session is still running. Try again in a moment.")
    for sec in secs:
        conn.execute("DELETE FROM jobs WHERE type IN ('transcribe','grade_section','probe') AND ref_id=?", (sec,))
    conn.execute("DELETE FROM jobs WHERE type='grade_session' AND ref_id=?", (sid,))
    conn.execute("DELETE FROM sessions WHERE id=?", (sid,))  # sections, grades and probes cascade
    conn.commit()
    import shutil
    shutil.rmtree(config.AUDIO_DIR / str(sid), ignore_errors=True)
    (config.EXPORT_DIR / f"{sid}.md").unlink(missing_ok=True)
    return {"ok": True}


app.include_router(code_routes.router)
app.include_router(programs.router)
app.include_router(content.router)
app.include_router(behavioral.router)
app.include_router(decks.router)


@app.get("/api/usage")
async def get_usage():
    return costs.usage()


@app.get("/api/plan_usage")
async def get_plan_usage():
    return costs.plan_usage()


@app.post("/api/plan_usage/refresh")
async def refresh_plan_usage(body: llm_status.ModelBody | None = None):
    """Run the tiny health call (a few tokens) to pull a fresh plan-limit snapshot."""
    model = await llm_status.require_model(body.model if body else None, backend="claude")
    res = await llm_status.test_call(model, kind="health")
    if not res["ok"]:
        raise HTTPException(502, res["error"])
    return costs.plan_usage()


@app.post("/api/sessions/{sid}/regrade")
async def regrade(sid: int, body: llm_status.ModelBody | None = None):
    model = await llm_status.require_model(body.model if body else None)
    session_payload(sid)
    db.execute("UPDATE sessions SET model=?, status='grading', finished_at=? WHERE id=?", (model, time.time(), sid))
    for sec in db.rows("SELECT id FROM sections WHERE session_id=? AND status='saved'", (sid,)):
        jobs.enqueue("grade_section", sec["id"], model=model)
    return {"job_id": jobs.enqueue("grade_session", sid, model=model)}


# ---- settings --------------------------------------------------------------------

@app.get("/api/settings")
async def get_settings():
    settings = config.all_settings(db.connect())
    settings.pop(llm_status.CACHE_KEY, None)
    return settings


@app.put("/api/settings")
async def put_settings(body: dict):
    try:
        config.put_settings(db.connect(), body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if any(key == "claude_path" or key.startswith("model_") for key in body):
        llm_status.invalidate()
    return await get_settings()


# ---- providers (API keys + model lists) ------------------------------------------------

def _provider(name: str) -> str:
    if name not in providers.PROVIDERS:
        raise HTTPException(404, "unknown provider")
    return name


class KeyBody(BaseModel):
    key: str


@app.get("/api/providers")
async def get_providers():
    return providers.key_status()


@app.put("/api/providers/{name}/key")
async def put_provider_key(name: str, body: KeyBody):
    name = _provider(name)
    key = body.key.strip()
    try:
        await providers.test_key(name, key)  # a bad paste must not overwrite a working key
        providers.set_key(name, key)
    except ValueError as e:
        raise HTTPException(400, str(e))
    llm_status.invalidate()
    return providers.key_status()


@app.delete("/api/providers/{name}/key")
async def delete_provider_key(name: str):
    providers.delete_key(_provider(name))
    llm_status.invalidate()
    return providers.key_status()


@app.get("/api/providers/{name}/models")
async def provider_models(name: str):
    try:
        return await providers.list_models(_provider(name))
    except RuntimeError as e:
        raise HTTPException(502, str(e))


@app.post("/api/providers/{name}/use")
async def use_provider_for_grading(name: str):
    """One click for people without Claude: grade sections and the overall result with this provider's best free model."""
    name = _provider(name)
    if not providers.get_key(name):
        raise HTTPException(400, "Add an API key for this provider first.")
    try:
        models = await providers.list_models(name)
    except RuntimeError as e:
        raise HTTPException(502, str(e))
    chosen = providers.recommend(models)
    if not chosen:
        raise HTTPException(502, "No suitable model was found. Pick one in Settings.")
    config.put_settings(db.connect(), {"model_section": f"{name}:{chosen}", "model_holistic": f"{name}:{chosen}"})
    llm_status.invalidate()
    return {"model": f"{name}:{chosen}"}


# ---- UI --------------------------------------------------------------------------------

# The bundled app (and `STATIC_EXPORT=1 npm run build`) serves the exported UI from this same process.
WEB_DIR = Path(__file__).resolve().parent.parent / "web" / "out"

if (WEB_DIR / "index.html").exists():
    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
else:
    @app.get("/")
    async def index():
        """In development the UI is the Next.js dev server; this API only serves /api."""
        return RedirectResponse(os.environ.get("WEB_URL", "http://127.0.0.1:3000"))
