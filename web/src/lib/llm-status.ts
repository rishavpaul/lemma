"use client";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

export type BackendState = "ready" | "not_installed" | "not_signed_in" | "no_key" | "error";
export interface LimitWindow { name: string; used: number; resets_at: number | null; as_of: number }
export interface Limits { windows: LimitWindow[]; headroom: number | null; state: "ok" | "low" | "exhausted" | "unknown"; note: string }
export interface Backend { state: BackendState; detail: string; version: string | null; cost: "subscription" | "metered"; models: string[]; limits?: Limits }
export interface Recommendation { task: string; model: string; backend: string; reason: string }
export interface Availability { checked_at: number; ttl_s: number; backends: Record<string, Backend> }

// Shared across components: one in-flight request, one cached answer. `null` = unknown (404/500/offline).
let cache: Availability | null = null;
let inflight: Promise<Availability | null> | null = null;
let failed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

async function load(refresh: boolean): Promise<Availability | null> {
  if (inflight) return inflight;
  inflight = api<Availability>(`/api/llm/availability?refresh=${refresh ? 1 : 0}`)
    .then((d) => { cache = d?.backends ? d : null; failed = !cache; return cache; })
    .catch(() => { failed = true; return cache; })
    .finally(() => { inflight = null; notify(); });
  notify();
  return inflight;
}

/** Backend availability (no model call). `availability` is null while loading or when the API is missing (`unknown`). */
export function useLlmStatus() {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    if (!cache && !inflight && !failed) void load(false);
    return () => { listeners.delete(l); };
  }, []);
  const refresh = useCallback(() => { recs.clear(); return load(true); }, []);
  return { availability: cache, loading: !!inflight, unknown: failed && !cache, refresh };
}

/** Which setting value a model of a backend is stored as. */
export function modelValue(backend: string, model: string): string {
  return backend === "claude" ? model : `${backend}:${model}`;
}
export function backendOf(value: string): string {
  const i = value.indexOf(":");
  return i > 0 ? value.slice(0, i) : "claude";
}

// Recommendation per task, cached ~60 s. `null` = unavailable (404/offline): callers fall back to old behavior.
const recs = new Map<string, { at: number; rec: Recommendation | null }>();
const REC_TTL = 60_000;

export function useLlmRecommend(task: string): Recommendation | null {
  const [rec, setRec] = useState<Recommendation | null>(null);
  useEffect(() => {
    let live = true;
    const hit = recs.get(task);
    if (hit && Date.now() - hit.at < REC_TTL) {
      const t = setTimeout(() => live && setRec(hit.rec), 0);
      return () => { live = false; clearTimeout(t); };
    }
    api<Recommendation>(`/api/llm/recommend?task=${encodeURIComponent(task)}`)
      .then((d) => (d?.model ? d : null), () => null)
      .then((d) => { recs.set(task, { at: Date.now(), rec: d }); if (live) setRec(d); });
    return () => { live = false; };
  }, [task]);
  return rec;
}

export interface LimitsResponse { as_of: number; backends: Record<string, Limits> }

/** Plan limits for every backend (no model call). `refresh()` re-reads Codex and Grok for free. `data` is null when the API is missing. */
export function useLimits(pollMs = 0) {
  const [data, setData] = useState<LimitsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    try {
      const d = await api<LimitsResponse>(`/api/llm/limits?refresh=${refresh ? 1 : 0}`);
      setData(d?.backends ? d : null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setLoading(false); }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(false), 0);
    const iv = pollMs ? setInterval(() => void load(false), pollMs) : null;
    return () => { clearTimeout(t); if (iv) clearInterval(iv); };
  }, [load, pollMs]);
  const refresh = useCallback(() => load(true), [load]);
  return { data, error, loading, refresh };
}
