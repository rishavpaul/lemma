"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Send, Square, Trash2, Volume2, VolumeX } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/markdown";
import { RunWith } from "@/components/llm/run-with";
import { api, isModelError, withModel } from "@/lib/api";
import { useModelSetting } from "@/lib/use-model-setting";
import { mdToSpeech, speech, useSpeech } from "@/lib/speech";
import { useRecorder } from "@/lib/use-recorder";
import { useApi } from "@/lib/use-api";

export interface SlideInfo { id: string; title: string; sec: string }
interface Turn { role: "user" | "assistant"; content: string }
export interface DeckNote { id: number; slug: string; slide_id: string; slide_title: string; text: string; created_at: number }

/** "take a note", "note this down", "make a note that…": said to the study partner, it saves a note instead of asking the model. */
const NOTE_INTENT = /\b(?:take|make|add|jot|write|save)(?:\s+(?:this|that|it))?(?:\s+down)?\s+(?:as\s+)?(?:a\s+)?note\b|\bnote\s+(?:this|that|it)\s+down\b|^\s*(?:ok(?:ay)?[,. ]+)?note\s*[:,-]/i;
const modelLabel = (v: string) => { const i = v.indexOf(":"); return i > 0 ? v.slice(i + 1) : v; };

/** A study partner beside the deck. It knows which slide is on screen and reads the rest of the deck's files when it needs to. */
export function DeckChat({ slug, slide }: { slug: string; slide: SlideInfo | null }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [readAloud, setReadAloud] = useState(true);
  const [tab, setTab] = useState<"ask" | "notes">("ask");
  const [model, setModel] = useState<string | null>(null);
  const [gate, setGate] = useState<string | null>(null);
  const chatModel = useModelSetting("model_deck_chat");
  const { data: notes, reload: reloadNotes } = useApi<DeckNote[]>(`/api/decks/${slug}/notes`);
  const sp = useSpeech();
  const end = useRef<HTMLDivElement>(null);
  const live = useRef({ turns, slide, busy, readAloud, tab, draft, model });
  useEffect(() => { live.current = { turns, slide, busy, readAloud, tab, draft, model }; });
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [turns, busy]);
  useEffect(() => () => { speech.stop(); }, []);

  async function addNote(text: string): Promise<boolean> {
    const at = live.current.slide;
    try {
      await api(`/api/decks/${slug}/notes`, { method: "POST", body: { text, slide_id: at?.id ?? "", slide_title: at?.title ?? "" } });
      reloadNotes();
      return true;
    } catch (e) { toast.error("Could not save the note", { description: (e as Error).message }); return false; }
  }

  async function askModel(chosen: string, message: string) {
    const { turns: history, slide: at, readAloud: speak } = live.current;
    speech.stop();
    setDraft("");
    setTurns([...history, { role: "user", content: message }]);
    setBusy(true);
    try {
      const r = await api<{ reply: string }>(`/api/decks/${slug}/chat`, { method: "POST", body: withModel(chosen, { message, slide_id: at?.id ?? "", history }) });
      setModel(chosen);
      setGate(null);
      setTurns((t) => [...t, { role: "assistant", content: r.reply }]);
      if (speak) speech.play("deck-chat", mdToSpeech(r.reply));
    } catch (e) {
      setTurns(history);
      setDraft(message);
      if (!isModelError(e)) toast.error("The study partner could not answer", { description: (e as Error).message });
      throw e;
    } finally { setBusy(false); }
  }

  async function send(text: string) {
    const message = text.trim();
    const { turns: history, slide: at, busy: working, model: chosen } = live.current;
    if (!message || working) return;
    if (NOTE_INTENT.test(message)) {
      speech.stop();
      setDraft("");
      setTurns([...history, { role: "user", content: message }]);
      const saved = await addNote(message);
      setTurns((t) => [...t, { role: "assistant", content: saved ? `Noted${at ? ` on “${at.title}”` : ""}. It is in your Notes.` : "I could not save that note." }]);
      return;
    }
    if (!chosen) { setDraft(message); return; }
    try { await askModel(chosen, message); }
    catch (e) { if (isModelError(e)) { setModel(null); setGate(e instanceof Error ? e.message : "The model was not accepted."); } }
  }

  const { rec, start, stop } = useRecorder("/api/decks/transcribe", (t) => {
    if (live.current.tab === "notes") void addNote(t).then((ok) => { if (ok) toast.success("Note saved"); }); else void send(t);
  });

  return (
    <aside aria-label="Ask about this slide" className="flex h-full min-h-0 flex-col rounded-[3px] bg-card">
      <div className="px-5 pt-4 pb-3">
        <div role="tablist" className="flex gap-4 font-serif text-[1.25rem] font-medium">
          {(["ask", "notes"] as const).map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={tab === k ? "underline decoration-signal decoration-2 underline-offset-[6px]" : "text-muted-foreground hover:text-foreground"}>
              {k === "ask" ? "Ask" : `Notes${notes?.length ? ` · ${notes.length}` : ""}`}
            </button>
          ))}
        </div>
        <p className="mt-1.5 truncate text-[13px] text-muted-foreground">{slide ? `On this slide: ${slide.title}` : "Open a slide to begin."}</p>
        {model && <p className="mt-2 text-[13px] text-muted-foreground">Asking with <span className="rounded-[2px] bg-muted px-1.5 py-px text-foreground">{modelLabel(model)}</span></p>}
      </div>

      {tab === "notes" ? <NotesPane notes={notes ?? []} slide={slide} rec={rec} start={() => { speech.unlock(); void start(); }} stop={stop} add={addNote} reload={reloadNotes} /> : <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-3" aria-live="polite">
        {turns.length === 0 && (
          <p className="text-[14px] leading-relaxed text-muted-foreground">
            Ask why a choice was made, what the alternative would cost, or what a number means. I can read the rest of the deck when the answer lives on another slide. Type, or press Talk and speak.
          </p>
        )}
        {turns.map((t, i) => t.role === "user"
          ? <p key={i} className="ml-6 rounded-[3px] bg-muted px-3 py-2 text-[14px]">{t.content}</p>
          : <div key={i} className="text-[14px]"><Markdown>{t.content}</Markdown></div>)}
        {busy && <p className="flex items-center gap-2 text-[13px] text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Reading the deck…</p>}
        <div ref={end} />
      </div>

      <div className="space-y-2 px-4 pt-2 pb-4">
        {!model && (
          <>
            {gate && <p className="text-[14px] text-coral" role="status">Failed: {gate} Pick another model.</p>}
            <RunWith task="deck_chat" defaultModel={chatModel}
              disclose="Pick the model for this conversation. Each question sends the slide on screen and what you have already asked."
              onRun={async (m) => {
                const message = live.current.draft.trim();
                if (!message || NOTE_INTENT.test(message)) {
                  if (message) await send(message);
                  setModel(m);
                  setGate(null);
                  return;
                }
                await askModel(m, message);
              }} />
          </>
        )}
        <textarea value={draft} rows={2} placeholder="Ask about this slide" aria-label="Your question"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(draft); } }}
          className="w-full resize-none rounded-[3px] bg-muted px-3 py-2 text-[14px] outline-none focus-visible:outline-2 focus-visible:outline-ring" />
        <div className="flex items-center gap-1.5">
          {rec === "recording"
            ? <Button size="sm" variant="default" onClick={stop}><Square />Stop</Button>
            : <Button size="sm" variant="outline" disabled={busy || rec === "transcribing"} onClick={() => { speech.unlock(); void start(); }}>
                {rec === "transcribing" ? <Loader2 className="animate-spin" /> : <Mic />}{rec === "transcribing" ? "Transcribing…" : "Talk"}
              </Button>}
          <Button size="sm" disabled={!model || busy || rec !== "idle" || !draft.trim()} onClick={() => { speech.unlock(); void send(draft); }}><Send />Send</Button>
          <span className="flex-1" />
          {sp.playingId === "deck-chat"
            ? <Button size="sm" variant="ghost" onClick={() => speech.stop()} aria-label="Stop reading"><Square />Stop</Button>
            : <Button size="sm" variant="ghost" aria-pressed={readAloud} onClick={() => setReadAloud((v) => !v)} aria-label="Read answers aloud">
                {readAloud ? <Volume2 /> : <VolumeX />}{readAloud ? "Aloud" : "Silent"}
              </Button>}
        </div>
      </div>
      </>}
    </aside>
  );
}

