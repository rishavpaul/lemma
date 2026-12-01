"use client";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, withModel } from "@/lib/api";
import { useLimits, type Limits } from "@/lib/llm-status";
import { useLlmStatus } from "@/lib/llm-status";
import { cn } from "@/lib/utils";
import { fmtDate } from "@/lib/format";

const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", grok: "Grok" };
const WINDOW: Record<string, string> = { "5h": "5-hour window", week: "Weekly window" };
const STATE_CLS: Record<string, string> = { ok: "text-mint", low: "text-signal", exhausted: "text-coral", unknown: "text-muted-foreground" };

function Win({ label, used, resets }: { label: string; used: number; resets: number | null }) {
  const pct = Math.round(used * 100);
  return (
    <div className="min-w-60 flex-1">
      <div className="flex items-baseline justify-between"><span className="text-[15px] font-semibold">{label}</span><span className={cn("fig text-[2.4rem]", pct >= 90 ? "text-coral" : pct >= 70 ? "text-signal" : "")}>{pct}%</span></div>
      <div className="mt-3 h-2.5 bg-muted"><div className={cn("ink-in h-full", pct >= 90 ? "bg-coral" : pct >= 70 ? "bg-signal" : "bg-foreground")} style={{ width: `${Math.min(100, pct)}%` }} /></div>
      <div className="mt-1.5 text-[13px] text-muted-foreground">{resets ? `Resets ${fmtDate(resets)}` : "Reset time unknown"}</div>
    </div>
  );
}

function Block({ id, l, children }: { id: string; l: Limits; children?: React.ReactNode }) {
  return (
    <div className="mb-10">
      <div className="mb-3 flex items-baseline gap-3"><h3 className="font-serif text-[1.25rem] font-medium">{NAMES[id] ?? id}</h3><span className={cn("text-[14px] font-medium", STATE_CLS[l.state])}>{l.state}</span>{l.note && <span className="text-[13px] text-muted-foreground">{l.note}</span>}</div>
      {l.windows.length ? <div className="flex flex-wrap gap-8">{l.windows.map((w) => <Win key={w.name} label={WINDOW[w.name] ?? w.name} used={w.used} resets={w.resets_at} />)}</div> : <p className="text-sm text-muted-foreground">No limit data yet.</p>}
      {children}
    </div>
  );
}

/** Plan limits for Claude, Codex and Grok. Renders nothing when /api/llm/limits is unavailable. */
export function PlanLimits({ claudeExtra, onClaudeRefreshed }: { claudeExtra?: React.ReactNode; onClaudeRefreshed?: () => void }) {
  const { data, error, loading, refresh } = useLimits();
  const { availability } = useLlmStatus();
  const [cErr, setCErr] = useState<string | null>(null);
  const [cBusy, setCBusy] = useState(false);
  if (!data) return <section className="mb-20">{error && <p className="mb-4 text-sm text-muted-foreground">Plan limits unavailable: {error}</p>}{claudeExtra}</section>;
  const ids = ["claude", "codex", "grok"].filter((k) => data.backends[k] && (k === "claude" || availability?.backends?.[k]?.state !== "not_installed"));
  return (
    <section className="mb-20">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><h2 className="font-serif text-[1.55rem] font-medium tracking-tight">Plan limits</h2>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void refresh()}><RefreshCw className={cn(loading && "animate-spin")} />Refresh</Button></div>
      {error && <p className="mb-4 text-sm text-coral">Refresh failed: {error}</p>}
      {ids.map((id) => (
        <Block key={id} id={id} l={data.backends[id]}>
          {id === "claude" && (
            <div className="mt-4">
              <div className="flex flex-wrap items-center gap-3">
                <Button size="sm" variant="outline" disabled={cBusy} onClick={async () => {
                  setCErr(null); setCBusy(true);
                  try { await api("/api/plan_usage/refresh", { method: "POST", body: withModel("haiku") }); await refresh(); onClaudeRefreshed?.(); }
                  catch (e) { setCErr((e as Error).message); } finally { setCBusy(false); }
                }}><RefreshCw className={cn(cBusy && "animate-spin")} />Refresh Claude</Button>
                <span className="text-sm text-muted-foreground">One tiny Haiku call (a few tokens) to read your plan limits.</span>
              </div>
              {cErr && <p className="mt-2 text-sm text-coral">{cErr}</p>}
            </div>
          )}
          {id === "claude" && claudeExtra}
        </Block>
      ))}
    </section>
  );
}
