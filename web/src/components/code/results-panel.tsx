"use client";
import { useState } from "react";
import { ChevronRight, Loader2, RotateCw } from "lucide-react";
import { Tomb } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/score-chip";
import { cn } from "@/lib/utils";
import type { CaseVerdict, CodeRerun, CodeRun, Verdict } from "@/lib/types";

const KIND: Record<string, string> = { example: "Example", edge: "Edge case", random: "Random", perf: "Stress" };

function Block({ label, text }: { label: string; text: string }) {
  return (
    <div className="min-w-0">
      <div className="mb-0.5 text-[12px] font-medium text-muted-foreground">{label}</div>
      <pre className="font-mono max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-[2px] bg-muted px-2 py-1.5 text-xs">{text}</pre>
    </div>
  );
}

/** `picked` is set on the rows that can be rerun (undefined hides the box); `again` marks a verdict that came from a rerun. */
function CaseRow({ c, defaultOpen, picked, onPick, again }: { c: CaseVerdict; defaultOpen: boolean; picked?: boolean; onPick?: (on: boolean) => void; again?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const detail = c.input !== undefined || c.stdout || c.trace || c.message;
  return (
    <li>
      <div className="flex items-center">
      {picked !== undefined && (
        <label className="flex cursor-pointer items-center self-stretch pl-5 pr-1">
          <input type="checkbox" checked={picked} onChange={(e) => onPick?.(e.target.checked)} className="size-4 cursor-pointer accent-code" aria-label={`Select ${c.name || KIND[c.kind] || c.kind}`} />
        </label>
      )}
      <button type="button" onClick={() => detail && setOpen((o) => !o)} aria-expanded={open}
        className={cn("flex min-w-0 flex-1 items-center gap-2.5 px-5 py-2.5 text-left text-[14px] transition-colors", detail && "hover:bg-muted")}>
        <Tomb done={c.passed} className={cn("shrink-0", c.passed ? "text-mint" : "text-coral")} label={c.passed ? "Passed" : "Failed"} />
        <span className="min-w-0 flex-1 truncate">{c.name || KIND[c.kind] || c.kind}</span>
        {again && <Pill tone={c.passed ? "mint" : "coral"}>{c.passed ? "passes now" : "still failing"}</Pill>}
        <Pill>{KIND[c.kind] ?? c.kind}</Pill>
        {c.level > 1 && <Pill tone="signal">L{c.level}</Pill>}
        <span className="num w-16 text-right text-[13px] text-muted-foreground">{c.ms} ms</span>
        {detail && <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />}
      </button>
      </div>
      {open && (
        <div className="grid gap-3 px-5 pb-4 pl-11 sm:grid-cols-2">
          {!c.passed && <p className="text-sm font-medium text-coral sm:col-span-2">{c.message}</p>}
          {c.input !== undefined && <Block label="Input" text={c.input} />}
          {c.expected !== undefined && <Block label="Expected" text={c.expected} />}
          {c.actual !== undefined && <Block label={c.passed ? "Output" : "Your output"} text={c.actual} />}
          {c.trace && <div className="sm:col-span-2"><Block label="Where it failed" text={c.trace} /></div>}
          {c.stdout && <div className="sm:col-span-2"><Block label="Printed by your code" text={c.stdout} /></div>}
          {!c.passed && c.input === undefined && <p className="text-xs text-muted-foreground sm:col-span-2">Hidden case: only the first few failures are shown in full.</p>}
        </div>
      )}
    </li>
  );
}

export function CompileErrors({ v }: { v: Verdict }) {
  return (
    <div className="rounded-[3px] bg-coral/10 p-3">
      <div className="mb-3 font-serif text-[1.3rem] text-coral">Does not compile</div>
      {v.compile.errors.length > 0 ? (
        <ul className="space-y-2">
          {v.compile.errors.slice(0, 6).map((e, i) => (
            <li key={i} className="text-sm"><span className="num text-xs text-muted-foreground">line {e.line}</span> {e.message}
              {e.detail && <pre className="font-mono mt-1 overflow-x-auto rounded-[2px] bg-muted px-2 py-1 text-xs">{e.detail.trimEnd()}</pre>}</li>
          ))}
        </ul>
      ) : <pre className="font-mono overflow-x-auto text-xs">{v.compile.output}</pre>}
    </div>
  );
}

/** The judge's verdict for a run: summary line, compile errors, and the cases (failures first, opened). */
/** Pass counts per level, when the run covered more than one. */
function LevelSummary({ cases }: { cases: CaseVerdict[] }) {
  const levels = [...new Set(cases.map((c) => c.level ?? 1))].sort((x, y) => x - y);
  if (levels.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-1 px-5 pb-3 text-[13px]">
      {levels.map((l) => {
        const cs = cases.filter((c) => (c.level ?? 1) === l), p = cs.filter((c) => c.passed).length;
        return <span key={l} className={p === cs.length ? "text-mint" : "text-coral"}>Level {l}: <span className="num">{p}/{cs.length}</span></span>;
      })}
    </div>
  );
}

/** Reruns the ticked failed cases, or all of them when none is ticked. The run's own score above it does not change. */
export function ResultsPanel({ run, running, rerun, rerunning, onRerun }: {
  run: Pick<CodeRun, "kind" | "verdict" | "duration_ms"> | null; running: "run" | "submit" | null;
  rerun: CodeRerun | null; rerunning: boolean; onRerun: (ids: string[]) => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  if (running) return <div className="flex items-center gap-2 p-5 text-[15px] text-muted-foreground"><Loader2 className="size-4 animate-spin" />{running === "submit" ? "Running every test, including the stress cases..." : "Running the examples and edge cases..."}</div>;
  if (!run?.verdict) return <p className="p-5 text-[15px] leading-relaxed text-muted-foreground">Run the examples with <kbd className="rounded-[2px] bg-muted px-1 text-xs">Cmd</kbd>+<kbd className="rounded-[2px] bg-muted px-1 text-xs">Enter</kbd>. Submit runs every test, including random and stress cases, with <kbd className="rounded-[2px] bg-muted px-1 text-xs">Cmd</kbd>+<kbd className="rounded-[2px] bg-muted px-1 text-xs">Shift</kbd>+<kbd className="rounded-[2px] bg-muted px-1 text-xs">Enter</kbd>.</p>;
  const v = run.verdict;
  if (v.status === "compile_error") return <div className="p-4"><CompileErrors v={v} /></div>;
  const failed = v.cases.filter((c) => !c.passed);
  const ordered = [...failed, ...v.cases.filter((c) => c.passed)];
  const ok = v.status === "passed";
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 pb-3 pt-4">
        <span className={cn("fig text-[2.2rem] font-semibold", ok ? "text-mint" : "text-coral")}>{v.passed}<span className="text-[1.2rem] text-muted-foreground">/{v.total}</span></span>
        <span className="font-serif text-[1.3rem]">{ok ? (run.kind === "submit" ? "Every test passes." : "Examples and edge cases pass.") : `${failed.length} failing.`}</span>
        <span className="num ml-auto text-[13px] text-muted-foreground">{run.kind === "submit" ? "Submit" : "Run"} · {(run.duration_ms / 1000).toFixed(1)}s</span>
      </div>
      {ok && run.kind === "run" && <p className="px-5 pb-3 text-[13px] text-muted-foreground">Submit to run the random and stress cases too.</p>}
      <LevelSummary cases={v.cases} />
      {failed.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pb-3">
          <Button size="sm" variant="outline" disabled={rerunning} onClick={() => onRerun(picked.length ? picked : failed.map((c) => c.id))}>
            {rerunning ? <Loader2 className="animate-spin" /> : <RotateCw />}
            {picked.length ? `Rerun selected (${picked.length})` : failed.length === 1 ? "Rerun the failed test" : `Rerun all failed (${failed.length})`}
          </Button>
          <span className="min-w-0 flex-1 text-[13px] text-muted-foreground" aria-live="polite">
            {rerun && rerun.verdict.status !== "compile_error"
              ? `${rerun.verdict.passed} of ${rerun.verdict.total} passed on the rerun (${(rerun.duration_ms / 1000).toFixed(1)}s). Submit to count it.`
              : "Runs only these tests on your current code. Does not count as a run."}
          </span>
        </div>
      )}
      {rerun?.verdict.status === "compile_error" && <div className="px-4 pb-3"><CompileErrors v={rerun.verdict} /></div>}
      <ul>{ordered.map((c, i) => (
        <CaseRow key={c.id} c={rerun?.cases[c.id] ?? c} again={!!rerun?.cases[c.id]} defaultOpen={!c.passed && i === 0}
          picked={c.passed ? undefined : picked.includes(c.id)} onPick={(on) => setPicked((cur) => (on ? [...cur, c.id] : cur.filter((x) => x !== c.id)))} />
      ))}</ul>
    </div>
  );
}
