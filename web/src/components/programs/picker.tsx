"use client";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import type { ProgramKind } from "@/lib/programs";
import { cn } from "@/lib/utils";
import { field } from "./shared";

export type CatalogItem = { kind: ProgramKind; ref: string; title: string; subtitle?: string; source?: string; mine: boolean; done: boolean };
export const keyOf = (i: { kind: string; ref: string }) => `${i.kind}:${i.ref}`;

const TABS: { kind: ProgramKind; label: string }[] = [{ kind: "design", label: "Design" }, { kind: "code", label: "Coding" }, { kind: "behavioral", label: "Behavioral" }];
const tone = (k: string) => (k === "code" ? "text-code" : k === "behavioral" ? "text-lead" : "text-signal");

function useCatalog(kind: ProgramKind, q: string, mine: boolean) {
  const [state, setState] = useState<{ key: string; items?: CatalogItem[]; error?: string }>({ key: "" });
  const [tick, setTick] = useState(0);
  const key = `${kind}|${q}|${mine}|${tick}`;
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      api<CatalogItem[]>(`/api/catalog?kind=${kind}&q=${encodeURIComponent(q)}&mine=${mine ? 1 : 0}`)
        .then((items) => { if (alive) setState({ key, items }); })
        .catch((e) => { if (alive) setState({ key, error: (e as Error).message }); });
    }, q ? 200 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [kind, q, mine, tick, key]);
  const loading = state.key !== key;
  return { items: loading ? undefined : state.items, error: loading ? undefined : state.error, retry: () => setTick((t) => t + 1) };
}

/** Tabs, search and multi-select over the catalog of all three banks. `selected` is an ordered list. */
export function ItemPicker({ selected, onChange, exclude }: { selected: CatalogItem[]; onChange: (s: CatalogItem[]) => void; exclude?: Set<string> }) {
  const [kind, setKind] = useState<ProgramKind>("design");
  const [q, setQ] = useState(""), [mine, setMine] = useState(false);
  const cat = useCatalog(kind, q, mine);
  const chosen = new Set(selected.map(keyOf));
  const toggle = (it: CatalogItem) => onChange(chosen.has(keyOf(it)) ? selected.filter((s) => keyOf(s) !== keyOf(it)) : [...selected, it]);
  const visible = (cat.items ?? []).filter((i) => !exclude?.has(keyOf(i)));
  const addAll = () => onChange([...selected, ...visible.filter((i) => !chosen.has(keyOf(i)))]);
  const move = (i: number, d: number) => { const n = [...selected]; [n[i], n[i + d]] = [n[i + d], n[i]]; onChange(n); };

  return (
    <div className="grid min-h-0 gap-5 md:grid-cols-2">
      <div className="min-w-0">
        <div role="tablist" aria-label="Item bank" className="mb-3 flex gap-1">
          {TABS.map((t) => (
            <button key={t.kind} type="button" role="tab" aria-selected={kind === t.kind} onClick={() => setKind(t.kind)}
              className={cn("rounded-[3px] px-3 py-1.5 text-[14px] focus-visible:outline-2 focus-visible:outline-ring", kind === t.kind ? "bg-muted font-medium " + tone(t.kind) : "text-muted-foreground hover:bg-muted")}>{t.label}</button>
          ))}
        </div>
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search titles" aria-label="Search titles" className={cn(field, "h-9 min-w-0 flex-1")} />
          <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />Mine only</label>
        </div>
        {cat.error ? (
          <div className="py-4 text-[14px]"><p className="text-coral">Could not load: {cat.error}</p><Button className="mt-2" size="sm" variant="outline" onClick={cat.retry}>Try again</Button></div>
        ) : !cat.items ? <Skeleton className="h-48 w-full" /> : visible.length === 0 ? (
          <p className="py-4 text-[14px] text-muted-foreground">{mine ? "None of your own items here yet." : q ? "Nothing matches that search." : "Nothing to add here."}</p>
        ) : (
          <>
            <div className="mb-1 flex justify-end"><Button size="sm" variant="ghost" onClick={addAll}>Select all {visible.length}</Button></div>
            <ul aria-label="Items" className="max-h-[46vh] overflow-y-auto">
              {visible.map((it) => (
                <li key={keyOf(it)}>
                  <label className={cn("flex cursor-pointer items-baseline gap-2.5 rounded-[3px] px-2 py-1.5 hover:bg-muted", it.done && "opacity-55")}>
                    <input type="checkbox" checked={chosen.has(keyOf(it))} onChange={() => toggle(it)} className="translate-y-0.5" />
                    <span className="min-w-0 flex-1"><span className="font-serif text-[1.02rem]">{it.title}</span>{it.subtitle && <span className="ml-2 text-[13px] text-muted-foreground">{it.subtitle}</span>}</span>
                    {it.mine && <span className="text-[13px] font-medium text-lead">Mine</span>}
                    {it.done && <span className="text-[13px] text-muted-foreground">done</span>}
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="min-w-0">
        <h3 className="mb-2 font-serif text-[1.1rem] font-medium">Selected <span className="num text-[14px] text-muted-foreground">{selected.length}</span></h3>
        {selected.length === 0 ? <p className="text-[14px] text-muted-foreground">Tick items on the left. They keep the order you pick, and you can reorder them here.</p> : (
          <ol aria-label="Selected items" className="max-h-[46vh] overflow-y-auto">
            {selected.map((it, i) => (
              <li key={keyOf(it)} className="flex items-center gap-1 rounded-[3px] px-1 py-1 hover:bg-muted">
                <span className="num w-6 shrink-0 text-right text-[13px] text-muted-foreground">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate pl-1.5 text-[15px]"><span className={cn("mr-2 text-[12px]", tone(it.kind))}>{it.kind === "code" ? "code" : it.kind === "behavioral" ? "lead" : "design"}</span>{it.title}</span>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${it.title} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${it.title} down`} disabled={i === selected.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${it.title}`} onClick={() => toggle(it)}><X /></Button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
