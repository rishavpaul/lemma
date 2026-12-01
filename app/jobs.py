"""Persistent job queue with transcription and model workers."""
import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable

from . import config, db

log = logging.getLogger("coach.jobs")

TRANSCRIBE_TYPES = ("transcribe",)
LLM_TYPES = ("grade_section", "grade_session", "probe", "code_spec", "code_spec_batch", "code_review", "code_hint",
             "behavioral_review")
CODE_INTERACTIVE_TYPES = ("code_review", "code_hint", "behavioral_review")
CODE_BUILD_TYPES = ("code_spec",)
GENERAL_TYPES = tuple(t for t in LLM_TYPES if t not in CODE_INTERACTIVE_TYPES + CODE_BUILD_TYPES)
TERMINAL = ("done", "failed")

# type -> async handler(job: dict) -> None. A handler raises JobError to fail with a classified error.
HANDLERS: dict[str, Callable[[dict], Awaitable[None]]] = {}


class JobError(Exception):
    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind, self.message = kind, message


def register(job_type: str):
    def deco(fn):
        HANDLERS[job_type] = fn
        return fn
    return deco


def enqueue(job_type: str, ref_id: int, depends_on: list[int] | None = None, *, model: str | None = None) -> int:
    """Enqueue a job. An identical queued/running job for the same ref is reused."""
    if job_type in LLM_TYPES and not model:
        raise ValueError("model required")
    existing = db.one("SELECT id FROM jobs WHERE type=? AND ref_id=? AND model IS ? AND status IN ('queued','running')",
                      (job_type, ref_id, model))
    if existing:
        return existing["id"]
    return db.execute(
        "INSERT INTO jobs(type,ref_id,depends_on_json,created_at,model) VALUES(?,?,?,?,?)",
        (job_type, ref_id, json.dumps(depends_on or []), time.time(), model))


def get_job(job_id: int) -> dict | None:
    return db.one("SELECT * FROM jobs WHERE id=?", (job_id,))


def retry_job(job_id: int, *, model: str | None = None) -> None:
    db.execute("UPDATE jobs SET status='queued', error=NULL, error_kind=NULL, finished_at=NULL, model=? WHERE id=?",
               (model, job_id))


def reset_running() -> int:
    conn = db.connect()
    placeholders = ",".join("?" for _ in LLM_TYPES)
    conn.execute(
        f"UPDATE jobs SET status='failed', error_kind='consent', error='model required', finished_at=? "
        f"WHERE type IN ({placeholders}) AND status IN ('queued','running','pending_retry') AND model IS NULL",
        (time.time(), *LLM_TYPES),
    )
    cur = conn.execute("UPDATE jobs SET status='queued' WHERE status='running'")
    conn.commit()
    return cur.rowcount


def _ready(job: dict) -> bool:
    for dep in json.loads(job["depends_on_json"] or "[]"):
        d = get_job(dep)
        if d and d["status"] not in TERMINAL:
            return False
    if job["type"] == "grade_section":
        if db.one("SELECT 1 FROM probes WHERE section_id=? AND answer IS NULL", (job["ref_id"],)):
            return False  # waits for the candidate's probe answer
    if job["type"] == "grade_session":
        pending = db.one(
            "SELECT 1 FROM jobs j JOIN sections s ON s.id=j.ref_id WHERE j.type='grade_section' AND s.session_id=? "
            "AND j.status NOT IN ('done','failed') "
            "AND j.id=(SELECT MAX(id) FROM jobs WHERE type='grade_section' AND ref_id=j.ref_id)", (job["ref_id"],))
        if pending:
            return False
    return True


def _claim(types: tuple[str, ...]) -> dict | None:
    types = tuple(t for t in types if t in HANDLERS)
    if not types:
        return None
    q = ",".join("?" * len(types))
    # A probe goes first because the candidate is waiting on it. Builds receive the lowest priority.
    order = "CASE type WHEN 'probe' THEN 0 WHEN 'code_spec_batch' THEN 2 ELSE 1 END, id"
    for job in db.rows(
        f"SELECT * FROM jobs j WHERE status='queued' AND type IN ({q}) "
        "AND NOT EXISTS (SELECT 1 FROM jobs active WHERE active.type=j.type AND active.ref_id=j.ref_id "
        f"AND active.status='running') ORDER BY {order}", types,
    ):
        if _ready(job):
            db.execute("UPDATE jobs SET status='running', started_at=?, attempts=attempts+1 WHERE id=?",
                       (time.time(), job["id"]))
            return get_job(job["id"])
    return None


async def _run(job: dict) -> None:
    try:
        if job["type"] in LLM_TYPES and not job["model"]:
            raise JobError("consent", "model required")
        await HANDLERS[job["type"]](job)
        db.execute("UPDATE jobs SET status='done', finished_at=?, error=NULL, error_kind=NULL WHERE id=?",
                   (time.time(), job["id"]))
    except JobError as e:
        _fail(job, e.kind, e.message)
    except Exception as e:  # noqa: BLE001
        log.exception("job %s crashed", job["id"])
        _fail(job, "other", f"{type(e).__name__}: {e}")


def _fail(job: dict, kind: str, message: str) -> None:
    now = time.time()
    if kind == "rate_limit":
        status = "pending_retry"
    elif kind != "consent" and job["attempts"] < 2 and job["type"] in LLM_TYPES + TRANSCRIBE_TYPES:
        status = "queued"  # one automatic retry
    else:
        status = "failed"
    db.execute("UPDATE jobs SET status=?, error_kind=?, error=?, finished_at=? WHERE id=?",
               (status, kind, message[:2000], now, job["id"]))
    log.warning("job %s (%s) -> %s [%s] %s", job["id"], job["type"], status, kind, message[:200])


async def worker(name: str, types: tuple[str, ...], stop: asyncio.Event) -> None:
    while not stop.is_set():
        job = _claim(types)
        if job is None:
            await asyncio.sleep(0.5)
            continue
        await _run(job)


def start_workers(stop: asyncio.Event) -> list[asyncio.Task]:
    n = reset_running()
    if n:
        log.info("requeued %d running job(s) after restart", n)
    conc = int(config.get_setting(db.connect(), "claude_concurrency") or 1)
    tasks = [asyncio.create_task(worker("transcribe", TRANSCRIBE_TYPES, stop))]
    tasks += [asyncio.create_task(worker(f"claude{i}", GENERAL_TYPES, stop)) for i in range(max(1, min(2, conc)))]
    tasks.append(asyncio.create_task(worker("code_interactive", CODE_INTERACTIVE_TYPES, stop)))
    tasks.append(asyncio.create_task(worker("code_build", CODE_BUILD_TYPES, stop)))
    return tasks
