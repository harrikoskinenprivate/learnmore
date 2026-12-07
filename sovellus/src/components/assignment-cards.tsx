import Link from "next/link";

export function AssignmentCards({
  items,
  empty,
}: {
  items: {
    id: string;
    title: string;
    meta: string;
    href?: string;
    late?: boolean;
    feedback?: { id: string; title: string; meta: string; late?: boolean; depth: number }[];
  }[];
  empty: string;
}) {
  if (items.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-line bg-card p-6 text-muted">
        {empty}
      </p>
    );
  }

  return (
    <ul className="grid gap-3">
      {items.map((item) => (
        <li
          key={item.id}
          className={
            item.late
              ? "rounded-lg border border-danger bg-danger-bg p-4"
              : "rounded-lg border border-line bg-card p-4"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-lg font-medium">{item.title}</p>
              <p className={item.late ? "text-sm font-medium text-danger" : "text-sm text-muted"}>
                {item.meta}
              </p>
            </div>
            <Link
              href={item.href ?? `/tehtavat/${item.id}`}
              className="inline-flex h-11 items-center rounded-md bg-pine px-4 text-base font-medium text-white hover:bg-pine-dark"
            >
              Avaa
            </Link>
          </div>
          {item.feedback && item.feedback.length > 0 ? (
            <ul className="mt-3 grid gap-2 border-t border-line pt-3">
              {item.feedback.map((feedback) => (
                <li
                  key={feedback.id}
                  className={feedback.depth > 1 ? "pl-8" : feedback.depth === 1 ? "pl-4" : undefined}
                >
                  <p className={feedback.late ? "font-medium text-danger" : "font-medium"}>
                    {feedback.depth > 0 ? "Jatkopalaute" : "Palaute"}: {feedback.title}
                  </p>
                  <p
                    className={
                      feedback.late ? "text-sm font-medium text-danger" : "text-sm text-muted"
                    }
                  >
                    {feedback.meta}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function formatFiDate(value: Date): string {
  return new Intl.DateTimeFormat("fi-FI", { dateStyle: "medium" }).format(value);
}
