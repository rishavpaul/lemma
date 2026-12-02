"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, ChevronRight, Lightbulb, Loader2, MessageSquare, Pause, Play, RefreshCw, RotateCcw, Send, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Markdown } from "@/components/markdown";
import { Pill } from "@/components/score-chip";
import { Statement, Tomb } from "@/components/shell/page-header";
import { JavaEditor } from "@/components/code/java-editor";
import type { InlineReview } from "@/components/code/inline-review";
import { ResultsPanel } from "@/components/code/results-panel";
import { DebugPanel } from "@/components/code/debug-panel";
import { ReviewView } from "@/components/code/review-view";
import { RunWith } from "@/components/llm/run-with";
import { api, withModel } from "@/lib/api";
import { useModelSetting } from "@/lib/use-model-setting";
import { useApi } from "@/lib/use-api";
import { fmtDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CodeAttempt, CodeProblemDetail, CodeRerun, CodeRun, CodeSolution, Rating } from "@/lib/types";

const DIFF_TONE: Record<string, "mint" | "signal" | "coral" | "muted"> = { Easy: "mint", Medium: "signal", Hard: "coral", Build: "muted" };
const RATING_TEXT: Record<Rating, string> = { clean: "Clean solve", hints: "Solved with hints", solution: "Needed the solution" };
/** The editor fills the window: everything above it (app bar, title, toolbar, about 12rem) and the Results tab bar below it
 * (about 5rem) stay on screen, so the tabs are always in view. Never shorter than 320px. */
const EDITOR_HEIGHT = "max(320px, calc(100dvh - 17rem))";
type LeftTab = "problem" | "tests" | "about";
type RightTab = "results" | "debug" | "review" | "hints" | "solution";

