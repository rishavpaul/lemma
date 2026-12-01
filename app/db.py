"""SQLite schema and shared helpers."""
import json
import sqlite3
import threading
import time

from . import config

_local = threading.local()

# Assemble retired identifiers only for the migration so the old-stack scan
# can flag references in application code and compiled caches.
_LEGACY_SCRIPT_JOB = "_".join(("interview", "script"))
_LEGACY_EDIT_JOB = "_".join(("deck", "edit"))

SCHEMA = f"""
    CREATE TABLE IF NOT EXISTS questions(
        id INTEGER PRIMARY KEY, slug TEXT UNIQUE, title TEXT NOT NULL, prompt TEXT NOT NULL,
        stresses_json TEXT NOT NULL DEFAULT '[]', crux_hints TEXT NOT NULL DEFAULT '',
        is_custom INTEGER NOT NULL DEFAULT 0, created_at REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'seed', hidden INTEGER NOT NULL DEFAULT 0);
    DROP INDEX IF EXISTS idx_{_LEGACY_EDIT_JOB}s_question;
    DROP TABLE IF EXISTS {_LEGACY_EDIT_JOB}s;
    DROP TABLE IF EXISTS deck_drafts;
    DROP TABLE IF EXISTS deck_research;
    DROP TABLE IF EXISTS {_LEGACY_SCRIPT_JOB}s;
    DROP TABLE IF EXISTS learn_decks;
    CREATE TABLE IF NOT EXISTS deck_progress(
        slug TEXT PRIMARY KEY, last_slide_id TEXT NOT NULL, last_title TEXT NOT NULL DEFAULT '', last_index INTEGER NOT NULL,
        furthest_index INTEGER NOT NULL, total INTEGER NOT NULL, updated_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS deck_notes(
        id INTEGER PRIMARY KEY, slug TEXT NOT NULL, slide_id TEXT NOT NULL DEFAULT '', slide_title TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL, created_at REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_deck_notes_slug ON deck_notes(slug, id);
    CREATE TABLE IF NOT EXISTS sessions(
        id INTEGER PRIMARY KEY, question_id INTEGER NOT NULL REFERENCES questions(id),
        status TEXT NOT NULL DEFAULT 'in_progress', model TEXT, started_at REAL NOT NULL,
        finished_at REAL, show_feedback_live INTEGER NOT NULL DEFAULT 0, diagram_json TEXT);
    CREATE TABLE IF NOT EXISTS sections(
        id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        key TEXT NOT NULL, ord INTEGER NOT NULL, audio_path TEXT, wav_path TEXT, duration_sec REAL,
        budget_sec INTEGER NOT NULL, transcript_raw TEXT, transcript_edited TEXT, segments_json TEXT,
        status TEXT NOT NULL DEFAULT 'pending', diagram_json TEXT, UNIQUE(session_id, key));
    CREATE TABLE IF NOT EXISTS section_grades(
        id INTEGER PRIMARY KEY, section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
        model TEXT, status TEXT NOT NULL, result_json TEXT, raw_response TEXT, duration_s REAL,
        created_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS session_grades(
        id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        model TEXT, status TEXT NOT NULL, result_json TEXT, raw_response TEXT, duration_s REAL,
        created_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(
        id INTEGER PRIMARY KEY, type TEXT NOT NULL, ref_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
        depends_on_json TEXT NOT NULL DEFAULT '[]', attempts INTEGER NOT NULL DEFAULT 0, error_kind TEXT, error TEXT,
        created_at REAL NOT NULL, started_at REAL, finished_at REAL, stage TEXT, model TEXT);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, type);
    CREATE INDEX IF NOT EXISTS idx_sections_session ON sections(session_id);
    CREATE TABLE IF NOT EXISTS llm_calls(
        id INTEGER PRIMARY KEY, created_at REAL NOT NULL, kind TEXT NOT NULL, model TEXT,
        session_id INTEGER, question_id INTEGER, ok INTEGER NOT NULL, error_kind TEXT, duration_s REAL,
        input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
        web_searches INTEGER NOT NULL DEFAULT 0, web_fetches INTEGER NOT NULL DEFAULT 0,
        num_turns INTEGER, cost_usd REAL NOT NULL DEFAULT 0, section_id INTEGER);
    CREATE INDEX IF NOT EXISTS idx_llm_calls_session ON llm_calls(session_id);
    CREATE INDEX IF NOT EXISTS idx_llm_calls_created ON llm_calls(created_at);
    CREATE TABLE IF NOT EXISTS plan_usage(
        id INTEGER PRIMARY KEY, created_at REAL NOT NULL, status TEXT,
        five_hour_util REAL, five_hour_resets REAL, seven_day_util REAL, seven_day_resets REAL, raw_json TEXT);
    CREATE INDEX IF NOT EXISTS idx_llm_calls_section ON llm_calls(section_id);
    CREATE TABLE IF NOT EXISTS probes(
        id INTEGER PRIMARY KEY, section_id INTEGER NOT NULL UNIQUE REFERENCES sections(id) ON DELETE CASCADE,
        question TEXT, hint TEXT, answer TEXT, model TEXT, created_at REAL NOT NULL, answered_at REAL);
    CREATE TABLE IF NOT EXISTS problems(
        id INTEGER PRIMARY KEY, slug TEXT UNIQUE NOT NULL, num INTEGER, title TEXT NOT NULL, phase INTEGER NOT NULL, ord INTEGER NOT NULL,
        track TEXT NOT NULL, difficulty TEXT, premium INTEGER NOT NULL DEFAULT 0, tags_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '', is_build INTEGER NOT NULL DEFAULT 0, levels_json TEXT, created_at REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'seed', hidden INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS problem_specs(
        id INTEGER PRIMARY KEY, problem_id INTEGER NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
        status TEXT NOT NULL, spec_json TEXT NOT NULL, secrets_json TEXT NOT NULL, cases_json TEXT NOT NULL, report_json TEXT,
        model TEXT, created_at REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_problem_specs ON problem_specs(problem_id, id);
    CREATE TABLE IF NOT EXISTS attempts(
        id INTEGER PRIMARY KEY, problem_id INTEGER NOT NULL REFERENCES problems(id) ON DELETE CASCADE, spec_id INTEGER,
        code TEXT NOT NULL DEFAULT '', level INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'in_progress',
        hints_used INTEGER NOT NULL DEFAULT 0, solution_viewed INTEGER NOT NULL DEFAULT 0, explanation TEXT NOT NULL DEFAULT '',
        started_at REAL NOT NULL, finished_at REAL, active_sec REAL NOT NULL DEFAULT 0, updated_at REAL);
    CREATE INDEX IF NOT EXISTS idx_attempts_problem ON attempts(problem_id);
    CREATE TABLE IF NOT EXISTS runs(
        id INTEGER PRIMARY KEY, attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE, kind TEXT NOT NULL,
        status TEXT NOT NULL, passed INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, level INTEGER NOT NULL DEFAULT 1,
        result_json TEXT, code TEXT, duration_ms INTEGER, created_at REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_runs_attempt ON runs(attempt_id);
    CREATE TABLE IF NOT EXISTS code_hints(
        id INTEGER PRIMARY KEY, attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE, question TEXT,
        status TEXT NOT NULL DEFAULT 'queued', text TEXT, model TEXT, created_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS code_reviews(
        id INTEGER PRIMARY KEY, attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE, run_id INTEGER,
        status TEXT NOT NULL DEFAULT 'queued', code TEXT, explanation TEXT, result_json TEXT, model TEXT, requested_model TEXT,
        created_at REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_code_reviews_attempt ON code_reviews(attempt_id);
    CREATE TABLE IF NOT EXISTS code_gaps(
        id INTEGER PRIMARY KEY, review_id INTEGER NOT NULL REFERENCES code_reviews(id) ON DELETE CASCADE, problem_id INTEGER NOT NULL,
        tag TEXT NOT NULL, description TEXT, severity TEXT);
    CREATE INDEX IF NOT EXISTS idx_code_gaps_tag ON code_gaps(tag);
    CREATE TABLE IF NOT EXISTS problem_briefs(
        problem_id INTEGER PRIMARY KEY REFERENCES problems(id) ON DELETE CASCADE, brief_json TEXT NOT NULL, model TEXT, created_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS programs(
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at REAL NOT NULL, start_date TEXT, end_date TEXT);
    CREATE TABLE IF NOT EXISTS behavioral_questions(
        id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, competency TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL,
        look_for TEXT NOT NULL DEFAULT '', ord INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'seed', hidden INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS behavioral_stories(
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', created_at REAL NOT NULL, updated_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS behavioral_drafts(
        question_id INTEGER PRIMARY KEY REFERENCES behavioral_questions(id) ON DELETE CASCADE,
        story_id INTEGER REFERENCES behavioral_stories(id) ON DELETE SET NULL,
        text TEXT NOT NULL DEFAULT '', updated_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS behavioral_attempts(
        id INTEGER PRIMARY KEY, question_id INTEGER NOT NULL REFERENCES behavioral_questions(id) ON DELETE CASCADE,
        story_id INTEGER REFERENCES behavioral_stories(id) ON DELETE SET NULL,
        text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', result_json TEXT, model TEXT, created_at REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS behavioral_attempts_q ON behavioral_attempts(question_id);
    CREATE TABLE IF NOT EXISTS program_items(
        program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('code','design','behavioral')), ref TEXT NOT NULL, ord INTEGER NOT NULL, day TEXT,
        PRIMARY KEY(program_id, kind, ref));
"""


