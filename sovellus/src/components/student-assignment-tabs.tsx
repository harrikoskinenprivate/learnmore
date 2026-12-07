import { AssignmentCards } from "@/components/assignment-cards";
import { AssignmentStateTabs } from "@/components/assignment-state-tabs";
import { teacherWorkLabel } from "@/lib/assignment-labels";
import { formatDeadline } from "@/lib/deadline";
import { nestTaskCards, type NestedTaskCard } from "@/lib/task-cards";
import type { TeacherWorkItem } from "@/lib/types";

function bySoonestDeadline(a: NestedTaskCard, b: NestedTaskCard): number {
  if (a.deadline && b.deadline) {
    const diff = a.deadline.getTime() - b.deadline.getTime();
    if (diff !== 0) {
      return diff;
    }
  } else if (a.deadline) {
    return -1;
  } else if (b.deadline) {
    return 1;
  }
  return a.createdAt.getTime() - b.createdAt.getTime();
}

function byLatestReturn(a: NestedTaskCard, b: NestedTaskCard): number {
  const diff = (b.returnedAt?.getTime() ?? 0) - (a.returnedAt?.getTime() ?? 0);
  if (diff !== 0) {
    return diff;
  }
  return b.createdAt.getTime() - a.createdAt.getTime();
}

function taskCards(studentId: string, items: TeacherWorkItem[]): NestedTaskCard[] {
  return nestTaskCards(
    items.map((item) => ({
      key: item.assignmentId,
      parentKey: item.parentAssignmentId,
      title: item.title,
      parentTitle: item.parentTitle,
      createdAt: item.createdAt,
      deadline: item.deadline,
      returnedAt: item.returnedAt,
      source: item,
    })),
    (item) => {
      const parts = [teacherWorkLabel(item.source)];
      if (item.deadline) {
        parts.push(`Määräaika ${formatDeadline(item.deadline)}`);
      }
      if (item.returnedAt) {
        parts.push(`Palautettu ${formatDeadline(item.returnedAt)}`);
      }
      return {
        meta: parts.join(" · "),
        href: `/oppilaat/${studentId}/tehtavat/${item.source.assignmentId}`,
        late: item.source.late && !item.source.returnedAt,
        open: !item.source.returnedAt,
      };
    },
  );
}

export function StudentAssignmentTabs({
  studentId,
  studentName,
  items,
}: {
  studentId: string;
  studentName: string;
  items: TeacherWorkItem[];
}) {
  const cards = taskCards(studentId, items);
  const open = cards.filter((item) => item.open).sort(bySoonestDeadline);
  const returned = cards.filter((item) => !item.open).sort(byLatestReturn);

  return (
    <AssignmentStateTabs
      ariaLabel={`${studentName}: tehtävät`}
      idPrefix={`${studentId}-`}
      initial="kesken"
      tabs={[
        {
          id: "kesken",
          label: "Kesken",
          panel: (
            <AssignmentCards empty="Ei kesken olevia tehtäviä." items={open} />
          ),
        },
        {
          id: "palautetut",
          label: "Palautetut",
          panel: (
            <AssignmentCards empty="Ei palautettuja tehtäviä." items={returned} />
          ),
        },
      ]}
    />
  );
}
