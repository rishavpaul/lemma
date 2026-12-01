"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { customError } from "@/components/custom/mine";
import type { Competency, QuestionDetail } from "@/lib/behavioral";

const field = "w-full rounded-[3px] bg-card px-3 text-[15px] outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring";

/** Add or edit one of your own behavioral questions. `editId` loads the saved question first. */
export function BehavioralQuestionDialog({ competencies, editId, onClose, onSaved }: { competencies: Competency[]; editId: number | null; onClose: () => void; onSaved: () => void }) {
  const [competency, setCompetency] = useState(competencies[0]?.key ?? "");
  const [title, setTitle] = useState(""), [prompt, setPrompt] = useState(""), [lookFor, setLookFor] = useState("");
  const [loading, setLoading] = useState(editId != null), [busy, setBusy] = useState(false), [err, setErr] = useState("");

  useEffect(() => {
    if (editId == null) return;
    let live = true;
    api<QuestionDetail>(`/api/behavioral/questions/${editId}`)
      .then((d) => { if (!live) return; setCompetency(d.competency); setTitle(d.title); setPrompt(d.prompt); setLookFor(d.look_for ?? ""); setLoading(false); })
      .catch((e) => { if (live) { setErr(customError(e)); setLoading(false); } });
    return () => { live = false; };
  }, [editId]);

  async function save() {
    setBusy(true); setErr("");
    try {
      const body = { competency, title: title.trim() || undefined, prompt: prompt.trim(), look_for: lookFor.trim() || undefined };
      if (editId != null) await api(`/api/behavioral/questions/${editId}`, { method: "PATCH", body });
      else await api("/api/behavioral/questions", { method: "POST", body });
      onSaved(); onClose();
    } catch (e) { setErr(customError(e)); }
    setBusy(false);
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{editId != null ? "Edit your question" : "Add your own question"}</DialogTitle></DialogHeader>
        <select value={competency} onChange={(e) => setCompetency(e.target.value)} aria-label="Competency" disabled={loading} className={field + " h-10"}>
          {competencies.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
        </select>
        <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" disabled={loading} placeholder="Title (optional, taken from the prompt if empty)" className={field + " h-10"} />
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} aria-label="Prompt" disabled={loading} placeholder="The question, as the interviewer asked it" className={field + " py-2.5 font-serif text-[1.02rem] leading-relaxed"} />
        <textarea value={lookFor} onChange={(e) => setLookFor(e.target.value)} rows={3} aria-label="What to look for" disabled={loading} placeholder="What a strong answer shows (optional)" className={field + " py-2.5 text-[14px]"} />
        {err && <p role="alert" className="text-[14px] text-coral">{err}</p>}
        <Button variant="lead" disabled={busy || loading || !prompt.trim() || !competency} onClick={save}>{editId != null ? "Save" : "Add question"}</Button>
      </DialogContent>
    </Dialog>
  );
}
