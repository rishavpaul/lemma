"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { useLlmStatus } from "@/lib/llm-status";

export interface ProviderStatus { label: string; configured: boolean; hint: string; keys_url: string; from_env: boolean }
export type Providers = Record<string, ProviderStatus>;
interface ModelInfo { id: string; name: string; free: boolean; context: number | null; price: number | null }

export const CLAUDE_MODELS = ["opus", "sonnet", "fable", "haiku"];
const CUSTOM = "__custom__";
const field = "h-9 rounded-[3px] bg-card px-3 text-[14px] outline-none focus-visible:outline-2 focus-visible:outline-ring";

export function splitModel(v: string): { provider: string; model: string } {
  const i = v.indexOf(":");
  const p = i > 0 ? v.slice(0, i) : "";
  return p === "openrouter" || p === "groq" || p === "codex" || p === "grok" ? { provider: p, model: v.slice(i + 1) } : { provider: "claude", model: v };
}

const CLI_LABEL: Record<string, string> = { codex: "Codex", grok: "Grok" };
const CLI_HINT: Record<string, string> = { not_installed: "not installed", not_signed_in: "not signed in", error: "not working", no_key: "not signed in" };

const fmtModel = (m: ModelInfo) =>
  `${m.id}${m.free ? " (free)" : m.price != null ? ` ($${m.price.toFixed(2)}/M)` : ""}`;

/** Provider + model chooser. `value` is "opus" | "openrouter:vendor/model" | "groq:model" | "codex:model" | "grok:model" (| "default" when allowDefault). */
export function ModelPicker({ value, onChange, providers, allowDefault, compact }: {
  value: string; onChange: (v: string) => void; providers: Providers | null; allowDefault?: boolean; compact?: boolean;
}) {
  const isDefault = allowDefault && value === "default";
  const { provider, model } = isDefault ? { provider: "default", model: "" } : splitModel(value);
  const cli = provider === "codex" || provider === "grok";
  const hostedOnly = provider === "openrouter" || provider === "groq";
  const { availability } = useLlmStatus();
  const be = cli ? availability?.backends?.[provider] : undefined;
  const list0 = useApi<ModelInfo[]>(hostedOnly ? `/api/providers/${provider}/models` : null);
  const list = cli
    ? { data: be?.models?.length ? be.models.map((id) => ({ id, name: id, free: false, context: null, price: null })) : null, error: null as string | null }
    : list0;
  const hosted = hostedOnly || cli;
  const [custom, setCustom] = useState(false);
  const cls = compact ? "h-8 rounded-[3px] bg-muted px-2 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-ring" : field;

  const known = list.data?.some((m) => m.id === model);
  const showCustom = hosted && (custom || (!!list.data && !!model && !known) || (!!list.error && !list.data) || (cli && !list.data));

  function pickProvider(p: string) {
    setCustom(false);
    if (p === "default") onChange("default");
    else if (p === "claude") onChange("sonnet");
    else onChange(`${p}:`);
  }
  const unconfigured = hostedOnly && providers && !providers[provider]?.configured;

  return (
    <div className={compact ? "flex flex-wrap items-center gap-2" : "space-y-2"}>
      <div className={compact ? "contents" : "flex gap-2"}>
        <select className={cls + (compact ? "" : " w-36 shrink-0")} value={provider} onChange={(e) => pickProvider(e.target.value)} aria-label="Provider">
          {allowDefault && <option value="default">Default models</option>}
          <option value="claude">Claude</option>
          {Object.entries(providers ?? { openrouter: { label: "OpenRouter" }, groq: { label: "Groq" } }).filter(([k]) => !CLI_LABEL[k]).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
          <option value="codex">Codex</option>
          <option value="grok">Grok</option>
        </select>
        {provider === "claude" && (
          <select className={cls + (compact ? "" : " min-w-0 flex-1")} value={model} onChange={(e) => onChange(e.target.value)} aria-label="Model">
            {CLAUDE_MODELS.map((m) => <option key={m}>{m}</option>)}
          </select>
        )}
        {hosted && !showCustom && (
          <select className={cls + (compact ? " max-w-64" : " min-w-0 flex-1")} value={known ? model : ""} aria-label="Model" disabled={!list.data}
            onChange={(e) => e.target.value === CUSTOM ? setCustom(true) : onChange(`${provider}:${e.target.value}`)}>
            {!list.data && <option value="">Loading models…</option>}
            {list.data && !known && <option value="">Choose a model…</option>}
            {list.data?.map((m) => <option key={m.id} value={m.id}>{fmtModel(m)}</option>)}
            {list.data && <option value={CUSTOM}>Other (type an id)…</option>}
          </select>
        )}
        {showCustom && (
          <input className={cls + (compact ? " w-56" : " min-w-0 flex-1")} value={model} placeholder="model id" aria-label="Model id"
            onChange={(e) => onChange(`${provider}:${e.target.value.trim()}`)} />
        )}
      </div>
      {unconfigured && <p className="text-xs text-signal">No {providers![provider].label} key yet. Add one in Settings, or grading with this model will fail.</p>}
      {cli && availability && be && be.state !== "ready" && <p className="text-xs text-muted-foreground">{CLI_LABEL[provider]} is {CLI_HINT[be.state] ?? "not ready"}{be.detail ? ` (${be.detail})` : ""}. Grading with this model will fail until it is set up.</p>}
      {hostedOnly && list.error && !list.data && <p className="text-xs text-muted-foreground">Could not load the model list ({list.error}). Type a model id instead.</p>}
    </div>
  );
}

export function useProviders() {
  return useApi<Providers>("/api/providers");
}

export async function saveKey(name: string, key: string): Promise<Providers> {
  return api<Providers>(`/api/providers/${name}/key`, { method: "PUT", body: { key } });
}
export async function removeKey(name: string): Promise<Providers> {
  return api<Providers>(`/api/providers/${name}/key`, { method: "DELETE" });
}
