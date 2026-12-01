"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Page, PageHeader, Statement } from "@/components/shell/page-header";
import { ScoreChip } from "@/components/score-chip";
import { api } from "@/lib/api";
import { HIDE_NOTE, Mine, customError } from "@/components/custom/mine";
import { ModePicker } from "@/components/mode-picker";
import { modeBody, useStartMode } from "@/lib/start-mode";
import { speech } from "@/lib/speech";
import { useApi } from "@/lib/use-api";
import { AddToProgram, FocusSelect } from "@/components/programs/add-to-program";
import { inProgram, useFocus, usePrograms } from "@/lib/programs";
import { dimLabel } from "@/lib/format";
import type { QuestionListItem } from "@/lib/types";

const field = "h-10 rounded-[3px] bg-card px-3 text-[15px] outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring";

/** Every design question, set as the statement it is. */
export default function Library() {
  const router = useRouter();
  const [hints, setHints] = useState(false);
  const startMode = useStartMode();
  const [q, setQ] = useState("");
  const programs = usePrograms();
  const [focus, setFocus] = useFocus();
  const focusProgram = programs.data?.find((x) => x.id === focus) ?? null;
  const { data, reload } = useApi<QuestionListItem[]>(`/api/questions?include_hints=${hints}`);
  const [title, setTitle] = useState(""), [prompt, setPrompt] = useState(""), [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null), [err, setErr] = useState("");
  const [starting, setStarting] = useState<number | null>(null);

  async function start(id: number) {
    speech.unlock();
    setStarting(id);
    try { const s = await api<{ id: number }>("/api/sessions", { method: "POST", body: { question_id: id, ...modeBody(startMode) } }); router.push(`/session/?id=${s.id}`); }
    catch (e) { toast.error((e as Error).message); setStarting(null); }
  }
  function openForm(x?: QuestionListItem) { setEditId(x?.id ?? null); setTitle(x?.title ?? ""); setPrompt(x?.prompt ?? ""); setErr(""); setOpen(true); }
  async function save() {
    setErr("");
    try {
      if (editId != null) await api(`/api/questions/${editId}`, { method: "PATCH", body: { title, prompt } });
      else await api("/api/questions", { method: "POST", body: { title, prompt } });
      setOpen(false); reload(); toast.success(editId != null ? "Question saved" : "Question added");
    } catch (e) { setErr(customError(e)); }
  }
  async function remove(x: QuestionListItem) {
    if (!window.confirm(`Delete “${x.title}”? ${HIDE_NOTE}`)) return;
    try { await api(`/api/questions/${x.id}`, { method: "DELETE" }); reload(); toast.success("Question removed"); }
    catch (e) { toast.error(customError(e)); }
  }
  const list = (data ?? []).filter((x) => (!focusProgram || inProgram(focusProgram, "design", String(x.id))) && (x.title + x.prompt).toLowerCase().includes(q.toLowerCase()));

  return (
    <Page>
      <PageHeader title="Questions" subtitle="Every design question. Add the prompts you were given in real interviews."
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <Button variant="outline" onClick={() => openForm()}><Plus />Add a question</Button>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader><DialogTitle>{editId != null ? "Edit your question" : "Add a question"}</DialogTitle></DialogHeader>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title, such as Design a rate limiter" className={field} />
              <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="The prompt, as the interviewer said it" rows={5} className={field + " h-auto py-2.5 leading-relaxed"} />
              {err && <p role="alert" className="text-[14px] text-coral">{err}</p>}
              <Button variant="design" disabled={!title.trim() || !prompt.trim()} onClick={save}>{editId != null ? "Save" : "Add question"}</Button>
            </DialogContent>
          </Dialog>
        } />

      <div className="rise mb-14 grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] md:items-end" style={{ "--i": 1 } as React.CSSProperties}>
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter questions" aria-label="Filter questions" className={field + " min-w-0 flex-1"} />
            <FocusSelect programs={programs.data} value={focusProgram?.id ?? null} onChange={setFocus} className={field} />
          </div>
          <label className="flex items-center gap-2.5 text-[14px] text-muted-foreground"><Switch checked={hints} onCheckedChange={setHints} />Show the grader&apos;s hints (spoilers)</label>
        </div>
        <ModePicker />
      </div>

      {!data ? <Skeleton className="h-96 w-full" /> : (
        <ol className="space-y-14">
          {list.map((x, i) => (
            <li key={x.id} className="rise grid gap-x-10 gap-y-5 md:grid-cols-[minmax(0,1fr)_auto]" style={{ "--i": Math.min(i, 8) + 2 } as React.CSSProperties}>
              <div className="min-w-0">
                <h2 className="font-serif text-[1.75rem] font-medium leading-tight tracking-tight">{x.title}</h2>
                <Statement label={`Lemma ${x.id}`} tone="design" className="mt-2.5 max-w-[66ch] text-[1.1rem]">{x.prompt}</Statement>
                <p className="mt-3 text-[14px] text-muted-foreground">
                  Stresses {x.stresses.map(dimLabel).join(", ")}.{" "}
                  {x.attempts ? `${x.attempts} attempt${x.attempts === 1 ? "" : "s"}.` : "Not attempted."}{" "}
                  {x.is_custom ? <Mine /> : null}
                </p>
                {hints && x.crux_hints && <Statement label="Hint" className="mt-4 max-w-[66ch] bg-card px-4 py-3 text-[1rem]">{x.crux_hints}</Statement>}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 md:flex-col md:items-end md:pt-2">
                {x.last_score != null && <ScoreChip score={x.last_score} className="md:mb-1" />}
                {x.is_custom ? (
                  <span className="flex items-center gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label="Edit this question" title="Edit" onClick={() => openForm(x)}><Pencil /></Button>
                    <Button variant="ghost" size="icon-sm" aria-label="Delete this question" title="Delete" onClick={() => remove(x)}><Trash2 /></Button>
                  </span>
                ) : null}
                <AddToProgram item={{ kind: "design", ref: String(x.id) }} programs={programs.data} reload={programs.reload} />
                {x.has_deck && <Link href={`/learn/?q=${x.id}`} className="text-[15px] underline-offset-4 hover:underline">Learn</Link>}
                <Button variant="design" disabled={starting !== null} onClick={() => start(x.id)}>{starting === x.id ? <Loader2 className="animate-spin" /> : null}Practice<ArrowRight /></Button>
              </div>
            </li>
          ))}
          {list.length === 0 && <p className="text-[15px] text-muted-foreground">{focusProgram ? "Nothing in this program matches." : <>No question matches &ldquo;{q}&rdquo;.</>}</p>}
        </ol>
      )}
    </Page>
  );
}
