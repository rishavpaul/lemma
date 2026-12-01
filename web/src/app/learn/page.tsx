"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Maximize2, X } from "lucide-react";
import { Empty, Page, PageHeader, Section } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { DeckChat, NoteItem, type DeckNote, type SlideInfo } from "@/components/learn/deck-chat";
import { api } from "@/lib/api";
import { useApi } from "@/lib/use-api";

interface Progress { slide_id: string; slide_title: string; last: number; furthest: number; total: number; updated_at: number }
interface ImportedDeck { slug: string; title: string; question_id: number | null; notes: number; progress: Progress | null }
interface AnyNote extends DeckNote { deck_title: string }

function DeckFrame({ deck, start }: { deck: ImportedDeck; start: string | null }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [slide, setSlide] = useState<SlideInfo | null>(null);
  const [ask, setAsk] = useState(true);
  const [full, setFull] = useState(false);
  const fullRef = useRef(false);
  // The page opens on the slide in the URL's hash: the one asked for, else the one the reader last left off on.
  const [src] = useState(() => { const s = start ?? deck.progress?.slide_id; return `/api/decks/${deck.slug}/page${s ? `#${encodeURIComponent(s)}` : ""}`; });

  function setFullScreen(on: boolean) {
    fullRef.current = on;
    setFull(on);
    if (on) { void document.documentElement.requestFullscreen?.().catch(() => {}); frame.current?.focus(); }
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as { lemmaSlide?: SlideInfo; lemmaFull?: string } | null;
      if (d?.lemmaSlide && typeof d.lemmaSlide.id === "string") setSlide({ id: d.lemmaSlide.id, title: String(d.lemmaSlide.title ?? ""), sec: String(d.lemmaSlide.sec ?? "") });
      if (d?.lemmaFull === "toggle") setFullScreen(!fullRef.current);
      if (d?.lemmaFull === "exit" && fullRef.current) setFullScreen(false);
    }
    function onKey(e: KeyboardEvent) { if (e.key === "Escape" && fullRef.current) setFullScreen(false); }
    function onFullscreenChange() { if (!document.fullscreenElement && fullRef.current) { fullRef.current = false; setFull(false); } }
    window.addEventListener("message", onMessage);
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => { window.removeEventListener("message", onMessage); window.removeEventListener("keydown", onKey); document.removeEventListener("fullscreenchange", onFullscreenChange); };
  }, []);

  // Remember where the reader is, once they have stayed on a slide for a moment.
  useEffect(() => {
    if (!slide) return;
    const t = setTimeout(() => { void api(`/api/decks/${deck.slug}/progress`, { method: "PUT", body: { slide_id: slide.id } }).catch(() => {}); }, 800);
    return () => clearTimeout(t);
  }, [slide, deck.slug]);

  const iframe = <iframe ref={frame} title={deck.title} src={src} sandbox="allow-scripts allow-popups" className="h-full w-full rounded-[3px] bg-card" />;

  if (full) {
    return (
      <div className="fixed inset-0 z-50 bg-background">
        {iframe}
        <Button size="sm" variant="outline" className="absolute right-3 top-3 opacity-60 hover:opacity-100 focus-visible:opacity-100" onClick={() => setFullScreen(false)}>
          <X />Exit full screen
        </Button>
      </div>
    );
  }
  return (
    <Page wide>
      <PageHeader title={deck.title} actions={<>
        <Button variant="outline" size="sm" onClick={() => setFullScreen(true)} aria-label="Read in full screen (F)"><Maximize2 />Full screen</Button>
        <Button variant={ask ? "default" : "outline"} size="sm" aria-pressed={ask} onClick={() => setAsk((v) => !v)}>Ask and notes</Button>
        <Link href="/learn/" className="px-2 text-[14px] underline-offset-4 hover:underline">All decks</Link>
      </>} />
      <div className={ask ? "grid h-[calc(100vh-12rem)] min-h-[560px] gap-4 lg:grid-cols-[minmax(0,1fr)_380px]" : "h-[calc(100vh-12rem)] min-h-[560px]"}>
        {iframe}
        {ask && <DeckChat slug={deck.slug} slide={slide} />}
      </div>
    </Page>
  );
}

