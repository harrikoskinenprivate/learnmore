import { withFeedback } from "@/lib/assignment-labels";

export type TaskCardFeedbackLine = {
  id: string;
  title: string;
  meta: string;
  late: boolean;
  depth: number;
};

export type NestedTaskCard = {
  id: string;
  title: string;
  meta: string;
  href: string;
  late: boolean;
  open: boolean;
  createdAt: Date;
  deadline: Date | null;
  returnedAt: Date | null;
  feedback: TaskCardFeedbackLine[];
};

type NestSource = {
  key: string;
  parentKey: string | null;
  title: string;
  parentTitle: string | null;
  createdAt: Date;
  deadline: Date | null;
  returnedAt: Date | null;
};

type NestPresentation = {
  meta: string;
  href: string;
  late: boolean;
  open: boolean;
};

export function nestTaskCards<T extends NestSource>(
  items: T[],
  present: (item: T) => NestPresentation,
): NestedTaskCard[] {
  const byKey = new Map(items.map((item) => [item.key, item]));
  const children = new Map<string, T[]>();
  for (const item of items) {
    if (!item.parentKey || !byKey.has(item.parentKey)) {
      continue;
    }
    const list = children.get(item.parentKey) ?? [];
    list.push(item);
    children.set(item.parentKey, list);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  function linesOf(key: string, depth: number): { line: TaskCardFeedbackLine; open: boolean }[] {
    const result: { line: TaskCardFeedbackLine; open: boolean }[] = [];
    for (const child of children.get(key) ?? []) {
      const view = present(child);
      result.push({
        line: {
          id: child.key,
          title: child.title,
          meta: view.meta,
          late: view.late,
          depth,
        },
        open: view.open,
      });
      result.push(...linesOf(child.key, depth + 1));
    }
    return result;
  }

  return items
    .filter((item) => !item.parentKey || !byKey.has(item.parentKey))
    .map((item) => {
      const view = present(item);
      const nested = linesOf(item.key, 0);
      const feedbackOpen = nested.some((entry) => entry.open);
      const orphan = item.parentKey !== null && !byKey.has(item.parentKey);
      let meta = view.meta;
      if (orphan) {
        meta = withFeedback(item.parentTitle, view.meta);
      } else if (!view.open && feedbackOpen) {
        meta = `${view.meta} · Palaute kesken`;
      }
      return {
        id: item.key,
        title: item.title,
        meta,
        href: view.href,
        late: view.late,
        open: view.open || feedbackOpen,
        createdAt: item.createdAt,
        deadline: item.deadline,
        returnedAt: item.returnedAt,
        feedback: nested.map((entry) => entry.line),
      };
    });
}
