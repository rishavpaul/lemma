"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Empty, Page, PageHeader } from "@/components/shell/page-header";
import { api } from "@/lib/api";
import { useFocus, usePrograms } from "@/lib/programs";
import { Today } from "@/components/programs/today";
import { ProgramIndex } from "@/components/programs/program-index";
import { ProgramDetail } from "@/components/programs/program-detail";
import { field } from "@/components/programs/shared";

function ProgramsView() {
  const all = usePrograms();
  const router = useRouter();
  const sel = Number(useSearchParams().get("id")) || null;
  const [focus, setFocus] = useFocus();
  const [open, setOpen] = useState(false), [name, setName] = useState("");
  const reload = all.reload;
  const openProgram = (id: number | null) => router.push(id ? `/programs/?id=${id}` : "/programs/");
  const current = sel && all.data ? all.data.find((p) => p.id === sel) : null;

  async function create() {
    try { const r = await api<{ id: number }>("/api/programs", { method: "POST", body: { name } }); setName(""); setOpen(false); reload(); openProgram(r.id); }
    catch (e) { toast.error((e as Error).message); }
  }

  return (
    <Page>
      <PageHeader title="Programs" subtitle="A finite set of coding problems, design questions and behavioral questions for one goal, such as a company's practical round."
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button variant="outline"><Plus />New program</Button>} />
            <DialogContent className="sm:max-w-md">
              <DialogHeader><DialogTitle>New program</DialogTitle></DialogHeader>
              <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) void create(); }} placeholder="Name it, such as Practical round prep" aria-label="Program name" className={field} />
              <Button disabled={!name.trim()} onClick={create}>Create</Button>
            </DialogContent>
          </Dialog>
        } />
      {all.error ? (
        <Empty title="Could not load programs"><Button variant="outline" onClick={reload}>Try again</Button></Empty>
      ) : !all.data ? <Skeleton className="h-64 w-full" /> : sel ? (
        current ? <ProgramDetail p={current} reload={reload} onBack={() => openProgram(null)} onDeleted={() => openProgram(null)} />
          : <Empty title="Program not found"><Button variant="outline" onClick={() => openProgram(null)}>All programs</Button></Empty>
      ) : all.data.length === 0 ? (
        <Empty title="No programs yet">Create one here, or bookmark a problem on the Code page or a question on the Questions page to start one.</Empty>
      ) : (
        <div className="space-y-10">
          <div><h2 className="mb-3 px-1 font-serif text-[1.5rem] font-medium">Today</h2><Today programs={all.data} reload={reload} onOpen={openProgram} /></div>
          <div><h2 className="mb-3 px-1 font-serif text-[1.5rem] font-medium">All programs</h2><ProgramIndex programs={all.data} onOpen={openProgram} onFocus={setFocus} focus={focus} /></div>
        </div>
      )}
    </Page>
  );
}

/** Finite sets of problems and questions you chose, each with its own progress. */
export default function ProgramsPage() {
  return <Suspense fallback={<Page><Skeleton className="h-64 w-full" /></Page>}><ProgramsView /></Suspense>;
}
