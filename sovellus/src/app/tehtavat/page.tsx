import { Suspense } from "react";
import Link from "next/link";

import { AppHeader } from "@/components/app-header";
import { ArchivedAssignmentList } from "@/components/archived-assignment-list";
import { AssignmentCards } from "@/components/assignment-cards";
import { AssignmentStateTabs } from "@/components/assignment-state-tabs";
import { studentTaskLabel, teacherWorkLabel } from "@/lib/assignment-labels";
import {
  listArchivedAssignments,
  listStudentAssignments,
  listTeacherDrafts,
  listTeacherWork,
} from "@/lib/assignments";
import { requireUser } from "@/lib/auth";
import { formatDeadline } from "@/lib/deadline";
import { nestTaskCards, type NestedTaskCard } from "@/lib/task-cards";
import type { StudentAssignmentListItem, TeacherDraftListItem, TeacherWorkItem } from "@/lib/types";

export const metadata = {
  title: "Tehtävät",
};

export default function AssignmentsPage() {
  return (
    <main className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 py-8">
      <Suspense fallback={<p className="text-muted">Ladataan…</p>}>
        <Assignments />
      </Suspense>
    </main>
  );
}

function studentCards(items: StudentAssignmentListItem[]): NestedTaskCard[] {
  return nestTaskCards(
    items.map((item) => ({
      key: item.id,
      parentKey: item.parentAssignmentId,
      title: item.title,
      parentTitle: item.parentTitle,
      createdAt: item.createdAt,
      deadline: item.deadline,
      returnedAt: item.returnedAt,
      source: item,
    })),
    (item) => ({
      meta: `${studentTaskLabel(item.source)}${item.deadline ? ` · Määräaika ${formatDeadline(item.deadline)}` : ""}`,
      href: `/tehtavat/${item.source.id}`,
      late: false,
      open: !item.source.returnedAt,
    }),
  );
}

function workCards(items: TeacherWorkItem[], includeStudent = true): NestedTaskCard[] {
  return nestTaskCards(
    items.map((item) => ({
      key: `${item.studentId}:${item.assignmentId}`,
      parentKey: item.parentAssignmentId ? `${item.studentId}:${item.parentAssignmentId}` : null,
      title: item.title,
      parentTitle: item.parentTitle,
      createdAt: item.createdAt,
      deadline: item.deadline,
      returnedAt: item.returnedAt,
      source: item,
    })),
    (item) => {
      const deadline = item.deadline ? ` · Määräaika ${formatDeadline(item.deadline)}` : "";
      const who = includeStudent ? `${item.source.studentName} · ` : "";
      return {
        meta: `${who}${teacherWorkLabel(item.source)}${deadline}`,
        href: `/tehtavat/${item.source.assignmentId}`,
        late: false,
        open: !item.source.reviewedAt,
      };
    },
  );
}

function draftCards(items: TeacherDraftListItem[]): NestedTaskCard[] {
  return nestTaskCards(
    items.map((item) => ({
      key: item.id,
      parentKey: item.parentAssignmentId,
      title: item.title,
      parentTitle: item.parentTitle,
      createdAt: item.createdAt,
      deadline: item.deadline,
      returnedAt: null,
    })),
    (item) => ({
      meta: item.deadline ? `Määräaika ${formatDeadline(item.deadline)}` : "Ei määräaikaa",
      href: `/tehtavat/${item.key}`,
      late: false,
      open: true,
    }),
  );
}

async function Assignments() {
  const user = await requireUser();

  if (user.role === "student") {
    const [items, archived] = await Promise.all([
      listStudentAssignments(),
      listArchivedAssignments(),
    ]);
    const cards = studentCards(items);
    const open = cards.filter((item) => item.open);
    const done = cards.filter((item) => !item.open);
    return (
      <div className="grid gap-8">
        <AppHeader user={user} />
        <h1 className="text-2xl font-semibold tracking-tight">Tehtävät</h1>
        <AssignmentStateTabs
          initial="aktiiviset"
          tabs={[
            {
              id: "aktiiviset",
              label: "Aktiiviset",
              panel: (
                <>
                  <section className="grid gap-4">
                    <h2 className="text-xl font-semibold">Kesken</h2>
                    <AssignmentCards empty="Ei kesken olevia tehtäviä." items={open} />
                  </section>
                  <section className="grid gap-4">
                    <h2 className="text-xl font-semibold">Tehdyt</h2>
                    <AssignmentCards empty="Ei palautettuja tehtäviä." items={done} />
                  </section>
                </>
              ),
            },
            {
              id: "arkistoidut",
              label: "Arkistoidut",
              panel: (
                <ArchivedAssignmentList items={archived.items} nextCursor={archived.nextCursor} />
              ),
            },
          ]}
        />
      </div>
    );
  }

  const [drafts, work, archived] = await Promise.all([
    listTeacherDrafts(),
    listTeacherWork(),
    listArchivedAssignments(),
  ]);
  const workView = workCards(work);
  const open = workView.filter((item) => item.open);
  const done = workView.filter((item) => !item.open);
  const byStudent = new Map<string, { id: string; name: string; items: TeacherWorkItem[] }>();
  for (const item of work) {
    const group = byStudent.get(item.studentId) ?? {
      id: item.studentId,
      name: item.studentName,
      items: [],
    };
    group.items.push(item);
    byStudent.set(item.studentId, group);
  }
  const groups = [...byStudent.values()].sort((a, b) => a.name.localeCompare(b.name, "fi"));

  return (
    <div className="grid gap-8">
      <AppHeader user={user} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Tehtävät</h1>
        <Link
          href="/tehtavat/uusi"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-pine text-2xl leading-none text-white hover:bg-pine-dark"
        >
          <span className="sr-only">Uusi tehtävä</span>
          <span aria-hidden="true">+</span>
        </Link>
      </div>
      <AssignmentStateTabs
        initial="aktiiviset"
        tabs={[
          {
            id: "luonnokset",
            label: "Luonnokset",
            panel: (
              <AssignmentCards empty="Ei luonnoksia." items={draftCards(drafts)} />
            ),
          },
          {
            id: "aktiiviset",
            label: "Aktiiviset",
            panel: (
              <>
                <section className="grid gap-4">
                  <h2 className="text-xl font-semibold">Kesken</h2>
                  <AssignmentCards empty="Ei kesken olevia tehtäviä." items={open} />
                </section>
                <section className="grid gap-4">
                  <h2 className="text-xl font-semibold">Tehdyt</h2>
                  <AssignmentCards empty="Ei tarkistettuja tehtäviä." items={done} />
                </section>
                <section className="grid gap-4">
                  <h2 className="text-xl font-semibold">Oppilaittain</h2>
                  {groups.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-line bg-card p-6 text-muted">
                      Ei julkaistuja tehtäviä.
                    </p>
                  ) : (
                    groups.map((group) => (
                      <div key={group.id} className="grid gap-3">
                        <h3 className="text-lg font-semibold">{group.name}</h3>
                        <AssignmentCards empty="Ei tehtäviä." items={workCards(group.items, false)} />
                      </div>
                    ))
                  )}
                </section>
              </>
            ),
          },
          {
            id: "arkistoidut",
            label: "Arkistoidut",
            panel: (
              <ArchivedAssignmentList items={archived.items} nextCursor={archived.nextCursor} />
            ),
          },
        ]}
      />
    </div>
  );
}