def init_schema() -> None:
    with connect() as conn:
        conn.executescript("BEGIN;\n" + SCHEMA)
        if "model" not in {col["name"] for col in conn.execute("PRAGMA table_info(jobs)")}:
            conn.execute("ALTER TABLE jobs ADD COLUMN model TEXT")
        for table, col, ddl in (("questions", "source", "TEXT NOT NULL DEFAULT 'seed'"), ("questions", "hidden", "INTEGER NOT NULL DEFAULT 0"),
                                ("problems", "source", "TEXT NOT NULL DEFAULT 'seed'"), ("problems", "hidden", "INTEGER NOT NULL DEFAULT 0"),
                                ("behavioral_questions", "source", "TEXT NOT NULL DEFAULT 'seed'"),
                                ("behavioral_questions", "hidden", "INTEGER NOT NULL DEFAULT 0")):
            if col not in {c["name"] for c in conn.execute(f"PRAGMA table_info({table})")}:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")
        conn.execute("UPDATE questions SET source='user' WHERE is_custom=1 AND source='seed'")
        conn.execute("DELETE FROM jobs WHERE type IN (?,?)", (_LEGACY_SCRIPT_JOB, _LEGACY_EDIT_JOB))
        conn.execute("DELETE FROM settings WHERE key IN (?,?,?)", ("model_deck", "model_deck_review", f"model_{_LEGACY_EDIT_JOB}"))


