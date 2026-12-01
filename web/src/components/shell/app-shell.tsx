"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { Logo } from "@/components/brand/logo";
import { cn } from "@/lib/utils";
import { useApi } from "@/lib/use-api";
import { useLimits, useLlmStatus } from "@/lib/llm-status";
import type { Health } from "@/lib/types";
import { fmtDate } from "@/lib/format";

/**
 * A running head, the way a paper has one: the name, then the pages, grouped by track. System design pages carry the
 * ochre rule when active, the coding page the blue one. Usage and Settings are shared.
 */
type Track = "design" | "code" | "lead" | null;
type NavItem = { href: string; label: string; track: Track };
const NAV: { group: string | null; track: Track; items: NavItem[] }[] = [
  { group: null, track: null, items: [{ href: "/", label: "Today", track: null }, { href: "/programs", label: "Programs", track: null }] },
  { group: "Design", track: "design", items: [
    { href: "/questions", label: "Questions", track: "design" },
    { href: "/learn", label: "Learn", track: "design" },
  ] },
  { group: "Code", track: "code", items: [{ href: "/code", label: "Problems", track: "code" }] },
  { group: "Lead", track: "lead", items: [{ href: "/behavioral", label: "Behavioral", track: "lead" }] },
];
const UTIL: NavItem[] = [{ href: "/usage", label: "Usage", track: null }, { href: "/settings", label: "Settings", track: null }];
const rule = (t: Track) => (t === "design" ? "bg-signal" : t === "code" ? "bg-code" : t === "lead" ? "bg-lead" : "bg-foreground");

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link href={item.href} aria-current={active ? "page" : undefined}
      className={cn("group relative flex shrink-0 items-center whitespace-nowrap h-14 px-2.5 text-[14px] font-medium transition-colors",
        active ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
      {item.label}
      <span aria-hidden className={cn("absolute inset-x-2.5 h-[3px] origin-left transition-transform duration-300",
        "bottom-0", rule(item.track), active ? "scale-x-100" : "scale-x-0 group-hover:scale-x-100 group-hover:opacity-40")} />
    </Link>
  );
}

/** Plan use per backend: the most-used window of each, ochre past 70% and red past 90%. Hidden when unknown. */
function PlanMeter() {
  const { data } = useLimits(120_000);
  const { availability } = useLlmStatus();
  if (!data) return null;
  const parts = (["claude", "codex", "grok"] as const).flatMap((id) => {
    const l = data.backends[id];
    if (!l || l.state === "unknown" || !l.windows.length || availability?.backends?.[id]?.state === "not_installed") return [];
    const top = l.windows.reduce((a, w) => (w.used > a.used ? w : a));
    const pct = Math.round(top.used * 100);
    const tip = `${LABEL[id]}: ` + l.windows.map((w) => `${w.name} ${Math.round(w.used * 100)}% used, resets ${w.resets_at ? fmtDate(w.resets_at) : "unknown"}`).join("; ");
    return [(
      <span key={id} title={tip} className="whitespace-nowrap">
        <span className="text-muted-foreground">{LABEL[id]} </span>
        <span className={cn("num font-medium", pct >= 90 ? "text-coral" : pct >= 70 ? "text-signal" : "text-foreground")}>{pct}%</span>
      </span>
    )];
  });
  if (!parts.length) return null;
  return <Link href="/usage" className="hidden items-center gap-3 text-[13px] lg:flex" aria-label="Plan use">{parts}</Link>;
}
const LABEL = { claude: "Claude", codex: "Codex", grok: "Grok" } as const;

function HealthBanner() {
  const { data } = useApi<Health>("/api/health", (h) => (h.claude_ok === null || h.whisper_loading ? 3000 : 60_000));
  if (!data) return null;
  const msgs: string[] = [];
  if (data.claude_ok === false) msgs.push(`Claude CLI problem: ${data.claude_error ?? "not available"}. Claude-model grading is paused until this is fixed (run \`claude\`, then /login). Grading with OpenRouter or Groq models still works.`);
  if (!data.ffmpeg_ok) msgs.push("ffmpeg not found. Run: brew install ffmpeg");
  if (data.whisper_error) msgs.push(`Speech model error: ${data.whisper_error}`);
  const info = !msgs.length && data.whisper_loading ? "Loading the speech model. The first run downloads about 1.5 GB." : null;
  if (!msgs.length && !info) return null;
  return (
    <div className="flex flex-col">
      {msgs.map((m) => (
        <div key={m} className="bg-coral px-5 py-2.5 text-[13px] font-medium text-white md:px-8 dark:text-ink">{m}</div>
      ))}
      {info && <div className="bg-signal px-5 py-2.5 text-[13px] font-medium text-signal-foreground md:px-8">{info}</div>}
    </div>
  );
}

interface DesktopApi { open_external(url: string): Promise<void>; save_text(name: string, text: string): Promise<boolean> }

/** WKWebView has no browser chrome, so give the desktop app Cmd/Ctrl+R to refresh. */
function useReloadShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "r") { e.preventDefault(); window.location.reload(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** In the desktop app (WKWebView) target=_blank does nothing, so route those clicks to the native shell. */
function useDesktopLinks() {
  useEffect(() => {
    const onClick = async (e: MouseEvent) => {
      const desktop = (window as unknown as { pywebview?: { api?: DesktopApi } }).pywebview?.api;
      const a = (e.target as Element | null)?.closest?.("a[target=_blank]") as HTMLAnchorElement | null;
      if (!desktop || !a) return;
      e.preventDefault();
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) { void desktop.open_external(url.href); return; }
      try {
        const r = await fetch(url.pathname + url.search);
        const name = url.pathname.split("/").pop() || "download.txt";
        await desktop.save_text(name === "export.md" ? `session-${url.pathname.split("/")[3]}.md` : name, await r.text());
      } catch { /* the toast layer is not worth a dependency here */ }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  useDesktopLinks();
  useReloadShortcut();
  const active = (href: string) => (href === "/" ? path === "/" || path.startsWith("/session") || path.startsWith("/report") : path.startsWith(href));
  return (
    <div className="flex h-full flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:bg-foreground focus:px-3 focus:py-2 focus:text-background">Skip to content</a>
      <header className="flex shrink-0 items-center gap-6 overflow-x-auto px-8">
        <Link href="/" aria-label="Lemma, today" className="mr-2 flex items-center gap-2">
          <Logo className="size-6" />
          <span className="font-serif text-[1.2rem] font-semibold tracking-tight">Lemma<span className="text-signal">.</span></span>
        </Link>
        <nav aria-label="Primary" className="flex items-center gap-5">
          {NAV.map(({ group, track, items }) => (
            <div key={group ?? "home"} className="flex items-center">
              {group && <span className={cn("mr-1 text-[14px] font-semibold", track === "design" ? "text-signal" : track === "lead" ? "text-lead" : "text-code")}>{group}</span>}
              {items.map((it) => <NavLink key={it.href} item={it} active={active(it.href)} />)}
            </div>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-4">
          <PlanMeter />
          <nav aria-label="Utility" className="flex items-center">{UTIL.map((it) => <NavLink key={it.href} item={it} active={active(it.href)} />)}</nav>
        </div>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <HealthBanner />
        <main id="main" className="min-h-0 flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}
