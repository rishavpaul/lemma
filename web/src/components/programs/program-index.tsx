"use client";
import { useMemo, useState } from "react";
import { Tomb } from "@/components/shell/page-header";
import { dayLabel, localDay, todayIso, type Program } from "@/lib/programs";
import { cn } from "@/lib/utils";
import { field } from "./shared";

const rank = (p: Program, today: string) => {
  if (p.total > 0 && p.done === p.total) return 2;
  return p.end_date && p.end_date >= today ? 0 : p.end_date ? 1 : 1;
};

function daysLeft(p: Program, today: string): string {
  if (!p.start_date || !p.end_date) return "No dates";
  if (today < p.start_date) return `Starts ${dayLabel(p.start_date)}`;
  if (today > p.end_date) return "Dates passed";
  const n = Math.round((localDay(p.end_date).getTime() - localDay(today).getTime()) / 86400000);
  return n === 0 ? "Last day today" : `${n} ${n === 1 ? "day" : "days"} left`;
}

/** A calm index: active scheduled first (soonest end first), then unscheduled, then finished. */
export function ProgramIndex({ programs, onOpen, onFocus, focus }: { programs: Program[]; onOpen: (id: number) => void; onFocus: (id: number | null) => void; focus: number | null }) {
  const [q, setQ] = useState("");
  const today = todayIso();
  const list = useMemo(() => programs
    .filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => rank(a, today) - rank(b, today) || (a.end_date ?? "9").localeCompare(b.end_date ?? "9") || a.name.localeCompare(b.name)), [programs, q, today]);
  return (
    <div>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a program" aria-label="Find a program" className={cn(field, "mb-3 w-full max-w-sm")} />
      {list.length === 0 ? <p className="px-2 text-[15px] text-muted-foreground">No program matches “{q}”.</p> : (
        <ul className="space-y-1">
          {list.map((p) => {
            const done = p.total > 0 && p.done === p.total;
            return (
              <li key={p.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-[3px] bg-card px-4 py-3 hover:bg-muted">
                <button type="button" onClick={() => onOpen(p.id)} className="min-w-0 flex-1 truncate text-left font-serif text-[1.2rem] hover:underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">{p.name}</button>
                <span className="flex items-center gap-1.5 text-[14px]">
                  {done ? <Tomb className="text-[1rem] text-code" label="Finished" /> : null}
                  <span className="num">{p.done} of {p.total}</span>
                </span>
                <span className="w-44 text-[14px] text-muted-foreground">
                  {p.start_date && p.end_date ? `${dayLabel(p.start_date)} to ${dayLabel(p.end_date)}` : ""}
                  {p.start_date && p.end_date ? <><br /></> : null}{done ? null : daysLeft(p, today)}
                </span>
                <button type="button" aria-pressed={focus === p.id} onClick={() => onFocus(focus === p.id ? null : p.id)} className="text-[14px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                  {focus === p.id ? "Focused" : "Focus"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
