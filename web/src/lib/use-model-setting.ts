"use client";
import { useApi } from "./use-api";

/** The `model_*` setting, used only as the preselected button of a RunWith chooser. Never runs anything. */
export function useModelSetting(key: string): string | undefined {
  const { data } = useApi<Record<string, unknown>>("/api/settings");
  const v = data?.[key];
  return typeof v === "string" ? v : undefined;
}
