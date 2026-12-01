"""Content: the generic seed is read directly (config.load_*_yaml); everything a user adds lives in their database with source 'user'.

This module syncs the seed into the database, converts rows from the removed "packs" work, imports custom entries from old
config/ copies of the seed files, and serves the catalog of everything a program can contain. It reads `config.DATA_DIR` at call time."""
import json
import logging
import time

import yaml
from fastapi import APIRouter

from . import config, db

log = logging.getLogger("coach")
router = APIRouter(prefix="/api")

USER_PHASE = 200  # the coding roadmap's "My problems" phase; seed phases are below it
USER_PHASE_NAME = "My problems"


def sync() -> None:
    """Bring the database in line with the seed."""
    db.sync_questions()
    db.sync_problems()
    db.sync_behavioral()


# ---------- one-time conversions ----------

def convert_pack_rows() -> int:
    """Rows left by the removed packs work (source 'pack:<name>') become the user's own. Idempotent."""
    conn = db.connect()
    n = conn.execute("UPDATE questions SET source='user', is_custom=1, hidden=0 WHERE source LIKE 'pack:%'").rowcount
    n += conn.execute("UPDATE problems SET source='user', phase=?, track='practical', is_build=0, hidden=0 WHERE source LIKE 'pack:%'",
                      (USER_PHASE,)).rowcount
    n += conn.execute("UPDATE behavioral_questions SET source='user', hidden=0, active=1 WHERE source LIKE 'pack:%'").rowcount
    conn.commit()
    return n


def _backup(path):
    bak = path.with_name(path.name + ".pre-packs.bak")
    if bak.exists():
        bak = path.with_name(f"{path.name}.{int(time.time())}.pre-packs.bak")
    path.rename(bak)
    return bak


def import_old_config() -> list[str]:
    """Entries of config/{questions,problems,behavioral}.yaml that are not in the seed become user rows; the file is then renamed
    <file>.pre-packs.bak (never deleted). A file that cannot be read is left in place. Idempotent: a second run finds no file."""
    done = []
    conn = db.connect()
    for fname in config.LAYERED_FILES:
        path = config.CONFIG_DIR / fname
        if not path.exists():
            continue
        try:
            old = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
            n = _import(conn, fname, old if isinstance(old, dict) else {"questions": old})
            conn.commit()
        except Exception as e:
            conn.rollback()
            log.warning("could not import %s: %s (left in place)", fname, e)
            continue
        _backup(path)
        done.append(fname)
        if n:
            log.info("imported %d custom entr(ies) from %s as your own", n, fname)
    return done


def _import(conn, fname: str, old: dict) -> int:
    now = time.time()
    n = 0
    if fname == "questions.yaml":
        seed = {q["slug"] for q in config.load_seed_questions()}
        for q in old.get("questions", []):
            if q["slug"] in seed:
                continue
            n += conn.execute(
                "INSERT OR IGNORE INTO questions(slug,title,prompt,stresses_json,crux_hints,is_custom,created_at,source,hidden) VALUES(?,?,?,?,?,1,?,'user',0)",
                (q["slug"], q["title"], q["prompt"], json.dumps(q.get("stresses", [])), "\n".join(q.get("crux_hints", [])), now)).rowcount
    elif fname == "behavioral.yaml":
        seed_data = config.load_seed_behavioral()
        seed = {q["slug"] for q in seed_data["questions"]}
        keys = {c["key"] for c in seed_data.get("competencies", [])}
        base = db.one("SELECT COALESCE(MAX(ord), 0) m FROM behavioral_questions")["m"]
        for q in old.get("questions", []):
            if q["slug"] in seed:
                continue
            if q["competency"] not in keys:
                log.warning("skipped behavioral question %r: competency %r is not a seed competency", q["slug"], q["competency"])
                continue
            added = conn.execute(
                "INSERT OR IGNORE INTO behavioral_questions(slug,competency,title,prompt,look_for,ord,active,created_at,source,hidden) VALUES(?,?,?,?,?,?,1,?,'user',0)",
                (q["slug"], q["competency"], q["title"], q["prompt"], q.get("look_for", ""), base + n + 1, now)).rowcount
            n += added
    else:
        seed_data = config.load_seed_problems()
        seed = {p["slug"] for p in seed_data["problems"]} | {b["slug"] for b in seed_data.get("progressions", [])}
        base = db.one("SELECT COALESCE(MAX(ord), 0) m FROM problems")["m"]
        for p in old.get("problems", []):
            if p["slug"] in seed:
                continue
            n += conn.execute(
                """INSERT OR IGNORE INTO problems(slug,num,title,phase,ord,track,difficulty,premium,tags_json,note,is_build,levels_json,created_at,source,hidden)
                   VALUES(?,NULL,?,?,?,'practical',?,0,?,?,0,?,?,'user',0)""",
                (p["slug"], p["title"], USER_PHASE, base + n + 1, p.get("difficulty") or "Medium", json.dumps(p.get("tags", [])), p.get("note", ""),
                 json.dumps(p["levels"]) if p.get("levels") else None, now)).rowcount
    return n


def startup() -> None:
    """Run at app start, after the schema exists."""
    convert_pack_rows()
    import_old_config()
    sync()


# ---------- catalog ----------

@router.get("/catalog")
async def catalog(kind: str | None = None, q: str = "", mine: int | None = None):
    """Everything a program can contain: [{kind, ref, title, subtitle, source, mine, done}]. Hidden rows are left out;
    q matches the title case-insensitively; mine=1 keeps only the user's own items, mine=0 only the standard ones."""
    from . import behavioral, programs
    from .code import routes as code_routes
    needle = q.strip().lower()
    out = []
    if kind in (None, "code"):
        src = {r["slug"]: r["source"] for r in db.rows("SELECT slug, source FROM problems")}
        for r in code_routes.roadmap_rows():
            out.append({"kind": "code", "ref": r["slug"], "title": r["title"], "subtitle": r["difficulty"] or "", "source": src.get(r["slug"], "seed"),
                        "done": r["status"] == "done"})
    if kind in (None, "design"):
        status = programs._design_status()
        for r in db.rows("SELECT id, title, source FROM questions WHERE hidden=0 ORDER BY id"):
            out.append({"kind": "design", "ref": str(r["id"]), "title": r["title"], "subtitle": "System design", "source": r["source"],
                        "done": status[str(r["id"])]["status"] == "done"})
    if kind in (None, "behavioral"):
        status = behavioral.status_map()
        for r in db.rows("SELECT id, title, competency, source FROM behavioral_questions WHERE hidden=0 AND active=1 ORDER BY ord, id"):
            if str(r["id"]) in status:
                out.append({"kind": "behavioral", "ref": str(r["id"]), "title": r["title"], "subtitle": r["competency"].replace("_", " "),
                            "source": r["source"], "done": status[str(r["id"])]["status"] == "done"})
    for it in out:
        it["mine"] = it["source"] == "user"
    return [it for it in out if (not needle or needle in it["title"].lower()) and (mine is None or it["mine"] == bool(mine))]
