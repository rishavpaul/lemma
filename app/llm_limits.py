"""Plan-limit readers and the limit-aware model recommender. No model call, no tokens."""

import asyncio
import json
import os
import subprocess
import time
from datetime import datetime
from pathlib import Path

from . import config, db
from .llm_cli import CLI_BACKENDS

# ---- tuning table: edit here ------------------------------------------------------------------
HEAVY = {"code_review", "grade_session", "behavioral_review", "code_spec", "code_brief", "code_gen"}
MEDIUM = {"grade_section", "probe"}
LIGHT = {"code_hint", "coach", "deck_chat"}
STRENGTH = {"opus": 10, "fable": 8, "sonnet": 7, "haiku": 4, "grok-4.7": 9, "grok-4.6": 7, "composer-2.5": 5}
STRENGTH_CODEX, STRENGTH_GROK_OTHER, STRENGTH_HOSTED, ADEQUATE = 9, 7, 5, 6
SETTING_FOR_TASK = {"code_review": "model_code_review", "code_hint": "model_code_hint", "deck_chat": "model_deck_chat",
                    "code_gen": "model_code_gen", "code_spec": "model_code_gen", "code_brief": "model_code_gen",
                    "grade_section": "model_section", "probe": "model_section", "grade_session": "model_holistic",
                    "behavioral_review": "model_behavioral"}
TTL = {"claude": 0, "codex": 60, "grok": 120}  # claude reads the local DB, no cache needed
LOW, EXHAUSTED = 0.20, 0.95
SOON_S, SOON_USED = 24 * 3600, 0.90

_cache: dict[str, tuple[float, dict]] = {}


def _limit(windows: list[dict], note: str = "", allowed: bool = True) -> dict:
    if not windows:
        return {"windows": [], "headroom": None, "state": "unknown", "note": note or "No limit data."}
    used = max(w["used"] for w in windows)
    headroom = max(0.0, 1 - used)
    state = "exhausted" if used >= EXHAUSTED or not allowed else "low" if headroom < LOW else "ok"
    return {"windows": windows, "headroom": headroom, "state": state, "note": note}


def _unknown(note: str) -> dict:
    return _limit([], note)


def _window(name: str, used, resets, as_of: float, now: float) -> dict | None:
    if not isinstance(used, (int, float)):
        return None
    resets = resets if isinstance(resets, (int, float)) and resets > 0 else None
    if resets is not None and resets <= now:
        used = 0  # the window has rolled over since the snapshot
    return {"name": name, "used": min(1.0, max(0.0, float(used))), "resets_at": resets, "as_of": as_of}


def read_claude(now: float | None = None) -> dict:
    now = now or time.time()
    try:
        row = db.one("SELECT * FROM plan_usage ORDER BY id DESC LIMIT 1")
    except Exception:
        row = None
    if not row:
        return _unknown("No Claude usage snapshot yet.")
    ws = [_window("5h", row["five_hour_util"], row["five_hour_resets"], row["created_at"], now),
          _window("week", row["seven_day_util"], row["seven_day_resets"], row["created_at"], now)]
    status = (row["status"] or "allowed").lower()
    allowed = not status.startswith(("rejected", "blocked", "denied", "exceeded"))
    age = int((now - row["created_at"]) / 60)
    return _limit([w for w in ws if w], f"Snapshot {age} min old.", allowed)


def _codex_home() -> Path:
    return Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")