function Library({ decks }: { decks: ImportedDeck[] }) {
  const { data: notes, reload } = useApi<AnyNote[]>("/api/decks/notes");
  const resume = decks.filter((d) => d.progress).sort((a, b) => b.progress!.updated_at - a.progress!.updated_at)[0];
  const byDeck = new Map<string, AnyNote[]>();
  for (const n of notes ?? []) byDeck.set(n.slug, [...(byDeck.get(n.slug) ?? []), n]);

  return (
    <Page>
      <PageHeader title="Learn" subtitle="How a staff engineer works through each design question, section by section." />
      {resume && (
        <Link href={`/learn/?deck=${resume.slug}`} className="mb-12 block rounded-[3px] bg-card px-5 py-4 hover:bg-muted">
          <p className="text-[13px] text-muted-foreground">Continue where you left off</p>
          <p className="mt-1 font-serif text-[1.35rem] font-medium">{resume.title}</p>
          <p className="mt-0.5 text-[14px] text-muted-foreground">Slide {resume.progress!.last} of {resume.progress!.total} · {resume.progress!.slide_title}</p>
        </Link>
      )}
      <Section title="Designs">
        <ul className="space-y-1">
          {decks.map((d) => {
            const p = d.progress;
            const pct = p ? Math.min(100, Math.round((p.furthest / p.total) * 100)) : 0;
            return (
              <li key={d.slug}>
                <Link href={`/learn/?deck=${d.slug}`} className="block rounded-[3px] bg-card px-5 py-4 hover:bg-muted">
                  <span className="flex items-baseline justify-between gap-4">
                    <span className="font-serif text-[1.15rem]">{d.title}</span>
                    <span className="shrink-0 text-[13px] text-muted-foreground">
                      {p ? (p.furthest >= p.total ? "Read to the end" : `Read ${p.furthest} of ${p.total} slides`) : "Not started"}
                      {d.notes > 0 && ` · ${d.notes} ${d.notes === 1 ? "note" : "notes"}`}
                    </span>
                  </span>
                  <span className="mt-3 block h-1 rounded-full bg-muted" role="progressbar" aria-label={`${d.title} progress`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    <span className="block h-1 rounded-full bg-signal" style={{ width: `${pct}%` }} />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </Section>
      {(notes?.length ?? 0) > 0 && (
        <Section title="Your notes" className="mt-16">
          <div className="space-y-8">
            {decks.filter((d) => byDeck.has(d.slug)).map((d) => (
              <div key={d.slug}>
                <h3 className="mb-2 font-serif text-[1.1rem] font-medium">{d.title}</h3>
                <ul className="space-y-2">
                  {byDeck.get(d.slug)!.map((n) => <NoteItem key={n.id} n={n} reload={reload} href={`/learn/?deck=${d.slug}&s=${encodeURIComponent(n.slide_id)}`} />)}
                </ul>
              </div>
            ))}
          </div>
        </Section>
      )}
    </Page>
  );
}

function LearnRoute() {
  const params = useSearchParams();
  const slug = params.get("deck");
  const q = params.get("q");
  const { data: decks, error } = useApi<ImportedDeck[]>("/api/decks");

  if (!decks) return <Page>{error ? <Empty title="Could not load the decks">{error}</Empty> : <p role="status" className="text-muted-foreground">Loading…</p>}</Page>;
  const hit = decks.find((d) => (slug ? d.slug === slug : q ? String(d.question_id) === q : false));
  return hit ? <DeckFrame key={`${hit.slug}:${params.get("s") ?? ""}`} deck={hit} start={params.get("s")} /> : <Library decks={decks} />;
}

export default function LearnPage() {
  return <Suspense fallback={<Page><p role="status" className="text-muted-foreground">Loading…</p></Page>}><LearnRoute /></Suspense>;
}
