"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RunWith } from "@/components/llm/run-with";
import { api, withModel } from "@/lib/api";
import { useModelSetting } from "@/lib/use-model-setting";
import { useRecorder } from "@/lib/use-recorder";
import { speech, useSpeech } from "@/lib/speech";
import { ListenButton } from "@/components/listen-button";
import type { Section } from "@/lib/types";

/** The single probe exchange after a section: wait for the question, answer once, then move on. */
export function ProbePanel({ sec, sessionId, onChange, interactive }: { sec: Section; sessionId: string; onChange: () => Promise<unknown>; interactive?: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const tts = useSpeech();
  const question = sec.probe?.question;
  const spoken = question ? `${question}${sec.probe?.hint ? ` A nudge: ${sec.probe.hint}` : ""}` : "";
  const spokenRef = useRef(spoken);
  useEffect(() => { spokenRef.current = spoken; });
  useEffect(() => {
    if ((tts.autoRead || interactive) && question) speech.enqueue(`probe:${sec.key}`, spokenRef.current);
  }, [question, sec.key, tts.autoRead, interactive]);
  const probe = sec.probe;
  const job = sec.probe_job;
  const failed = !probe?.question && !!job && (job.status === "failed" || job.status === "pending_retry");
  const base = `/api/sessions/${sessionId}/sections/${sec.key}/probe`;
  const { rec, start: startRec, stop: stopRec } = useRecorder(`${base}/transcribe`, (t) => setText((cur) => (cur.trim() ? cur.trimEnd() + " " : "") + t));

  const modelSection = useModelSetting("model_section");
  const disclose = "Sends your answer and this part's transcript to the model you pick. Your audio and transcripts otherwise stay on this Mac.";
  // Throws on failure so RunWith shows its failure state and the other ready models.
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); await onChange(); } finally { setBusy(false); }
  }

  return (
    <div className="rise space-y-5" aria-live="polite">
      <h2 className="display text-[2.1rem]">The interviewer asks</h2>
      <p className="-mt-3 text-[14px] text-muted-foreground">One follow-up on {sec.title}. Answer it once, then move on.</p>

      {!probe?.question && !failed && (
        <div className="flex items-center gap-3 rounded-[3px] bg-card px-5 py-6 text-[15px]"><Loader2 className="size-5 animate-spin text-signal" />The interviewer is reading your answer…</div>
      )}

      {failed && (
        <div className="space-y-3 rounded-[3px] bg-coral/10 p-4 text-[15px]">
          <p className="text-coral">Could not get a probe: {job?.error || job?.status}</p>
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="font-semibold text-foreground">Try again</p>
              <RunWith task="design_probe" defaultModel={modelSection} disclose={disclose} onRun={(m) => act(() => api(`/api/jobs/${job!.id}/retry`, { method: "POST", body: withModel(m) }))} />
            </div>
            <div className="space-y-2">
              <p className="font-semibold text-foreground">Skip the probe</p>
              <RunWith task="design_section" defaultModel={modelSection} disclose={`Grades this part without a follow-up. ${disclose}`} onRun={(m) => act(() => api(base, { method: "DELETE", body: withModel(m) }))} />
            </div>
          </div>
        </div>
      )}

      {probe?.question && (
        <>
          <div className="space-y-3">
            <p className="statement text-[1.35rem]">{probe.question}</p>
            <ListenButton id={`probe:${sec.key}`} label="Read it to me" text={spoken} />
            {probe.hint && <p className="text-[15px] text-muted-foreground"><span className="font-semibold text-foreground">A nudge: </span>{probe.hint}</p>}
          </div>
          <div>
            <label htmlFor="probe-answer" className="mb-2 block text-[15px] font-semibold">Your answer</label>
            <textarea id="probe-answer" autoFocus value={text} onChange={(e) => setText(e.target.value)}
              className="min-h-[180px] w-full resize-y rounded-[3px] bg-card p-4 font-serif text-[1.05rem] leading-relaxed outline-none focus-visible:outline-2 focus-visible:outline-ring"
              placeholder="Answer once, then move on. This is read by the graders along with the section." />
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {rec === "recording" ? (
                <Button size="lg" variant="destructive" onClick={stopRec}><Square /> Stop recording</Button>
              ) : (
                <Button size="lg" variant="outline" disabled={busy || rec === "transcribing"} onClick={startRec}>
                  {rec === "transcribing" ? <Loader2 className="animate-spin" /> : <Mic />}{rec === "transcribing" ? "Transcribing…" : "Record answer"}
                </Button>
              )}
            </div>
            <div className="mt-5 space-y-2">
              <p className="text-[15px] font-semibold">Submit and continue</p>
              {text.trim() && rec === "idle"
                ? <RunWith task="design_section" defaultModel={modelSection} disclose={disclose} onRun={(m) => act(() => api(`${base}/answer`, { method: "PUT", body: withModel(m, { text }) }))} />
                : <p className="text-[13px] text-muted-foreground">Write or record your answer first.</p>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
