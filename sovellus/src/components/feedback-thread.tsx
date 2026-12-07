import Link from "next/link";

import { AssignmentMaterials } from "@/components/assignment-materials";
import { DraftForm } from "@/components/draft-form";
import { ResponseForm } from "@/components/response-form";
import { ResponseDocumentLink, ResponseView } from "@/components/response-view";
import { ReviewReturnForm } from "@/components/review-return-form";
import { formatDeadline } from "@/lib/deadline";
import type { FeedbackBlock } from "@/lib/types";

export function FeedbackThread({
  items,
  viewer,
  studentId,
  heading = "Palaute",
}: {
  items: FeedbackBlock[];
  viewer: "teacher" | "student";
  studentId?: string;
  heading?: string | null;
}) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div className="mt-4 grid gap-3 border-t border-line pt-4">
      {heading ? <h3 className="text-lg font-semibold">{heading}</h3> : null}
      {items.map((item) => (
        <FeedbackBlockView
          key={item.id}
          item={item}
          depth={0}
          viewer={viewer}
          studentId={studentId}
        />
      ))}
    </div>
  );
}

function FeedbackBlockView({
  item,
  depth,
  viewer,
  studentId,
}: {
  item: FeedbackBlock;
  depth: number;
  viewer: "teacher" | "student";
  studentId?: string;
}) {
  const indent = depth === 0 ? "" : depth === 1 ? "ml-4" : "ml-8";
  const late = item.late && !item.returnedAt;

  return (
    <section
      className={
        late
          ? `${indent} grid gap-3 rounded-lg border border-danger bg-danger-bg p-4`
          : `${indent} grid gap-3 rounded-lg border border-line bg-card p-4`
      }
    >
      <div>
        <p className="text-sm text-muted">{depth > 0 ? "Jatkopalaute" : "Palaute"}</p>
        <p className="text-lg font-semibold">{item.title}</p>
        <p className={late ? "text-sm font-medium text-danger" : "text-sm text-muted"}>
          {feedbackMeta(item)}
        </p>
      </div>
      <AssignmentMaterials
        instructions={item.instructions}
        media={item.media}
        links={item.links}
        taskPdf={item.taskPdf}
      />
      {item.status === "draft" ? (
        <Link href={`/tehtavat/${item.id}`} className="text-pine underline">
          Muokkaa luonnosta
        </Link>
      ) : null}
      {viewer === "teacher" && item.status === "published" && !item.returnedAt ? (
        <p className="text-muted">Ei vielä palautusta.</p>
      ) : null}
      {item.returnedAt && item.responseKind && item.response ? (
        <ResponseView
          kind={item.responseKind}
          attachment={item.attachmentKind}
          response={item.response}
        />
      ) : null}
      {item.returnedAt && !item.responseKind ? (
        <>
          <ol className="grid list-decimal gap-2 pl-5">
            {item.questions.map((question) => (
              <li key={question.id}>
                <p>{question.prompt}</p>
                <p className="whitespace-pre-wrap text-muted">
                  {question.answer.trim() || "Tyhjä vastaus"}
                </p>
              </li>
            ))}
          </ol>
          {item.response?.document ? (
            <ResponseDocumentLink document={item.response.document} />
          ) : null}
        </>
      ) : null}
      {viewer === "student" && !item.returnedAt && !item.archivedAt && item.responseKind ? (
        <ResponseForm
          assignmentId={item.id}
          kind={item.responseKind}
          attachment={item.attachmentKind}
          initialBody={item.response?.body ?? ""}
          initialMedia={item.response?.media ?? null}
          initialDocument={item.response?.document ?? null}
          initialFiles={item.response?.files ?? []}
          freeFiles={item.freeFiles}
        />
      ) : null}
      {viewer === "student" && !item.returnedAt && !item.archivedAt && !item.responseKind ? (
        <DraftForm
          assignmentId={item.id}
          questions={item.questions}
          initialDocument={item.response?.document ?? null}
        />
      ) : null}
      {viewer === "student" && item.archivedAt && !item.returnedAt ? (
        <p className="text-muted">Tehtävä on arkistoitu, eikä siihen voi enää vastata.</p>
      ) : null}
      {viewer === "teacher" && item.returnedAt && studentId ? (
        <div className="flex flex-wrap items-center gap-3">
          {!item.reviewedAt ? (
            <ReviewReturnForm assignmentId={item.id} studentId={studentId} />
          ) : null}
          <Link
            href={`/tehtavat/uusi?palautteena=${item.id}&oppilas=${studentId}`}
            className="inline-flex h-11 items-center rounded-md border border-pine px-4 text-base font-medium text-pine hover:bg-pine hover:text-white"
          >
            Anna palaute
          </Link>
        </div>
      ) : null}
      {item.children.map((child) => (
        <FeedbackBlockView
          key={child.id}
          item={child}
          depth={depth + 1}
          viewer={viewer}
          studentId={studentId}
        />
      ))}
    </section>
  );
}

function feedbackMeta(item: FeedbackBlock): string {
  const parts: string[] = [];
  if (item.status === "draft") {
    parts.push("Luonnos");
  } else if (item.archivedAt) {
    parts.push("Arkistoitu");
  } else if (item.returnedAt) {
    parts.push(item.reviewedAt ? "Tarkistettu" : item.late ? "Palautettu myöhässä" : "Palautettu");
  } else if (item.late) {
    parts.push("Myöhässä");
  } else {
    parts.push("Kesken");
  }
  if (item.deadline) {
    parts.push(`Määräaika ${formatDeadline(item.deadline)}`);
  }
  return parts.join(" · ");
}
