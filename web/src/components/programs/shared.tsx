"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { LevelPie, Tomb } from "@/components/shell/page-header";
import { api } from "@/lib/api";
import { modeBody, useStartMode } from "@/lib/start-mode";
import { speech } from "@/lib/speech";
import type { ProgramDetailItem } from "@/lib/programs";
import { cn } from "@/lib/utils";

export const DIFF: Record<string, string> = { Easy: "text-mint", Medium: "text-signal", Hard: "text-coral", Build: "text-muted-foreground" };
export const WEEKEND_WEIGHT = 3;
export const field = "h-10 rounded-[3px] bg-card px-3 text-[15px] outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring";

export function Mark({ s, kind, progress }: { s: ProgramDetailItem["status"]; kind: string; progress?: ProgramDetailItem["progress"] }) {
  const tone = kind === "code" ? "text-code" : kind === "behavioral" ? "text-lead" : "text-signal";
  if (progress) return <LevelPie {...progress} className={cn("text-[1.05rem]", s === "todo" ? "text-muted-foreground" : tone)} />;
  if (s === "done") return <Tomb className={cn("text-[1.05rem]", tone)} label="Done" />;
  if (s === "attempted") return <Tomb done={false} className={cn("text-[1.05rem]", tone)} label="In progress" />;
  return <span role="img" aria-label="Not started" className="inline-block size-[0.62em] bg-muted text-[1.05rem]" />;
}

/** The title of an item as a one-click open: a link for code and behavioral, a button that starts a session for design. */
export function ItemTitle({ it, className }: { it: ProgramDetailItem; className?: string }) {
  const router = useRouter();
  const startMode = useStartMode();
  const [starting, setStarting] = useState(false);
  const cls = cn("min-w-0 flex-1 truncate text-left font-serif text-[1.1rem] hover:underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", it.status === "done" && "text-muted-foreground", className);
  if (it.kind !== "design") {
    return <Link href={it.kind === "code" ? `/code/problem/?slug=${it.ref}&from=programs` : `/behavioral/question/?id=${it.ref}`} className={cls}>{it.title}</Link>;
  }
  async function practice() {
    speech.unlock();
    setStarting(true);
    try { const s = await api<{ id: number }>("/api/sessions", { method: "POST", body: { question_id: Number(it.ref), ...modeBody(startMode) } }); router.push(`/session/?id=${s.id}`); }
    catch (e) { toast.error((e as Error).message); setStarting(false); }
  }
  return <button type="button" disabled={starting} onClick={practice} className={cls}>{starting && <Loader2 className="mr-1.5 inline size-3.5 animate-spin" />}{it.title}</button>;
}

export const kindWord = (it: ProgramDetailItem) => (it.kind === "code" ? it.num ?? "build" : it.kind === "behavioral" ? "lead" : "design");