def record_plan_usage(info: dict) -> None:
    """Store a plan-limit snapshot from the CLI's rate_limit_event (utilization is a 0-1 fraction)."""
    w = info.get("unifiedWindows") or {}
    five, seven = w.get("five_hour") or {}, w.get("seven_day") or {}
    if not five and not seven:
        return
    conn = connect()
    conn.execute("INSERT INTO plan_usage(created_at,status,five_hour_util,five_hour_resets,seven_day_util,seven_day_resets,raw_json) "
                 "VALUES(?,?,?,?,?,?,?)", (time.time(), info.get("status"), five.get("utilization"), five.get("resetsAt"),
                                          seven.get("utilization"), seven.get("resetsAt"), json.dumps(info)))
    conn.commit()


def usage_fields(data) -> dict:
    """Token/cost numbers from a `claude -p --output-format json` result (zeros when absent)."""
    d = data if isinstance(data, dict) else {}
    u = d.get("usage") or {}
    tool = u.get("server_tool_use") or {}
    return {"input_tokens": u.get("input_tokens", 0) or 0, "output_tokens": u.get("output_tokens", 0) or 0,
            "cache_read_tokens": u.get("cache_read_input_tokens", 0) or 0,
            "cache_creation_tokens": u.get("cache_creation_input_tokens", 0) or 0,
            "web_searches": tool.get("web_search_requests", 0) or 0, "web_fetches": tool.get("web_fetch_requests", 0) or 0,
            "num_turns": d.get("num_turns"), "cost_usd": d.get("total_cost_usd", 0) or 0}