def read_codex(now: float | None = None) -> dict:
    now = now or time.time()
    try:
        files = sorted(_codex_home().glob("sessions/**/rollout-*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)
        for path in files[:5]:
            with path.open("rb") as f:
                f.seek(0, 2)
                size = f.tell()
                f.seek(max(0, size - 262144))
                lines = f.read().decode(errors="replace").splitlines()
            for line in reversed(lines):
                if '"rate_limits"' not in line:
                    continue
                try:
                    obj = json.loads(line)
                    rl = obj["payload"]["rate_limits"]
                    as_of = path.stat().st_mtime
                    ws = []
                    for name, key in (("5h", "primary"), ("week", "secondary")):
                        part = rl.get(key) or {}
                        pct = part.get("used_percent")
                        ws.append(_window(name, pct / 100 if isinstance(pct, (int, float)) else None,
                                          part.get("resets_at"), as_of, now))
                except (ValueError, KeyError, TypeError, AttributeError):
                    continue
                ws = [w for w in ws if w]
                if ws:
                    return _limit(ws, f"Snapshot {int((now - as_of) / 60)} min old.")
    except OSError:
        pass
    return _unknown("No Codex usage found.")


def read_grok(now: float | None = None) -> dict:
    now = now or time.time()
    path = CLI_BACKENDS["grok"].find()
    if not path:
        return _unknown("Grok CLI not found.")
    try:
        proc = subprocess.run([path, "usage", "--json"], capture_output=True, text=True, timeout=5,
                              stdin=subprocess.DEVNULL, env={**os.environ, "GROK_DISABLE_AUTOUPDATER": "1"})
        data = json.loads(proc.stdout)
        if proc.returncode != 0 or not isinstance(data, dict):
            raise ValueError
        resets = datetime.fromisoformat(str(data["resetsAt"]).replace("Z", "+00:00")).timestamp()
        w = _window("week", data["usedPercent"] / 100, resets, now, now)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return _unknown("Could not read Grok usage.")
    if not w:
        return _unknown("Could not read Grok usage.")
    return _limit([w], allowed=str(data.get("status", "ok")).lower() in ("ok", "allowed"))


READERS = {"claude": read_claude, "codex": read_codex, "grok": read_grok}


def limits_sync(refresh: bool = False) -> dict:
    now = time.time()
    out = {}
    for name, fn in READERS.items():
        hit = _cache.get(name)
        if hit and not refresh and TTL[name] and now - hit[0] < TTL[name]:
            out[name] = hit[1]
            continue
        try:
            out[name] = fn()
        except Exception:  # any reader failure degrades to unknown
            out[name] = _unknown("Could not read limits.")
        if TTL[name]:
            _cache[name] = (now, out[name])
    return {"as_of": now, "backends": out}


async def limits(refresh: bool = False) -> dict:
    return await asyncio.to_thread(limits_sync, refresh)


# ---- recommender ------------------------------------------------------------------------------

def strength(model: str) -> int:
    prov, _, name = model.partition(":")
    if prov == "codex":
        return STRENGTH_CODEX
    if prov == "grok":
        return STRENGTH.get(name, STRENGTH_GROK_OTHER)
    if prov in ("openrouter", "groq"):
        return STRENGTH_HOSTED
    if model in STRENGTH:
        return STRENGTH[model]
    return next((v for k, v in STRENGTH.items() if k in model), 7)


def task_class(task: str) -> str:
    return "heavy" if task in HEAVY else "light" if task in LIGHT else "medium"


def _fmt_reset(ts: float) -> str:
    d = datetime.fromtimestamp(ts)
    when = d.strftime("%-I:%M %p").lower()
    return when if d.date() == datetime.now().date() else d.strftime("%a ") + when


def _why(backend: str, lim: dict, now: float) -> str:
    if lim["headroom"] is None:
        return f"{backend} usage is unknown"
    w = max(lim["windows"], key=lambda w: w["used"])
    text = f"{backend} has {round(lim['headroom'] * 100)}% left"
    if w["resets_at"]:
        text += f", resets {_fmt_reset(w['resets_at'])}"
    return text


def _candidates(avail: dict) -> list[tuple[str, str]]:
    out = []
    for backend, b in avail["backends"].items():
        if b["state"] != "ready":
            continue
        for m in b["models"]:
            out.append((m if backend in ("claude",) else f"{backend}:{m}", backend))
    return out


def recommend_from(task: str, avail: dict, lims: dict, preferred: str | None = None, now: float | None = None) -> dict:
    now = now or time.time()
    cls = task_class(task)
    cands = _candidates(avail)
    ranked = []
    for model, backend in cands:
        lim = lims["backends"].get(backend)
        metered = lim is None
        if metered:
            lim = {"windows": [], "headroom": None, "state": "ok", "note": ""}
        head = 0.5 if lim["headroom"] is None else lim["headroom"]
        st = strength(model)
        if cls == "heavy":
            score = st + 1.5 * head
        elif cls == "light":
            score = 10 * head - 0.2 * st - (0 if st >= ADEQUATE else 5)
        else:
            score = 0.5 * st + 5 * head
        bonus = any(w["resets_at"] and w["resets_at"] - now <= SOON_S and w["used"] < SOON_USED
                    for w in lim["windows"])
        if bonus:
            score += 1.5
        if preferred == model:
            score += 0.25
        if metered:
            score -= 100  # hosted providers only win when every CLI is out
        elif lim["state"] == "exhausted":
            score -= 1000
        reason = (f"hosted {backend} (metered); no plan limit applies" if metered else _why(backend, lim, now)
                  + (" and a window resets soon, so use it" if bonus else "")
                  + (" (estimated)" if lim["headroom"] is None else ""))
        ranked.append({"model": model, "backend": backend, "headroom": lim["headroom"], "score": round(score, 3),
                       "reason": reason, "_state": lim["state"], "_metered": metered})
    ranked.sort(key=lambda r: -r["score"])
    cli = [r for r in ranked if not r["_metered"]]
    live = [r for r in cli if r["_state"] != "exhausted"]
    top = live[0] if live else (next((r for r in ranked if r["_metered"]), None))
    if not top and ranked:
        top = ranked[0]
    for r in ranked:
        r.pop("_metered"), r.pop("_state")
    if not top:
        return {"task": task, "model": None, "backend": None, "reason": "No backend is ready.", "ranked": [], "as_of": now}
    if not live:
        reason = "Every subscription CLI is out of quota; " + (
            f"using metered {top['backend']}." if top["backend"] in ("openrouter", "groq") else
            f"{top['reason']}.")
    else:
        why = {"heavy": "strongest model with headroom", "medium": "a balance of strength and headroom",
               "light": "adequate and saves stronger models"}[cls]
        reason = f"{top['reason']}; {why}."
    return {"task": task, "model": top["model"], "backend": top["backend"], "reason": reason, "ranked": ranked, "as_of": now}


async def recommend(task: str) -> dict:
    from . import llm_status
    avail = await llm_status.availability()
    lims = await limits()
    preferred = None
    key = SETTING_FOR_TASK.get(task)
    if key in config.DEFAULT_SETTINGS:
        preferred = config.get_setting(db.connect(), key)
    return recommend_from(task, avail, lims, preferred)
