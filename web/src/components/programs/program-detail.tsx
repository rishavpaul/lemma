"use client";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { dayLabel, localDay, setItemDay, setMembership, todayIso, type Program, type ProgramDetailItem } from "@/lib/programs";
import { cn } from "@/lib/utils";
import { AddItems } from "./new-program";
import { DIFF, ItemTitle, Mark, WEEKEND_WEIGHT, field, kindWord } from "./shared";

type Group = { key: string; title: string; date: string | null; items: ProgramDetailItem[] };

function groups(p: Program): Group[] {
  if (!p.days.length) return [{ key: "all", title: "", date: null, items: p.items }];
  const out: Group[] = p.days.map((d, i) => ({ key: d, title: `Day ${i + 1}`, date: d, items: p.items.filter((it) => it.day === d) }));
  const rest = p.items.filter((it) => !it.day || !p.days.includes(it.day));
  if (rest.length) out.push({ key: "unscheduled", title: "Unscheduled", date: null, items: rest });
  return out;
}

function ScheduleDialog({ p, onClose, run }: { p: Program; onClose: () => void; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [start, setStart] = useState(p.start_date ?? todayIso());
  const [end, setEnd] = useState(p.end_date ?? "");
  const [weekends, setWeekends] = useState(false);
  const valid = !!start && !!end && end >= start;
  const days = valid ? Math.round((localDay(end).getTime() - localDay(start).getTime()) / 86400000) + 1 : 0;
  const save = (spread: boolean) => {
    onClose();
    void run(async () => {
      await api(`/api/programs/${p.id}/schedule`, { method: "PUT", body: { start_date: start, end_date: end } });
      if (spread) await api(`/api/programs/${p.id}/schedule/spread`, { method: "POST", body: { weekend_weight: weekends ? WEEKEND_WEIGHT : 1 } });
    });
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Schedule</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <label className="grid gap-1 text-[14px] text-muted-foreground">Starts<input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={cn(field, "text-foreground")} /></label>
          <label className="grid gap-1 text-[14px] text-muted-foreground">Ends<input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} className={cn(field, "text-foreground")} /></label>
        </div>
        <label className="flex items-center gap-2.5 text-[14px]"><Switch checked={weekends} onCheckedChange={setWeekends} />Heavier on weekends (a Saturday or Sunday carries {WEEKEND_WEIGHT} times a weekday)</label>
        <p className="text-[14px] text-muted-foreground">
          {valid ? `${days} ${days === 1 ? "day" : "days"}. ` : "Pick an end date on or after the start. "}
          Spreading plans every item in program order, replacing days already planned. Save dates only keeps them.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!valid} onClick={() => save(true)}>Save and spread items</Button>
          <Button disabled={!valid} variant="outline" onClick={() => save(false)}>Save dates only</Button>
          {p.days.length > 0 && <Button variant="ghost" onClick={() => { onClose(); void run(() => api(`/api/programs/${p.id}/schedule`, { method: "DELETE" })); }}>Remove schedule</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ProgramDetail({ p, reload, onBack, onDeleted }: { p: Program; reload: () => void; onBack: () => void; onDeleted: () => void }) {
  const [scheduling, setScheduling] = useState(false), [adding, setAdding] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const today = todayIso();
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { toast.error((e as Error).message); } reload(); };
  const behind = p.items.filter((i) => i.day && i.day < today && i.status !== "done");
  const later = p.days.filter((d) => d >= today);
  const target = later[0];
  const gs = groups(p);
  const pct = p.total ? (p.done / p.total) * 100 : 0;
  const jump = (key: string) => document.getElementById(`day-${key}`)?.scrollIntoView({ block: "start", behavior: "smooth" });

  return (
    <section aria-label={p.name}>
      <button type="button" onClick={onBack} className="mb-3 text-[14px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring">All programs</button>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h2 className="font-serif text-[1.8rem] font-medium leading-tight tracking-tight">{p.name}</h2>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>Add items</Button>
          <Button size="sm" variant="ghost" onClick={() => setScheduling(true)}>Schedule</Button>
          <Button size="sm" variant="ghost" onClick={() => setName(p.name)}>Rename</Button>
          <Button size="sm" variant="ghost" onClick={() => { if (window.confirm(`Delete “${p.name}”? The problems and your progress stay.`)) void run(async () => { await api(`/api/programs/${p.id}`, { method: "DELETE" }); onDeleted(); }); }}>Delete</Button>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-4">
        <span className="h-1.5 flex-1 bg-muted"><span className={cn("block h-full", p.total && p.done === p.total ? "bg-mint" : "bg-code")} style={{ width: `${pct}%` }} /></span>
        <span className="num text-[14px]">{p.done} of {p.total}</span>
      </div>
      {p.start_date && p.end_date && <p className="mt-2 text-[14px] text-muted-foreground">{dayLabel(p.start_date)} to {dayLabel(p.end_date)}, {p.days.length} days.</p>}

      {p.days.length > 0 && (
        <nav aria-label="Days" className="mt-4 flex flex-wrap gap-1">
          {gs.filter((g) => g.date).map((g) => {
            const done = g.items.filter((i) => i.status === "done").length;
            const late = g.date! < today && done < g.items.length;
            return (
              <button key={g.key} type="button" onClick={() => jump(g.key)} title={`${g.title}, ${dayLabel(g.date!)}`}
                className={cn("rounded-[3px] px-2.5 py-1.5 text-left text-[13px] hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring", g.date === today ? "bg-code/15 text-code" : "bg-card", late && "text-coral")}>
                <span className="block">{dayLabel(g.date!)}</span>
                <span className="num text-muted-foreground">{done}/{g.items.length}</span>
              </button>
            );
          })}
        </nav>
      )}

      {behind.length > 0 && target && (
        <div className="mt-4 flex flex-wrap items-baseline gap-3 rounded-[3px] bg-card px-4 py-3">
          <span className="text-[15px] text-coral">{behind.length} unfinished from earlier days.</span>
          <Button size="sm" variant="outline" onClick={() => run(async () => { for (const it of behind) await setItemDay(p.id, it, target); })}>Move to {target === today ? "today" : dayLabel(target)}</Button>
          <Button size="sm" variant="ghost" onClick={() => run(() => api(`/api/programs/${p.id}/schedule/spread`, { method: "POST", body: { weekend_weight: 1 } }))} title="Replans every item across all days">Respread all</Button>
        </div>
      )}

      {p.items.length === 0 ? (
        <p className="mt-5 text-[15px] text-muted-foreground">Empty. Use Add items, or the bookmark on a problem on the <Link href="/code/" className="underline underline-offset-4">Code</Link> page or a question on the <Link href="/questions/" className="underline underline-offset-4">Questions</Link> page.</p>
      ) : gs.map((g) => {
        const done = g.items.filter((i) => i.status === "done").length;
        const isToday = g.date === today, late = !!g.date && g.date < today && done < g.items.length;
        return (
          <div key={g.key} id={`day-${g.key}`} className="scroll-mt-4">
            {g.title && (
              <div className={cn("flex items-baseline gap-3 px-2 pb-1 pt-5", isToday && "text-code")}>
                <h3 className="font-serif text-[1.15rem] font-medium">{g.title}</h3>
                {g.date && <span className="text-[14px] text-muted-foreground">{dayLabel(g.date)}{isToday && ", today"}</span>}
                {g.items.length > 0 && <span className={cn("num ml-auto text-[13px]", late ? "text-coral" : "text-muted-foreground")}>{done} / {g.items.length}</span>}
              </div>
            )}
            {g.items.length === 0 ? <p className="px-2 py-1 text-[14px] text-muted-foreground">Nothing planned.</p> : (
              <ul>
                {g.items.map((it) => (
                  <li key={`${it.kind}:${it.ref}`} className="flex items-baseline gap-3 rounded-[3px] px-2 py-2 hover:bg-muted">
                    <Mark s={it.status} kind={it.kind} progress={it.progress} />
                    <span className="num w-10 shrink-0 text-[13px] text-muted-foreground">{kindWord(it)}</span>
                    <ItemTitle it={it} />
                    {it.difficulty && <span className={cn("text-[13px] font-medium", DIFF[it.difficulty])}>{it.difficulty}</span>}
                    {p.days.length > 0 && (
                      <select aria-label={`Day for ${it.title}`} title="Move to another day" value={it.day && p.days.includes(it.day) ? it.day : ""}
                        onChange={(e) => run(() => setItemDay(p.id, it, e.target.value || null))}
                        className="rounded-[3px] bg-transparent text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                        {p.days.map((d, i) => <option key={d} value={d}>Day {i + 1}, {dayLabel(d)}</option>)}
                        <option value="">Unscheduled</option>
                      </select>
                    )}
                    <button type="button" aria-label={`Remove ${it.title}`} title="Remove from this program" onClick={() => run(() => setMembership(p.id, it, false))}
                      className="p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"><X className="size-4" /></button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}

      {adding && <AddItems p={p} onClose={() => setAdding(false)} reload={reload} />}
      {scheduling && <ScheduleDialog p={p} onClose={() => setScheduling(false)} run={run} />}
      {name !== null && (
        <Dialog open onOpenChange={(o) => { if (!o) setName(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader><DialogTitle>Rename program</DialogTitle></DialogHeader>
            <input value={name} autoFocus aria-label="Program name" onChange={(e) => setName(e.target.value)} className={field}
              onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) { void run(() => api(`/api/programs/${p.id}`, { method: "PATCH", body: { name } })); setName(null); } }} />
            <Button disabled={!name.trim()} onClick={() => { void run(() => api(`/api/programs/${p.id}`, { method: "PATCH", body: { name } })); setName(null); }}>Save</Button>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
