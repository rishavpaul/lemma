"use client";
import { useState } from "react";
import { toast } from "sonner";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import type { Program } from "@/lib/programs";
import { ItemPicker, keyOf, type CatalogItem } from "./picker";
import { WEEKEND_WEIGHT, field } from "./shared";

type Bulk = { added: number; skipped: number };
const body = (s: CatalogItem[]) => ({ items: s.map((i) => ({ kind: i.kind, ref: i.ref })) });

/** Builder: pick items from all three banks, order them, name the program, optionally date it. */
export function NewProgram({ onCreated }: { onCreated: (id: number) => void }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<CatalogItem[]>([]);
  const [name, setName] = useState(""), [start, setStart] = useState(""), [end, setEnd] = useState(""), [weekends, setWeekends] = useState(false);
  const dated = !!start || !!end;
  const datesOk = !dated || (!!start && !!end && end >= start);
  const reset = (o: boolean) => { setOpen(o); if (!o) { setSel([]); setName(""); setStart(""); setEnd(""); setWeekends(false); } };

  async function create() {
    setBusy(true);
    let id: number | null = null;
    try {
      id = (await api<{ id: number }>("/api/programs", { method: "POST", body: { name: name.trim() } })).id;
      if (sel.length) {
        const r = await api<Bulk>(`/api/programs/${id}/items/bulk`, { method: "POST", body: body(sel) });
        if (r.skipped) toast.message(`${r.skipped} ${r.skipped === 1 ? "item was" : "items were"} skipped`);
      }
      if (start && end && sel.length) {
        await api(`/api/programs/${id}/schedule`, { method: "PUT", body: { start_date: start, end_date: end } });
        await api(`/api/programs/${id}/schedule/spread`, { method: "POST", body: { weekend_weight: weekends ? WEEKEND_WEIGHT : 1 } });
      }
      toast.success("Program created");
      reset(false); onCreated(id);
    } catch (e) {
      toast.error("Could not finish the program", { description: (e as Error).message });
      if (id) { reset(false); onCreated(id); }
    }
    setBusy(false);
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger render={<Button variant="outline"><Plus />New program</Button>} />
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader><DialogTitle>New program</DialogTitle></DialogHeader>
        <ItemPicker selected={sel} onChange={setSel} />
        <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <label className="grid gap-1 text-[13px] text-muted-foreground">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Such as Practical round prep" className={field} /></label>
          <label className="grid gap-1 text-[13px] text-muted-foreground">Start (optional)<input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={field} /></label>
          <label className="grid gap-1 text-[13px] text-muted-foreground">End<input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} className={field} /></label>
        </div>
        {start && end && <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={weekends} onChange={(e) => setWeekends(e.target.checked)} />Plan more on weekends</label>}
        {!datesOk && <p className="text-[13px] text-coral">Set both dates, with the end on or after the start, or leave both empty.</p>}
        <Button disabled={!name.trim() || !datesOk || busy} onClick={create}>{busy && <Loader2 className="animate-spin" />}Create program{sel.length ? ` with ${sel.length} ${sel.length === 1 ? "item" : "items"}` : ""}</Button>
      </DialogContent>
    </Dialog>
  );
}

/** Dialog that bulk-adds picked items to an existing program. */
export function AddItems({ p, onClose, reload }: { p: Program; onClose: () => void; reload: () => void }) {
  const [sel, setSel] = useState<CatalogItem[]>([]), [busy, setBusy] = useState(false);
  const existing = new Set(p.items.map(keyOf));
  async function add() {
    setBusy(true);
    try {
      const r = await api<Bulk>(`/api/programs/${p.id}/items/bulk`, { method: "POST", body: body(sel) });
      toast.success(`Added ${r.added}${r.skipped ? `, skipped ${r.skipped}` : ""}`);
      reload(); onClose();
    } catch (e) { toast.error((e as Error).message); setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader><DialogTitle>Add items to {p.name}</DialogTitle></DialogHeader>
        <ItemPicker selected={sel} onChange={setSel} exclude={existing} />
        <Button disabled={!sel.length || busy} onClick={add}>{busy && <Loader2 className="animate-spin" />}Add {sel.length || ""} {sel.length === 1 ? "item" : "items"}</Button>
      </DialogContent>
    </Dialog>
  );
}
