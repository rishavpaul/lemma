"use client";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/shell/page-header";
import { setItemDay, todayIso, type Program, type ProgramDetailItem } from "@/lib/programs";
import { ItemTitle, Mark, kindWord } from "./shared";

/** Today's items and the overdue ones, across every active scheduled program. */
export function Today({ programs, reload, onOpen }: { programs: Program[]; reload: () => void; onOpen: (id: number) => void }) {
  const today = todayIso();
  const rows = programs
    .filter((p) => p.days.length > 0 && p.done < p.total)
    .map((p) => ({
      p,
      due: p.items.filter((i) => i.day === today),
      behind: p.items.filter((i) => i.day && i.day < today && i.status !== "done"),
    }))
    .filter((r) => r.due.length || r.behind.length);

  async function pull(p: Program, items: ProgramDetailItem[]) {
    try { for (const it of items) await setItemDay(p.id, it, today); reload(); toast.success(`Moved ${items.length} to today`); }
    catch (e) { toast.error((e as Error).message); reload(); }
  }

  if (!rows.length) return <Empty title="Nothing planned for today">Schedule a program to see its day here.</Empty>;
  return (
    <div className="space-y-6">
      {rows.map(({ p, due, behind }) => {
        const canMove = p.days.includes(today);
        return (
          <section key={p.id} aria-label={`${p.name} today`} className="rounded-[3px] bg-card px-5 py-4 md:px-6">
            <h3 className="font-serif text-[1.3rem] font-medium">
              <button type="button" onClick={() => onOpen(p.id)} className="hover:underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">{p.name}</button>
            </h3>
            {behind.length > 0 && (
              <div className="mt-2">
                <div className="flex items-baseline gap-3 px-2 py-1">
                  <span className="text-[14px] font-medium text-coral">Behind, {behind.length}</span>
                  {canMove && <Button size="sm" variant="outline" className="ml-auto" onClick={() => pull(p, behind)}>Move all to today</Button>}
                </div>
                <ul>{behind.map((it) => <Row key={`${it.kind}:${it.ref}`} it={it} extra={canMove ? <Button size="sm" variant="ghost" onClick={() => pull(p, [it])}>Move to today</Button> : null} />)}</ul>
              </div>
            )}
            {due.length > 0 && (
              <div className="mt-2">
                <p className="px-2 py-1 text-[14px] text-muted-foreground">Today, {due.filter((i) => i.status === "done").length} of {due.length} done</p>
                <ul>{due.map((it) => <Row key={`${it.kind}:${it.ref}`} it={it} />)}</ul>
              </div>
            )}
          </section>
        );
      })}
      <p className="px-1 text-[14px] text-muted-foreground">Looking for something else? <Link href="/code/" className="underline underline-offset-4">Code</Link> and <Link href="/questions/" className="underline underline-offset-4">Questions</Link> hold the full lists.</p>
    </div>
  );
}

function Row({ it, extra }: { it: ProgramDetailItem; extra?: React.ReactNode }) {
  return (
    <li className="flex items-baseline gap-3 rounded-[3px] px-2 py-2 hover:bg-muted">
      <Mark s={it.status} kind={it.kind} progress={it.progress} />
      <span className="num w-10 shrink-0 text-[13px] text-muted-foreground">{kindWord(it)}</span>
      <ItemTitle it={it} />
      {extra}
    </li>
  );
}
