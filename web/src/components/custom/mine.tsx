import { cn } from "@/lib/utils";

/** Marks an item the user wrote themselves. Plain italic text, set into the line, never a pill. */
export function Mine({ className }: { className?: string }) {
  return <span title="Your own" className={cn("font-serif text-[0.95rem] italic text-muted-foreground", className)}>Mine</span>;
}

export const HIDE_NOTE = "A question you have already answered is hidden from the lists, not erased, so your past sessions and reports stay intact.";

/** Message for a failed edit or delete, in words a person can act on. */
export function customError(e: unknown): string {
  const s = (e as { status?: number }).status, m = (e as Error).message;
  if (s === 404) return "That item no longer exists, or this version of Lemma cannot edit your own items yet. Restart the app to update it.";
  if (s === 409) return m || "Only your own items can be changed.";
  if (s === 400 || s === 422) return m || "Check the fields and try again.";
  return m || "Something went wrong.";
}