export function NoteItem({ n, reload, href }: { n: DeckNote; reload: () => void; href?: string }) {
  const [edit, setEdit] = useState<string | null>(null);
  async function save() {
    if (edit === null || !edit.trim()) return;
    try { await api(`/api/decks/notes/${n.id}`, { method: "PUT", body: { text: edit } }); setEdit(null); reload(); }
    catch (e) { toast.error("Could not save", { description: (e as Error).message }); }
  }
  async function remove() {
    try { await api(`/api/decks/notes/${n.id}`, { method: "DELETE" }); reload(); }
    catch (e) { toast.error("Could not delete", { description: (e as Error).message }); }
  }
  return (
    <li className="rounded-[3px] bg-muted px-3 py-2.5 text-[14px]">
      {edit === null
        ? <p className="whitespace-pre-wrap leading-relaxed">{n.text}</p>
        : <textarea value={edit} rows={3} autoFocus onChange={(e) => setEdit(e.target.value)} aria-label="Edit note"
            className="w-full resize-none rounded-[3px] bg-card px-2 py-1.5 outline-none focus-visible:outline-2 focus-visible:outline-ring" />}
      <p className="mt-1.5 flex items-center gap-3 text-[12.5px] text-muted-foreground">
        {href && n.slide_id ? <a href={href} className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">{n.slide_title || "Open slide"}</a>
          : <span className="min-w-0 flex-1 truncate">{n.slide_title || "No slide"}</span>}
        {edit === null
          ? <button className="hover:text-foreground" onClick={() => setEdit(n.text)}>Edit</button>
          : <><button className="hover:text-foreground" onClick={() => void save()}>Save</button><button className="hover:text-foreground" onClick={() => setEdit(null)}>Cancel</button></>}
        <button className="hover:text-foreground" onClick={() => void remove()} aria-label="Delete note"><Trash2 className="size-3.5" /></button>
      </p>
    </li>
  );
}