function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: React.ReactNode }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div role="tablist" className="flex flex-wrap gap-x-6">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={cn("relative py-2 text-[15px] font-medium transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:origin-left after:bg-code after:transition-transform", value === t.id ? "text-foreground after:scale-x-100" : "text-muted-foreground after:scale-x-0 hover:text-foreground")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Where the back link goes, by the page that opened the problem. Only these, so a link cannot send you anywhere else. */
const BACK: Record<string, { href: string; label: string }> = { programs: { href: "/programs", label: "Programs" }, today: { href: "/", label: "Today" } };

export function ProblemWorkspace({ slug, attemptParam, from }: { slug: string; attemptParam: number | null; from: string | null }) {
  const detail = useApi<CodeProblemDetail>(`/api/code/problems/${slug}`, (d) => (d.problem.spec === "generating" ? 3000 : false));
  const [chosenId, setAttemptId] = useState<number | null>(attemptParam);
  const attemptId = chosenId ?? detail.data?.attempts.find((x) => x.status === "in_progress")?.id ?? null;  // reopen the unfinished attempt
  const pending = (a: CodeAttempt) => a.reviews.some((r) => r.job && ["queued", "running"].includes(r.job.status)) || a.coach_hints.some((h) => h.job && ["queued", "running"].includes(h.job.status));
  const attempt = useApi<CodeAttempt>(attemptId ? `/api/code/attempts/${attemptId}` : null, (a) => (pending(a) ? 2500 : false));

  // Nothing is generated on open. The reader picks a model first.
  const d = detail.data;

  async function start(restart: boolean) {
    try { const r = await api<{ id: number }>(`/api/code/problems/${slug}/attempts`, { method: "POST", body: { restart } }); setAttemptId(r.id); detail.reload(); }
    catch (e) { toast.error((e as Error).message); }
  }

  if (!d) return <div className="p-6"><Skeleton className="h-96 w-full" /></div>;
  const p = d.problem;
  const back = (from && BACK[from]) || { href: "/code", label: "Roadmap" };
  return (
    <div className="mx-auto w-full max-w-[1560px] px-5 pb-10 pt-5 md:px-8">
      <div className="mb-5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <Link href={back.href} className="inline-flex items-center gap-1 text-[14px] text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4 self-center" />{back.label}</Link>
        <h1 className="font-serif text-[1.85rem] font-medium tracking-tight">{p.num ? <span className="num mr-2.5 font-sans text-[1rem] text-muted-foreground">{p.num}</span> : null}{p.title}</h1>
        <span className={cn("text-[14px] font-medium", { mint: "text-mint", signal: "text-signal", coral: "text-coral", muted: "text-muted-foreground" }[DIFF_TONE[p.difficulty] ?? "muted"])}>{p.difficulty}</span>
        {p.premium && <Pill>premium</Pill>}
        {p.status === "done" && p.rating && <span className={cn("text-[14px]", p.rating === "clean" ? "text-mint" : "text-signal")}><Tomb className="mr-1.5" />{RATING_TEXT[p.rating]}</span>}
      </div>
      {!d.brief && !d.spec ? (p.spec === "generating" ? <Preparing detail={d} /> : p.spec === "failed" ? (
          <div className="rounded-[3px] bg-coral/10 p-8">
            <p className="flex items-center gap-2 font-medium text-coral"><TriangleAlert className="size-4" />This problem could not be written.</p>
            <p className="mt-2 max-w-[70ch] text-sm text-muted-foreground">{p.spec_error ?? "Unknown error."}</p>
            <BuildSpec className="mt-4" slug={slug} reload={() => { void detail.reload(); }} disclose="Try another model. This writes the statement and the tests again." />
          </div>
        ) : <NotBuilt slug={slug} reload={() => { void detail.reload(); }} />) : !attemptId || !attempt.data ? (
          attemptId ? <Skeleton className="h-96 w-full" /> : <StartScreen d={d} onStart={start} onOpen={setAttemptId} />
        ) : <Workspace key={attempt.data.id} d={d} a={attempt.data} reload={() => { void attempt.reload(); void detail.reload(); }} onRestart={() => start(true)} />}
    </div>
  );
}

function BuildSpec({ slug, reload, disclose, className }: { slug: string; reload: () => void; disclose: string; className?: string }) {
  const def = useModelSetting("model_code_gen");
  return (
    <RunWith className={className} task="code_spec" disclose={disclose} defaultModel={def}
      onRun={async (model) => { await api(`/api/code/problems/${slug}/generate`, { method: "POST", body: withModel(model) }); reload(); }} />
  );
}

function NotBuilt({ slug, reload }: { slug: string; reload: () => void }) {
  return (
    <div className="rounded-[3px] bg-card p-10">
      <p className="display text-[2rem]">Not built yet. Build with:</p>
      <BuildSpec className="mt-4" slug={slug} reload={reload} disclose="Writes the statement and starter, then the tests. The tests are kept only where a reference solution and a brute-force solution agree." />
    </div>
  );
}

function Preparing({ detail }: { detail: CodeProblemDetail }) {
  return (
    <div className="rounded-[3px] bg-card p-10">
      <Loader2 className="size-6 animate-spin text-code" />
      <p className="display mt-4 text-[2rem]">Writing {detail.problem.title}</p>
      <p className="mt-2 max-w-[56ch] text-[15px] text-muted-foreground">The statement and your starter file appear in about 20 seconds. The tests are built in the background after that, so you can start reading and coding straight away.</p>
    </div>
  );
}

function StartScreen({ d, onStart, onOpen }: { d: CodeProblemDetail; onStart: (restart: boolean) => void; onOpen: (id: number) => void }) {
  return (
    <div className="max-w-2xl pt-6">
      <Statement label={d.problem.num ? `Problem ${d.problem.num}` : "Build"} tone="code" className="text-[1.4rem]">{d.problem.note}</Statement>
      <Button variant="code" className="mt-8 h-12 px-6 text-base" size="lg" onClick={() => onStart(true)}>{d.attempts.length ? "Start a new attempt" : "Start"}<Play /></Button>
      {d.attempts.length > 0 && (
        <div className="mt-8">
          <h2 className="mb-3 font-serif text-[1.45rem] font-medium">Earlier attempts</h2>
          <ul className="overflow-hidden rounded-[3px] bg-card">
            {d.attempts.map((a) => (
              <li key={a.id} className="border-b last:border-0">
                <button className="flex w-full items-center gap-3 px-4 py-3 text-left text-[15px] transition-colors hover:bg-muted" onClick={() => onOpen(a.id)}>
                  <span className="flex-1">{fmtDate(a.started_at)}</span>
                  {a.status === "solved" ? <Pill tone={a.rating === "clean" ? "mint" : "signal"}>{RATING_TEXT[a.rating]}</Pill> : <Pill>{a.status === "in_progress" ? "unfinished" : a.status}</Pill>}
                  <ChevronRight className="size-4 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Which levels' tests are unlocked: filled squares for passed levels, the current one outlined, locked ones faint. */
function LevelMeter({ level, total, solved }: { level: number; total: number; solved: boolean }) {
  const passed = solved ? total : level - 1;
  return (
    <span className="inline-flex items-center gap-2 text-[13px] text-muted-foreground" title={`Run and Submit test levels 1 to ${level}`}>
      <span className="inline-flex gap-1" aria-hidden>
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={cn("size-2.5", i < passed ? "bg-signal" : i < level ? "border-[1.5px] border-signal" : "bg-muted")} />
        ))}
      </span>
      {solved ? `All ${total} levels passed` : `Level ${level} of ${total}`}
    </span>
  );
}

function Workspace({ d, a, reload, onRestart }: { d: CodeProblemDetail; a: CodeAttempt; reload: () => void; onRestart: () => void }) {
  const spec = d.spec;                    // the validated tests; null while they are still being built
  const pub = (d.spec ?? d.brief)!;       // the statement and starter exist before the tests do
  const testsReady = !!spec;
  const building = !testsReady && d.problem.spec === "generating";
  const nLevels = Math.max(1, pub.levels.length);
  const [code, setCode] = useState(a.code);
  const [explanation, setExplanation] = useState(a.explanation);
  const [left, setLeft] = useState<LeftTab>("problem");
  const [right, setRight] = useState<RightTab>("results");
  const [running, setRunning] = useState<"run" | "submit" | null>(null);
  const [run, setRun] = useState<CodeRun | null>(a.last_run);
  const [rerun, setRerun] = useState<CodeRerun | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const judging = useRef(false);  // one run or rerun at a time, the keyboard shortcuts included
  const solved = a.status === "solved";
  // Debugger: breakpoints are remembered per attempt; execLine is the line being replayed in the Debug tab.
  const bpKey = `lemma.code.breakpoints.${a.id}`;
  const [breakpoints, setBreakpoints] = useState<number[]>(() => {
    try { return JSON.parse(localStorage.getItem(bpKey) ?? "[]"); } catch { return []; }
  });
  const [execLine, setExecLine] = useState<number | null>(null);
  // The latest staff review, shown in the editor under the code each comment is about.
  const [showReview, setShowReview] = useState(true);
  const [reveal, setReveal] = useState<{ key: string; n: number } | null>(null);
  const toggleBreakpoint = useCallback((line: number) => {
    setBreakpoints((cur) => {
      const next = cur.includes(line) ? cur.filter((x) => x !== line) : [...cur, line].sort((x, y) => x - y);
      try { localStorage.setItem(bpKey, JSON.stringify(next)); } catch { /* private window */ }
      return next;
    });
  }, [bpKey]);

  const wasReady = useRef(testsReady);
  useEffect(() => {
    if (testsReady && !wasReady.current) toast.success("The tests are ready. Run and Submit are unlocked.");
    wasReady.current = testsReady;
  }, [testsReady]);

  // Pause: the app stops writing this attempt, so it can be edited in the database. Refresh loads that and resumes.
  const [paused, setPaused] = useState(a.paused);
  const [switching, setSwitching] = useState(false);
  const pausedRef = useRef(paused);

  // Autosave
  const dirty = useRef(false);
  const latest = useRef({ code, explanation });
  useEffect(() => { latest.current = { code, explanation }; }, [code, explanation]);
  useEffect(() => {
    if (!dirty.current || paused) return;
    const t = setTimeout(() => { api(`/api/code/attempts/${a.id}/code`, { method: "PUT", body: { code, explanation } }).catch(() => {}); dirty.current = false; }, 1200);
    return () => clearTimeout(t);
  }, [code, explanation, paused, a.id]);
  useEffect(() => {
    const id = setInterval(() => { if (pausedRef.current) return; api(`/api/code/attempts/${a.id}/code`, { method: "PUT", body: { code: latest.current.code, explanation: latest.current.explanation } }).catch(() => {}); }, 30000);
    return () => clearInterval(id);
  }, [a.id]);

  async function pauseSaving() {
    setSwitching(true);
    pausedRef.current = true;
    try {
      await api(`/api/code/attempts/${a.id}/pause`, { method: "POST", body: { paused: true, ...latest.current } });
      dirty.current = false;
      setPaused(true);
    } catch (e) { pausedRef.current = false; toast.error("Could not pause", { description: (e as Error).message }); }
    setSwitching(false);
  }
  async function refreshAndResume() {
    setSwitching(true);
    try {
      const fresh = await api<CodeAttempt>(`/api/code/attempts/${a.id}`);
      latest.current = { code: fresh.code, explanation: fresh.explanation };
      dirty.current = false;
      setCode(fresh.code);
      setExplanation(fresh.explanation);
      await api(`/api/code/attempts/${a.id}/pause`, { method: "POST", body: { paused: false } });
      pausedRef.current = false;
      setPaused(false);
      reload();
      toast.success("Loaded the saved version. Saving is on again.");
    } catch (e) { toast.error("Could not refresh", { description: (e as Error).message }); }
    setSwitching(false);
  }

  const readyRef = useRef(testsReady);
  useEffect(() => { readyRef.current = testsReady; }, [testsReady]);
  const doRun = useCallback(async (kind: "run" | "submit") => {
    if (!readyRef.current) { toast.info("The tests are still being built", { description: "Keep coding. Run unlocks as soon as they are ready." }); return; }
    if (judging.current || pausedRef.current) return;
    judging.current = true;
    setRunning(kind); setRight("results");
    try {
      const r = await api<{ run_id: number; kind: string; verdict: CodeRun["verdict"]; duration_ms: number; solved: boolean; unlocked: number | null; level: number }>(
        `/api/code/attempts/${a.id}/run`, { method: "POST", body: { code: latest.current.code, kind } });
      setRun({ id: r.run_id, kind: r.kind, status: r.verdict?.status ?? "", passed: r.verdict?.passed ?? 0, total: r.verdict?.total ?? 0, level: r.level, created_at: Date.now() / 1000, duration_ms: r.duration_ms, verdict: r.verdict });
      setRerun(null);
      dirty.current = false;
      if (r.solved) { toast.success("Solved. Ask for the staff review while it is fresh."); setRight("results"); reload(); }
      else if (r.unlocked) { toast.success(`Level ${r.level} passed. Level ${r.unlocked} tests are unlocked.`, { description: "Its requirements are under the problem statement; extend the same class and submit again." }); reload(); }
    } catch (e) { toast.error("Could not run", { description: (e as Error).message }); }
    judging.current = false;
    setRunning(null);
  }, [a.id, reload]);
  const doRerun = useCallback(async (ids: string[]) => {
    if (judging.current) return;
    judging.current = true;
    setRerunning(true);
    try {
      const r = await api<Omit<CodeRerun, "cases">>(`/api/code/attempts/${a.id}/rerun`, { method: "POST", body: { code: latest.current.code, case_ids: ids } });
      setRerun((cur) => ({ ...r, cases: { ...cur?.cases, ...Object.fromEntries(r.verdict.cases.map((c) => [c.id, c])) } }));
    } catch (e) { toast.error("Could not rerun", { description: (e as Error).message }); }
    judging.current = false;
    setRerunning(false);
  }, [a.id]);
  const runRef = useRef(doRun);
  useEffect(() => { runRef.current = doRun; }, [doRun]);
  const onCodeChange = useCallback((v: string) => { setCode(v); dirty.current = true; }, []);
  const onRun = useCallback(() => void runRef.current("run"), []);
  const onSubmit = useCallback(() => void runRef.current("submit"), []);

  const lastReview = a.reviews.find((r) => r.status === "done");
  const reviewComments = lastReview?.result?.comments ?? [];
  const inlineReview = useMemo<InlineReview>(() => {
    if (!showReview || !lastReview?.result?.comments.length) return null;
    const lines = lastReview.code.split("\n");
    return {
      id: lastReview.id,
      comments: lastReview.result.comments.map((c, i) => ({
        ...c, key: `${lastReview.id}:${i}`, anchorText: c.line_start != null && c.line_end != null ? lines.slice(c.line_start - 1, c.line_end).join("\n") : "",
      })),
    };
  }, [lastReview, showReview]);
  const reviewing = a.reviews.some((r) => r.job && ["queued", "running"].includes(r.job.status));

  return (
    <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <section className="min-w-0 lg:max-h-[calc(100vh-7.5rem)] lg:overflow-y-auto lg:pr-1">
        <Tabs<LeftTab> value={left} onChange={setLeft} tabs={[{ id: "problem", label: "Problem" }, { id: "tests", label: spec ? `Tests (${spec.cases.length}${spec.hidden_cases ? ` + ${spec.hidden_cases} hidden` : ""})` : "Tests" }, { id: "about", label: "About" }]} />
        <div className="py-5">
          {left === "problem" && (
            <>
              <Markdown>{pub.statement_md}</Markdown>
              {pub.constraints.length > 0 && <><h3 className="mt-6 font-serif text-[1.15rem] font-semibold">Constraints</h3><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{pub.constraints.map((c, i) => <li key={i}><code className="font-mono text-xs">{c}</code></li>)}</ul></>}
              {nLevels > 1 && <p className="mt-6 text-sm text-muted-foreground">{nLevels} levels, each a follow-up an interviewer asks, all in one class. Run and Submit test every unlocked level; passing Submit unlocks the next level&apos;s tests. You can write ahead at any time.</p>}
              {pub.levels.map((lv) => {
                const later = lv.n > a.level;
                return (
                  <div key={lv.n} className={cn("mt-4 rounded-[3px] bg-card p-4", later && "opacity-60")}>
                    <div className="mb-1 flex flex-wrap items-center gap-2 text-sm font-semibold">
                      <Pill tone={later ? "muted" : "signal"}>Level {lv.n}</Pill>{lv.title}{d.levels_text?.[lv.n - 1]?.staff && <Pill tone="coral">staff</Pill>}
                      {later && <span className="font-normal text-muted-foreground">tests unlock when level {lv.n - 1} passes</span>}
                    </div>
                    <Markdown>{lv.statement_md}</Markdown>
                  </div>
                );
              })}
            </>
          )}
          {left === "tests" && !spec && <TestsPending building={building} d={d} reload={reload} />}
          {left === "tests" && spec && (
            <ul className="space-y-3">
              {spec.cases.filter((c) => c.level <= a.level).map((c) => (
                <li key={c.id} className="rounded-[3px] bg-card p-3">
                  <div className="mb-1.5 flex items-center gap-2 text-sm font-medium">{c.name}<Pill>{c.kind === "example" ? "example" : "edge case"}</Pill>{c.level > 1 && <Pill tone="signal">L{c.level}</Pill>}</div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div><div className="text-[12px] font-medium text-muted-foreground">Input</div><pre className="font-mono max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-[2px] bg-muted px-2 py-1 text-xs">{c.input}</pre></div>
                    <div><div className="text-[12px] font-medium text-muted-foreground">Expected</div><pre className="font-mono max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-[2px] bg-muted px-2 py-1 text-xs">{c.expected}</pre></div>
                  </div>
                </li>
              ))}
              <li className="text-sm text-muted-foreground">Submit also runs {spec.hidden_cases} hidden random and stress case{spec.hidden_cases === 1 ? "" : "s"}. Their expected answers came from a reference solution that agreed with an independent brute-force solution on every case kept.</li>
            </ul>
          )}
          {left === "about" && (
            <div className="space-y-4 text-sm">
              <p className="text-muted-foreground">{d.problem.note}</p>
              <div className="flex flex-wrap gap-1.5">{d.problem.tags.map((t) => <Pill key={t}>{t}</Pill>)}</div>
              {spec && <div className="rounded-[3px] bg-card p-3">
                <p className="font-medium">How these tests were built</p>
                <p className="mt-1 text-muted-foreground">Model {spec.model}. {spec.report.kept ?? spec.cases.length} cases kept{spec.report.dropped ? `, ${spec.report.dropped} dropped because the reference and the brute force disagreed` : ""}{spec.report.unverified ? `, ${spec.report.unverified} larger cases checked against the reference only` : ""}. {spec.report.rounds && spec.report.rounds.length > 1 ? `It took ${spec.report.rounds.length} rounds of fixing before the two solutions agreed.` : "The two solutions agreed on the first try."}</p>
                {spec.status === "partial" && <p className="mt-2 text-coral">Some cases could not be validated and were left out, so coverage is thinner than usual. {spec.report.issues?.[0]}</p>}
                <BuildSpec className="mt-3" slug={d.problem.slug} reload={() => { toast.success("Rebuilding the tests. Your current attempt keeps the old ones."); reload(); }} disclose="Rebuilds the tests. This attempt keeps the tests it already has." />
              </div>}
            </div>
          )}
        </div>
      </section>

      <section className="min-w-0">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {nLevels > 1 && <LevelMeter level={a.level} total={nLevels} solved={solved} />}
          <div className="ml-auto flex flex-wrap gap-2">
            {reviewComments.length > 0 && (
              <Button size="sm" variant="ghost" aria-pressed={showReview} title="Show the staff review's comments under your code" onClick={() => setShowReview((v) => !v)}>
                <MessageSquare />{showReview ? "Hide review" : `Show review (${reviewComments.length})`}
              </Button>
            )}
            {paused ? (
              <Button size="sm" variant="code" disabled={switching} title="Load the code and question from the database, then start saving again" onClick={() => void refreshAndResume()}><RefreshCw />Refresh and resume</Button>
            ) : (
              <Button size="sm" variant="ghost" disabled={switching || !!running || rerunning} title="Stop saving, so this attempt can be edited in the database" onClick={() => void pauseSaving()}><Pause />Pause saving</Button>
            )}
            <Button size="sm" variant="ghost" disabled={paused} title="Replace your code with the starter file" onClick={() => { if (code === pub.starter_code || window.confirm("Replace your code with the starter file?")) { setCode(pub.starter_code); dirty.current = true; } }}><RotateCcw />Reset</Button>
          </div>
        </div>
        {paused && <p className="mb-2 rounded-[3px] bg-code/10 px-3 py-2 text-sm">Saving is paused and the editor is read-only. Press Refresh and resume to load the saved version.</p>}
        {!testsReady && (
          <div className={cn("mb-2 rounded-[3px] px-3 py-3 text-sm", d.problem.spec === "failed" ? "bg-coral/10 text-coral" : "bg-code/10")}>
            {d.problem.spec === "generating" ? (
              <p className="flex items-center gap-2"><Loader2 className="size-4 shrink-0 animate-spin text-code" /><span>Building the tests (about a minute). Keep reading and coding. Run and Submit unlock when they are ready.</span></p>
            ) : d.problem.spec === "failed" ? (
              <>
                <p className="flex items-center gap-2"><TriangleAlert className="size-4 shrink-0" />The tests could not be built: {d.problem.spec_error ?? "unknown error"}</p>
                <BuildSpec className="mt-3" slug={d.problem.slug} reload={reload} disclose="Try another model." />
              </>
            ) : (
              <>
                <p className="font-medium text-foreground">Not built yet. Build with:</p>
                <BuildSpec className="mt-2" slug={d.problem.slug} reload={reload} disclose="Writes the tests for this statement. Run and Submit stay locked until they are ready." />
              </>
            )}
          </div>
        )}
        <JavaEditor readOnly={paused} value={code} onChange={onCodeChange} onRun={onRun} onSubmit={onSubmit} attemptId={a.id} height={EDITOR_HEIGHT}
          breakpoints={breakpoints} onToggleBreakpoint={toggleBreakpoint} execLine={right === "debug" ? execLine : null}
          review={inlineReview} reveal={reveal}
          onReviewApplied={(title, undo) => toast.success(undo ? `Undid “${title}”` : `Applied “${title}”`, testsReady && !undo ? { action: { label: "Run", onClick: onRun } } : undefined)} />

        <div className="mt-2 flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={paused || !!running || rerunning || !testsReady} title={testsReady ? undefined : "Unlocks when the tests are built"} onClick={onRun}>{running === "run" ? <Loader2 className="animate-spin" /> : <Play />}Run</Button>
          <Button size="sm" variant="code" disabled={paused || !!running || rerunning || !testsReady} title={testsReady ? undefined : "Unlocks when the tests are built"} onClick={onSubmit}>{running === "submit" ? <Loader2 className="animate-spin" /> : <Send />}Submit</Button>
        </div>

        {solved && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-[3px] bg-mint/12 p-3">
            <Tomb className="text-[1.4rem] text-mint" />
            <div className="min-w-0 flex-1 text-sm">
              <b>{RATING_TEXT[a.rating]}</b>. {a.rating !== "clean" && "This problem is in your review list."}
            </div>
            {solved && <Button size="sm" variant="outline" onClick={onRestart}><RotateCcw />Redo from scratch</Button>}
          </div>
        )}

        <div className="mt-4 overflow-hidden rounded-[3px] bg-card px-1 pt-1">
          <div className="px-4"><Tabs<RightTab> value={right} onChange={setRight} tabs={[
            { id: "results", label: "Results" },
            { id: "debug", label: "Debug" },
            { id: "review", label: <span className="inline-flex items-center gap-1.5">Staff review{reviewing && <Loader2 className="size-3 animate-spin" />}</span> },
            { id: "hints", label: <span className="inline-flex items-center gap-1.5">Hints{a.hints_used > 0 && <span className="num text-xs text-signal">{a.hints_used}</span>}</span> },
            { id: "solution", label: "Solution" },
          ]} /></div>
          {right === "results" && <ResultsPanel key={run?.id ?? 0} run={run} design={pub.kind === "design"} running={running} rerun={rerun} rerunning={rerunning} onRerun={doRerun} />}
          {right === "debug" && (spec
            ? <DebugPanel attemptId={a.id} code={code} cases={spec.cases.filter((c) => c.level <= a.level)} breakpoints={breakpoints} onExecLine={setExecLine} />
            : <WaitingForTests what="The debugger" />)}
          {right === "review" && <ReviewTab a={a} explanation={explanation} setExplanation={(v) => { setExplanation(v); dirty.current = true; }} code={code} hasRun={!!run} lastReview={lastReview} reload={reload}
            onReveal={(i) => { if (lastReview) { setShowReview(true); setReveal({ key: `${lastReview.id}:${i}`, n: Date.now() }); } }} />}
          {right === "hints" && (spec ? <HintsTab a={a} spec={spec} code={code} reload={reload} /> : <WaitingForTests what="Hints and the coach" />)}
          {right === "solution" && (spec ? <SolutionTab a={a} reload={reload} /> : <WaitingForTests what="The solution and write-up" />)}
        </div>
      </section>
    </div>
  );
}

function WaitingForTests({ what }: { what: string }) {
  return <p className="p-4 text-sm text-muted-foreground">{what} come with the answer key, which is built together with the tests. They unlock as soon as the tests are ready.</p>;
}

function TestsPending({ building, d, reload }: { building: boolean; d: CodeProblemDetail; reload: () => void }) {
  return (
    <div className="rounded-[3px] bg-card p-4 text-sm">
      {building ? (
        <><p className="flex items-center gap-2 font-medium"><Loader2 className="size-4 animate-spin text-signal" />Building the tests</p>
          <p className="mt-1 text-muted-foreground">A reference solution and an independent brute-force solution are written, and only the cases they agree on are kept. Your code is saved, and Run unlocks when this finishes.</p></>
      ) : d.problem.spec === "failed" ? (
        <>
          <p className="font-medium text-coral">The tests could not be built: {d.problem.spec_error ?? "unknown error"}</p>
          <BuildSpec className="mt-3" slug={d.problem.slug} reload={reload} disclose="Try another model." />
        </>
      ) : (
        <>
          <p className="font-medium">Not built yet. Build with:</p>
          <BuildSpec className="mt-2" slug={d.problem.slug} reload={reload} disclose="Writes the tests for this statement." />
        </>
      )}
    </div>
  );
}

function ReviewTab({ a, explanation, setExplanation, code, hasRun, lastReview, reload, onReveal }: {
  a: CodeAttempt; explanation: string; setExplanation: (v: string) => void; code: string; hasRun: boolean; lastReview: CodeAttempt["reviews"][number] | undefined; reload: () => void;
  onReveal: (i: number) => void;
}) {
  const reviewModel = useModelSetting("model_code_review");
  const [picked, setPicked] = useState<string | null>(null);
  const running = a.reviews.find((r) => r.job && ["queued", "running"].includes(r.job.status));
  const failed = !running && a.reviews[0]?.job && ["failed", "pending_retry"].includes(a.reviews[0].job.status) ? a.reviews[0] : null;
  const [showForm, setShowForm] = useState(false);
  const chooser = (
    <RunWith task="code_review" disclose="Sends your code, your notes and the latest test results."
      defaultModel={reviewModel} running={!!running} doneBy={running ? (picked ?? running.model) : undefined}
      onRun={async (model) => {
        setPicked(model);
        await api(`/api/code/attempts/${a.id}/review`, { method: "POST", body: withModel(model, { code, explanation }) });
        setShowForm(false);
        reload();
      }} />
  );
  const form = (
    <div className="p-5 text-[15px]">
      <p className="text-sm text-muted-foreground">A staff-level interviewer reads your code the way a hiring committee would: correctness and the expected approach first, then structure, tradeoffs, production awareness and how you would test it. It is graded on the same 1-4 scale as your design sessions, where 3.0 is staff.</p>
      <label htmlFor="explain" className="mt-4 block text-sm font-medium">Explain your approach, as you would out loud <span className="font-normal text-muted-foreground">(optional)</span></label>
      <p className="text-xs text-muted-foreground">Approach, complexity, tradeoffs, what you would test, what you left out. Without it, communication is not graded.</p>
      <textarea id="explain" value={explanation} onChange={(e) => setExplanation(e.target.value)} rows={6} placeholder="I would key each word by its sorted letters, so anagrams share a key. That is O(n k log k) time..." className="mt-2 w-full rounded-[3px] bg-background p-3 font-serif text-[1.02rem] leading-relaxed outline-none focus-visible:outline-2 focus-visible:outline-ring" />
      <div className="mt-4">
        {chooser}
        {!hasRun && <p className="mt-2 text-xs text-muted-foreground">Run the tests once first so the review starts from real results.</p>}
        {a.hints_used > 0 && <p className="mt-2 text-xs text-muted-foreground">Using hints or the solution lowers the cap on your score.</p>}
      </div>
    </div>
  );
  if (running) return <div className="p-5">{chooser}</div>;
  if (showForm || !lastReview) return <>{failed && <p className="mx-4 mt-4 rounded-[3px] bg-coral/10 p-3 text-sm text-coral">The last review failed: {failed.job?.error ?? "unknown error"}</p>}{form}</>;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 px-5 pt-4 text-[13px] text-muted-foreground">
        <span>Reviewed {fmtDate(lastReview.created_at)} by {lastReview.model}</span>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => setShowForm(true)}>Review again</Button>
      </div>
      {lastReview.result ? <ReviewView r={lastReview.result} onReveal={onReveal} /> : null}
    </div>
  );
}

function HintsTab({ a, spec, code, reload }: { a: CodeAttempt; spec: { hint_count: number }; code: string; reload: () => void }) {
  const hintModel = useModelSetting("model_code_hint");
  const [confirm, setConfirm] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const left = spec.hint_count - Math.min(a.hints_used, spec.hint_count);
  const prepared = a.canned_hints;
  const coach = useMemo(() => a.coach_hints, [a.coach_hints]);
  const coachRunning = coach.some((h) => h.job && ["queued", "running"].includes(h.job.status));
  async function nextHint() {
    setBusy(true);
    try { await api(`/api/code/attempts/${a.id}/hint`, { method: "POST" }); setConfirm(false); reload(); }
    catch (e) { toast.error((e as Error).message); }
    setBusy(false);
  }
  return (
    <div className="p-5 text-[15px]">
      <p className="text-sm text-muted-foreground">Hints are how you would get unstuck with a real interviewer, and they count: a solve with hints is marked for review and caps your review score at 3.0.</p>
      {prepared.length > 0 && (
        <ol className="mt-4 space-y-2">{prepared.map((h, i) => <li key={i}><Statement label={`Hint ${i + 1}`} className="text-[1.05rem]">{h}</Statement></li>)}</ol>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {left > 0 && !confirm && <Button variant="outline" size="sm" onClick={() => setConfirm(true)}><Lightbulb />Show hint {Math.min(a.hints_used, spec.hint_count) + 1} of {spec.hint_count}</Button>}
        {left > 0 && confirm && <><span className="text-sm">This marks the attempt as using hints.</span><Button size="sm" disabled={busy} onClick={nextHint}>Show it</Button><Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button></>}
        {left === 0 && <span className="text-sm text-muted-foreground">You have seen all {spec.hint_count} prepared hints.</span>}
      </div>
      <div className="mt-10">
        <h3 className="font-serif text-[1.3rem] font-medium">Ask the coach about your code</h3>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Why does my third example fail? (or leave empty)" aria-label="Question for the coach" className="mt-2 h-9 w-full rounded-[3px] bg-background px-3 text-[14px] outline-none focus-visible:outline-2 focus-visible:outline-ring" />
        <RunWith className="mt-3" task="code_hint" disclose="Sends your code and the latest test results. One nudge, never the solution. Counts as a hint."
          defaultModel={hintModel} running={coachRunning} doneBy={coachRunning ? picked : undefined}
          onRun={async (model) => {
            setPicked(model);
            await api(`/api/code/attempts/${a.id}/coach`, { method: "POST", body: withModel(model, { question: q, code }) });
            setQ("");
            reload();
          }} />
        <ul className="mt-3 space-y-2">
          {[...coach].reverse().map((h) => (
            <li key={h.id} className="rounded-[3px] bg-background p-4 text-[15px]">
              {h.question && <p className="mb-1 text-xs text-muted-foreground">You: {h.question}</p>}
              {h.text ? <p>{h.text}</p> : h.job && ["failed", "pending_retry"].includes(h.job.status) ? <p className="text-coral">Could not get a hint: {h.job.error}</p> : <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Thinking...</p>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function SolutionTab({ a, reload }: { a: CodeAttempt; reload: () => void }) {
  const [sol, setSol] = useState<CodeSolution | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const solved = a.status === "solved";
  async function show() {
    setBusy(true);
    try { setSol(await api<CodeSolution>(`/api/code/attempts/${a.id}/solution`, { method: "POST" })); reload(); }
    catch (e) { toast.error((e as Error).message); }
    setBusy(false);
  }
  if (!sol) {
    return (
      <div className="p-5 text-[15px]">
        <p className="text-sm text-muted-foreground">{solved ? "You solved this one. Compare your approach with the reference and read what interviewers look for." : "Reading the reference solution ends a clean attempt: it is marked as needing the solution, and your review score is capped at 2.0. Try a hint first."}</p>
        <div className="mt-3 flex items-center gap-2">
          {!solved && !confirm && !a.solution_viewed ? <Button variant="outline" size="sm" onClick={() => setConfirm(true)}>Show the solution</Button> :
            <Button size="sm" variant={solved ? "default" : "destructive"} disabled={busy} onClick={show}>{busy && <Loader2 className="animate-spin" />}{solved || a.solution_viewed ? "Show solution and write-up" : "Yes, show it"}</Button>}
          {confirm && !solved && <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>}
        </div>
      </div>
    );
  }
  return (
    <div className="p-5 text-[15px]">
      <p className="mb-3 text-[14px]"><span className="text-muted-foreground">Time </span><span className="font-mono text-[13px]">{sol.time_complexity}</span><span className="ml-4 text-muted-foreground">Space </span><span className="font-mono text-[13px]">{sol.space_complexity}</span></p>
      <Markdown>{sol.approach_md}</Markdown>
      <h3 className="mt-4 text-sm font-semibold">Reference solution</h3>
      <div className="mt-1"><JavaEditor value={sol.reference_solution} readOnly height="320px" /></div>
      {sol.pitfalls.length > 0 && <><h3 className="mt-4 text-sm font-semibold">Pitfalls interviewers watch for</h3><ul className="mt-1 list-disc space-y-1 pl-5 text-sm">{sol.pitfalls.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
      {sol.follow_ups.length > 0 && <><h3 className="mt-4 text-sm font-semibold">Follow-ups to be ready for</h3><ul className="mt-1 list-disc space-y-1 pl-5 text-sm">{sol.follow_ups.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
    </div>
  );
}
