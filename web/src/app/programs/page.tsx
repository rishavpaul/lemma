"use client";
import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Empty, Page, PageHeader } from "@/components/shell/page-header";
import { useFocus, usePrograms } from "@/lib/programs";
import { Today } from "@/components/programs/today";
import { ProgramIndex } from "@/components/programs/program-index";
import { ProgramDetail } from "@/components/programs/program-detail";
import { NewProgram } from "@/components/programs/new-program";

function ProgramsView() {
  const all = usePrograms();
  const router = useRouter();
  const sel = Number(useSearchParams().get("id")) || null;
  const [focus, setFocus] = useFocus();
  const reload = all.reload;
  const openProgram = (id: number | null) => router.push(id ? `/programs/?id=${id}` : "/programs/");
  const current = sel && all.data ? all.data.find((p) => p.id === sel) : null;

  return (
    <Page>
      <PageHeader title="Programs" subtitle="A finite set of coding problems, design questions and behavioral questions for one goal, such as a company's practical round."
        actions={
          <NewProgram onCreated={(id) => { reload(); openProgram(id); }} />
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