function NotesPane({ notes, slide, rec, start, stop, add, reload }: {
  notes: DeckNote[]; slide: SlideInfo | null; rec: "idle" | "recording" | "transcribing";
  start: () => void; stop: () => void; add: (t: string) => Promise<boolean>; reload: () => void;
}) {
  const [draft, setDraft] = useState("");
  async function submit() { const t = draft.trim(); if (t && await add(t)) setDraft(""); }
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-3">
        {notes.length === 0
          ? <p className="text-[14px] leading-relaxed text-muted-foreground">Press Talk and say what struck you, or type it. Each note is saved with the slide you are on. You can also tell the study partner to “take a note”.</p>
          : <ul className="space-y-2">{notes.map((n) => <NoteItem key={n.id} n={n} reload={reload} />)}</ul>}
      </div>
      <div className="space-y-2 px-4 pt-2 pb-4">
        <textarea value={draft} rows={2} placeholder={slide ? `Note on “${slide.title}”` : "Write a note"} aria-label="New note"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(); } }}
          className="w-full resize-none rounded-[3px] bg-muted px-3 py-2 text-[14px] outline-none focus-visible:outline-2 focus-visible:outline-ring" />
        <div className="flex items-center gap-1.5">
          {rec === "recording"
            ? <Button size="sm" onClick={stop}><Square />Stop and save</Button>
            : <Button size="sm" variant="outline" disabled={rec === "transcribing"} onClick={start}>
                {rec === "transcribing" ? <Loader2 className="animate-spin" /> : <Mic />}{rec === "transcribing" ? "Transcribing…" : "Talk a note"}
              </Button>}
          <Button size="sm" disabled={!draft.trim() || rec !== "idle"} onClick={() => void submit()}>Add note</Button>
        </div>
      </div>
    </>
  );
}
