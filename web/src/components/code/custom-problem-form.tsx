"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RunWith } from "@/components/llm/run-with";
import { HIDE_NOTE, customError } from "@/components/custom/mine";
import { api, withModel } from "@/lib/api";
import { useModelSetting } from "@/lib/use-model-setting";
import type { CodeProblem, CodeProblemDetail } from "@/lib/types";

const field = "w-full rounded-[3px] bg-card px-3 text-[15px] outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring";
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

export const isMine = (p: CodeProblem) => Boolean(p.is_custom) || p.source === "user";

/** Add your own problem, or edit one (`problem` set). After adding, offers to build the tests right away. */
export function CustomProblemDialog({ problem, onClose, onChanged }: { problem: CodeProblem | null; onClose: () => void; onChanged: () => void }) {
  const def = useModelSetting("model_code_gen");
  const [title, setTitle] = useState(problem?.title ?? ""), [statement, setStatement] = useState("");
  const [orig, setOrig] = useState(""), [difficulty, setDifficulty] = useState(problem?.difficulty ?? "Medium");
  const [follow, setFollow] = useState(""), [tags, setTags] = useState(problem?.tags.join(", ") ?? "");
  const [loading, setLoading] = useState(problem != null), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const [created, setCreated] = useState<string | null>(null);

  useEffect(() => {
    if (!problem) return;
    let live = true;
    api<CodeProblemDetail>(`/api/code/problems/${problem.slug}`)
      .then((d) => { if (!live) return; const t = d.levels_text?.[0]?.text ?? ""; setStatement(t); setOrig(t); setLoading(false); })
      .catch((e) => { if (live) { setErr(customError(e)); setLoading(false); } });
    return () => { live = false; };
  }, [problem]);

  const hasSpec = problem != null && problem.spec !== "none";
  const changedStatement = problem != null && statement.trim() !== orig.trim();

  async function save() {
    setBusy(true); setErr("");
    const fu = lines(follow), tg = tags.split(",").map((x) => x.trim()).filter(Boolean);
    try {
      if (problem) {
        if (changedStatement && hasSpec && !window.confirm("Changing the statement drops this problem's tests. Your attempts stay. Rebuild them afterwards. Continue?")) { setBusy(false); return; }
        await api(`/api/code/custom/${problem.slug}`, { method: "PATCH", body: { title: title.trim(), statement: statement.trim(), difficulty, ...(fu.length ? { follow_ups: fu } : {}), ...(changedStatement && hasSpec ? { rebuild: true } : {}) } });
        toast.success("Problem saved"); onChanged(); onClose();
      } else {
        const r = await api<{ slug: string }>("/api/code/custom", { method: "POST", body: { title: title.trim(), statement: statement.trim(), difficulty, tags: tg, follow_ups: fu } });
        setCreated(r.slug); onChanged();
      }
    } catch (e) { setErr(customError(e)); }
    setBusy(false);
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{created ? "Problem added" : problem ? "Edit your problem" : "Add your own problem"}</DialogTitle></DialogHeader>
        {created ? (
          <div className="space-y-4">
            <p className="text-[15px] leading-relaxed text-muted-foreground">It is under My problems. It has no tests yet. Build them now, or later from the problem page.</p>
            <RunWith task="code_spec" defaultModel={def} disclose="Sends your problem text to the model you pick, which writes the starter code, a reference solution and the tests. Everything is checked by running it."
              onRun={async (model) => { await api(`/api/code/problems/${created}/generate`, { method: "POST", body: withModel(model) }); toast.success("Building tests"); onChanged(); onClose(); }} />
            <Button variant="ghost" onClick={onClose}>Not now</Button>
          </div>
        ) : (
          <>
            <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" disabled={loading} placeholder="Title, such as Merge overlapping bookings" className={field + " h-10"} />
            <textarea value={statement} onChange={(e) => setStatement(e.target.value)} rows={6} aria-label="Statement" disabled={loading} placeholder="The problem statement, with examples and constraints" className={field + " py-2.5 leading-relaxed"} />
            <div className="flex flex-wrap gap-2">
              <select value={difficulty} onChange={(e) => setDifficulty(e.target.value)} aria-label="Difficulty" className={field + " h-10 w-auto"}>
                <option>Easy</option><option>Medium</option><option>Hard</option>
              </select>
              {!problem && <input value={tags} onChange={(e) => setTags(e.target.value)} aria-label="Tags" placeholder="Tags, comma separated (optional)" className={field + " h-10 min-w-0 flex-1"} />}
            </div>
            <textarea value={follow} onChange={(e) => setFollow(e.target.value)} rows={3} aria-label="Follow-ups" placeholder={problem ? "Follow-ups, one per line. Leave empty to keep the current ones." : "Follow-ups, one per line (optional). Missing levels are designed for you, up to four."} className={field + " py-2.5 text-[14px]"} />
            {err && <p role="alert" className="text-[14px] text-coral">{err}</p>}
            <Button variant="code" disabled={busy || loading || !title.trim() || !statement.trim()} onClick={save}>{problem ? "Save" : "Add problem"}</Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Edit and delete buttons for one of your own problems, shown beside its row. */
export function MyProblemActions({ p, onEdit, onChanged }: { p: CodeProblem; onEdit: (p: CodeProblem) => void; onChanged: () => void }) {
  async function remove() {
    if (!window.confirm(`Delete “${p.title}”? ${p.attempts ? "You have attempts on it, so it is hidden, not erased. " : ""}${HIDE_NOTE.replace("A question you have already answered is hidden from the lists, not erased, so your past sessions and reports stay intact.", "")}`.trim())) return;
    try { await api(`/api/code/custom/${p.slug}`, { method: "DELETE" }); toast.success("Problem removed"); onChanged(); }
    catch (e) { toast.error(customError(e)); }
  }
  return (
    <span className="flex items-center">
      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${p.title}`} title="Edit" onClick={() => onEdit(p)}><Pencil /></Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Delete ${p.title}`} title="Delete" onClick={remove}><Trash2 /></Button>
    </span>
  );
}
