"use client";
import { toast } from "sonner";
import { RunWith } from "@/components/llm/run-with";
import { api, withModel } from "@/lib/api";
import { useModelSetting } from "@/lib/use-model-setting";
import type { CodeProblem } from "@/lib/types";

/** The next unbuilt problem on each track. Nothing is queued until a model is picked. */
export function BuildAhead({ next, reload }: { next: Record<"core" | "practical", CodeProblem[]>; reload: () => void }) {
  const pending = (["core", "practical"] as const)
    .map((t) => next[t][0])
    .filter((p): p is CodeProblem => !!p && (p.spec === "none" || p.spec === "failed"));
  const def = useModelSetting("model_code_gen");
  if (pending.length === 0) return null;
  const n = pending.length;
  const names = pending.map((p) => p.title).join(n === 2 ? " and " : ", ");
  return (
    <div className="mt-8 max-w-2xl">
      <p className="font-serif text-[1.25rem]">Build next {n} with…</p>
      <RunWith className="mt-3" task="code_spec_batch" defaultModel={def}
        disclose={n === 1 ? `Builds tests for ${names} before you open it.` : `Builds tests for the next problem on each track: ${names}.`}
        onRun={async (model) => {
          const r = await api<{ queued: number }>("/api/code/generate", {
            method: "POST",
            body: withModel(model, { slugs: pending.map((p) => p.slug), count: n, only_missing: true }),
          });
          toast.success(r.queued ? `Building tests for ${r.queued} problem${r.queued === 1 ? "" : "s"}` : "Already built");
          reload();
        }} />
    </div>
  );
}
