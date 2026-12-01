"use client";
/*
 * Usage:
 *   <RunWith task="code_review" disclose="Sends your code and the test results."
 *            defaultModel={settings.model_code_review}
 *            onRun={(model) => startReview({ model })}      // may return a Promise; reject = failed
 *            onCancel={cancelReview}                         // optional: shows Cancel while running
 *            doneBy={review?.model} />                       // optional: shows the done state
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { backendOf, modelValue, useLlmRecommend, useLlmStatus, type Limits } from "@/lib/llm-status";

const LABELS: Record<string, string> = { claude: "Claude", codex: "Codex", grok: "Grok", openrouter: "OpenRouter", groq: "Groq" };
const REASON: Record<string, string> = { not_installed: "not installed", not_signed_in: "not signed in", no_key: "no key", error: "not working" };
const MAX_HOSTED = 3;

interface Option { value: string; backend: string; name: string; cost: "subscription" | "metered"; limits?: Limits }

const key = (task: string) => `lemma.runwith.${task}`;
function lastUsed(task: string): string | null {
  try { return localStorage.getItem(key(task)); } catch { return null; }
}
function remember(task: string, v: string) {
  try { localStorage.setItem(key(task), v); } catch {}
}
const short = (v: string) => { const i = v.indexOf(":"); return i > 0 ? `${LABELS[v.slice(0, i)] ?? v.slice(0, i)} ${v.slice(i + 1)}` : `Claude ${v}`; };
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function limitText(l?: Limits): { left: string; muted: boolean } | null {
  if (!l || l.headroom === null || l.state === "unknown") return null;
  const resets = Math.min(...l.windows.map((w) => w.resets_at ?? Infinity));
  const when = Number.isFinite(resets) ? `, resets ${clock(resets)}` : "";
  const muted = l.state === "low" || l.state === "exhausted";
  return { left: `${Math.round(l.headroom * 100)}% left${when}`, muted };
}
const costLabel = (c: Option["cost"]) => (c === "subscription" ? "subscription" : "pay per use");

export function RunWith({ task, disclose, defaultModel, onRun, onCancel, running: runningProp, doneBy, className }: {
  task: string; disclose: string; defaultModel?: string;
  onRun: (model: string) => Promise<unknown> | void;
  onCancel?: () => void;
  /** Controlled running flag, for jobs that outlive the click. Omit to track the onRun promise. */
  running?: boolean;
  /** Model that produced the current result; shows the done state. */
  doneBy?: string | null;
  className?: string;
}) {
  const { availability, unknown } = useLlmStatus();
  const rec = useLlmRecommend(task);
  const [busy, setBusy] = useState<string | null>(null);
  const [since, setSince] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [failed, setFailed] = useState<{ model: string; msg: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [stored, setStored] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { const t = setTimeout(() => setStored(lastUsed(task)), 0); return () => clearTimeout(t); }, [task]);

  const options = useMemo<Option[]>(() => {
    if (!availability) return defaultModel ? [{ value: defaultModel, backend: backendOf(defaultModel), name: short(defaultModel), cost: "subscription" }] : [];
    const out: Option[] = [];
    for (const [b, info] of Object.entries(availability.backends)) {
      if (info.state !== "ready") continue;
      const hosted = b === "openrouter" || b === "groq";
      for (const m of hosted ? info.models.slice(0, MAX_HOSTED) : info.models) {
        out.push({ value: modelValue(b, m), backend: b, name: short(modelValue(b, m)), cost: info.cost, limits: info.limits });
      }
    }
    return out;
  }, [availability, defaultModel]);
  const unavailable = availability ? Object.entries(availability.backends).filter(([, i]) => i.state !== "ready") : [];

  const has = (v: string | null | undefined): v is string => !!v && options.some((o) => o.value === v);
  const focusValue = [picked, rec?.model, stored, defaultModel].find(has) ?? options[0]?.value;
  const recShown = has(rec?.model) ? rec : null;
  const hint = stored && has(stored) && stored !== focusValue ? stored : null;
  const running = runningProp ?? busy !== null;
  const runningModel = busy ?? doneBy ?? focusValue ?? "";

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - since) / 1000)), 1000);
    return () => clearInterval(t);
  }, [running, since]);

  const run = useCallback(async (model: string) => {
    remember(task, model);
    setPicked(model); setFailed(null); setAgain(false); setBusy(model); setSince(Date.now()); setElapsed(0);
    try {
      await onRun(model);
      if (alive.current) setDone(model);
    } catch (e) {
      if (alive.current) setFailed({ model, msg: e instanceof Error ? e.message : "The run failed." });
    } finally {
      if (alive.current) setBusy(null);
    }
  }, [onRun, task]);

  const root = useRef<HTMLDivElement>(null);
  function onKey(e: React.KeyboardEvent) {
    if (running || e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
    const o = options[Number(e.key) - 1];
    if (!o) return;
    e.preventDefault();
    setPicked(o.value);
    root.current?.querySelectorAll<HTMLButtonElement>("[data-opt]")[Number(e.key) - 1]?.focus();
  }

  const finished = done ?? doneBy ?? null;
  const showChoices = !running && (!finished || again || !!failed);
  const shown = options.filter((o) => o.value !== failed?.model);
  const btn = "inline-flex min-h-9 flex-col items-start rounded-[3px] px-3 py-1.5 text-left font-sans text-[14px] leading-tight outline-none focus-visible:outline-2 focus-visible:outline-ring";
  const link = "underline underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-ring";

  return (
    <div ref={root} onKeyDown={onKey} className={`space-y-3 ${className ?? ""}`}>
      <p className="text-[13px] text-muted-foreground">{disclose}</p>

      {showChoices && (
        <div role="group" aria-label="Run with" className="flex flex-wrap gap-2">
          {shown.map((o, i) => {
            const on = o.value === focusValue;
            const lim = limitText(o.limits);
            return (
              <button key={o.value} type="button" data-opt autoFocus={on && !finished} onClick={() => void run(o.value)}
                className={`${btn} ${on ? "bg-primary text-primary-foreground" : "bg-muted text-foreground hover:bg-secondary"} ${lim?.muted && !on ? "opacity-60" : ""}`}>
                <span>{i < 9 && <span className="mr-1.5 opacity-60">{i + 1}</span>}{o.name}</span>
                <span className="text-[12px] opacity-70">{costLabel(o.cost)}{lim ? `, ${lim.left}` : ""}</span>
              </button>
            );
          })}
          {shown.length === 0 && !unknown && <span className="text-[14px] text-muted-foreground">No model is ready. Fix one below.</span>}
        </div>
      )}

      {showChoices && (recShown || hint) && (
        <p className="text-[13px] text-muted-foreground">
          {recShown && <>Recommended: {recShown.reason}</>}
          {hint && <>{recShown ? " " : ""}Last used: {short(hint)}.</>}
        </p>
      )}

      {showChoices && unavailable.length > 0 && (
        <ul className="space-y-0.5 text-[13px] text-muted-foreground">
          {unavailable.map(([b, i]) => (
            <li key={b}>
              {LABELS[b] ?? b}: {REASON[i.state] ?? i.state}{i.detail ? ` (${i.detail})` : ""}.{" "}
              <Link href="/settings/" className={link}>Fix</Link>
            </li>
          ))}
        </ul>
      )}

      <div aria-live="polite" role="status" className="text-[14px]">
        {running && (
          <span className="inline-flex items-center gap-3 rounded-[3px] bg-card px-3 py-1.5">
            <span>Running with {short(runningModel)}, {elapsed}s</span>
            {onCancel && <button type="button" onClick={onCancel} className={link}>Cancel</button>}
          </span>
        )}
        {!running && failed && <span className="text-coral">Failed with {short(failed.model)}: {failed.msg} Pick another above.</span>}
        {!running && !failed && finished && (
          <span className="inline-flex items-center gap-3">
            <span>by {short(finished)}</span>
            {!again && <button type="button" onClick={() => setAgain(true)} className={link}>Run again with…</button>}
          </span>
        )}
      </div>
    </div>
  );
}