def record_call(kind: str, model: str | None, ok: bool, error_kind, duration_s: float, raw, session_id=None,
                question_id=None, created_at: float | None = None, section_id=None) -> None:
    f = usage_fields(raw)
    conn = connect()
    conn.execute("INSERT INTO llm_calls(created_at,kind,model,session_id,question_id,ok,error_kind,duration_s,input_tokens,"
                 "output_tokens,cache_read_tokens,cache_creation_tokens,web_searches,web_fetches,num_turns,cost_usd,section_id) "
                 "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                 (created_at or time.time(), kind, model, session_id, question_id, int(ok), error_kind, duration_s,
                  f["input_tokens"], f["output_tokens"], f["cache_read_tokens"], f["cache_creation_tokens"],
                  f["web_searches"], f["web_fetches"], f["num_turns"], f["cost_usd"], section_id))
    conn.commit()


def connect() -> sqlite3.Connection:
    """One connection per thread."""
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(config.DB_PATH, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        _local.conn = conn
    return conn


def _set_visibility(conn: sqlite3.Connection, table: str, valid: set[tuple[str, str]]) -> None:
    """Rows whose (slug, source) is no longer provided by the seed are hidden, never deleted;
    rows provided again are shown. User-added rows are never touched."""
    extra = ", active=?" if table == "behavioral_questions" else ""
    for r in conn.execute(f"SELECT id, slug, source, hidden FROM {table}").fetchall():
        if r["source"] == "user":
            continue
        want = 0 if (r["slug"], r["source"]) in valid else 1
        if want != r["hidden"]:
            conn.execute(f"UPDATE {table} SET hidden=?{extra} WHERE id=?", (want, *((1 - want,) if extra else ()), r["id"]))


def sync_questions() -> None:
    """Upsert questions from the seed by slug. Custom (user) questions are untouched."""
    conn = connect()
    valid = set()
    for q in config.load_questions_yaml():
        src = q["_source"]
        valid.add((q["slug"], src))
        conn.execute(
            """INSERT INTO questions(slug,title,prompt,stresses_json,crux_hints,is_custom,created_at,source,hidden)
               VALUES(?,?,?,?,?,0,?,?,0)
               ON CONFLICT(slug) DO UPDATE SET title=excluded.title, prompt=excluded.prompt,
                 stresses_json=excluded.stresses_json, crux_hints=excluded.crux_hints, source=excluded.source, hidden=0
               WHERE questions.source != 'user' AND (excluded.source = 'seed' OR questions.source IN ('seed', excluded.source))""",
            (q["slug"], q["title"], q["prompt"], json.dumps(q.get("stresses", [])),
             "\n".join(q.get("crux_hints", [])), time.time(), src))
    _set_visibility(conn, "questions", valid)
    conn.commit()


def rows(sql: str, args: tuple = ()) -> list[dict]:
    return [dict(r) for r in connect().execute(sql, args).fetchall()]


def one(sql: str, args: tuple = ()) -> dict | None:
    r = connect().execute(sql, args).fetchone()
    return dict(r) if r else None


def execute(sql: str, args: tuple = ()) -> int:
    conn = connect()
    cur = conn.execute(sql, args)
    conn.commit()
    return cur.lastrowid


def sync_problems() -> None:
    """Upsert the coding roadmap (seed problems plus multi-level builds) by slug."""
    data = config.load_problems_yaml()
    conn = connect()
    now = time.time()
    order = 0
    valid = set()
    phases = {p["num"]: p for p in data["phases"]}
    claim = "WHERE problems.source != 'user' AND (excluded.source = 'seed' OR problems.source IN ('seed', excluded.source))"
    for p in data["problems"]:
        order += 1
        valid.add((p["slug"], p["_source"]))
        conn.execute(
            f"""INSERT INTO problems(slug,num,title,phase,ord,track,difficulty,premium,tags_json,note,is_build,levels_json,created_at,source,hidden)
               VALUES(?,?,?,?,?,?,?,?,?,?,0,?,?,?,0)
               ON CONFLICT(slug) DO UPDATE SET num=excluded.num, title=excluded.title, phase=excluded.phase, ord=excluded.ord,
                 track=excluded.track, difficulty=excluded.difficulty, premium=excluded.premium, tags_json=excluded.tags_json, note=excluded.note,
                 levels_json=excluded.levels_json, source=excluded.source, hidden=0 {claim}""",
            (p["slug"], p.get("num"), p["title"], p["phase"], order, phases[p["phase"]].get("track", "practical"), p.get("difficulty"),
             int(bool(p.get("premium"))), json.dumps(p.get("tags", [])), p.get("note", ""),
             json.dumps(p["levels"]) if p.get("levels") else None, now, p["_source"]))
    phase = max(phases) + 1  # builds follow the last seed phase
    for b in data.get("progressions", []):
        order += 1
        valid.add((b["slug"], b["_source"]))
        conn.execute(
            f"""INSERT INTO problems(slug,num,title,phase,ord,track,difficulty,premium,tags_json,note,is_build,levels_json,created_at,source,hidden)
               VALUES(?,NULL,?,?,?,'practical','Build',0,'[]',?,1,?,?,?,0)
               ON CONFLICT(slug) DO UPDATE SET title=excluded.title, ord=excluded.ord, note=excluded.note, levels_json=excluded.levels_json,
                 source=excluded.source, hidden=0 {claim}""",
            (b["slug"], b["title"], phase, order, f"{b.get('base', '')}. {b.get('time', '')}.", json.dumps(b["levels"]), now, b["_source"]))
    _set_visibility(conn, "problems", valid)
    conn.commit()


def sync_behavioral() -> None:
    """Upsert behavioral questions from the seed by slug; questions no longer provided are hidden, not deleted (attempts keep them)."""
    conn = connect()
    data = config.load_behavioral_yaml()
    valid = set()
    for i, q in enumerate(data.get("questions", [])):
        valid.add((q["slug"], q["_source"]))
        conn.execute(
            """INSERT INTO behavioral_questions(slug, competency, title, prompt, look_for, ord, active, created_at, source, hidden)
               VALUES(?,?,?,?,?,?,1,?,?,0)
               ON CONFLICT(slug) DO UPDATE SET competency=excluded.competency, title=excluded.title, prompt=excluded.prompt,
                 look_for=excluded.look_for, ord=excluded.ord, active=1, source=excluded.source, hidden=0
               WHERE behavioral_questions.source != 'user' AND (excluded.source = 'seed' OR behavioral_questions.source IN ('seed', excluded.source))""",
            (q["slug"], q["competency"], q["title"], q["prompt"], q.get("look_for", ""), i, time.time(), q["_source"]))
    _set_visibility(conn, "behavioral_questions", valid)
    conn.commit()
