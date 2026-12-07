import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { notFound } from "next/navigation";

import { requireTeacher, requireUser } from "@/lib/auth";
import { studentTaskLabel, withFeedback } from "@/lib/assignment-labels";
import { formatDeadline, isLate, parseDeadlineInput } from "@/lib/deadline";
import {
  attachMedia,
  listAssignmentMedia,
  MediaError,
  replaceDraftInstructionVideo,
  replaceDraftTaskPdf,
  validateIntroVideo,
  validateTaskPdf,
} from "@/lib/media";
import { db } from "@/lib/db";
import {
  answers,
  assignmentLinks,
  assignmentMedia,
  assignmentQuestions,
  assignmentResponses,
  assignmentStudents,
  assignments,
  users,
} from "@/lib/db/schema";
import type {
  ArchivedAssignmentPage,
  ArchiveCursor,
  AssignmentLinkItem,
  AssignmentMediaItem,
  FeedbackBlock,
  FormState,
  ResponseDocument,
  MediaKind,
  ResponseKind,
  StoredResponse,
  StudentAssignmentDetail,
  StudentAssignmentListItem,
  TeacherAssignmentDetail,
  TeacherDraftListItem,
  TeacherWorkItem,
} from "@/lib/types";
import { ARCHIVE_PAGE_SIZE } from "@/lib/types";
import { isUuid, validateAnswer, validateTitle } from "@/lib/validation";

const parentAssignment = alias(assignments, "parent_assignment");
const responseDocument = alias(assignmentMedia, "response_document");

function asAttachment(value: MediaKind | "file" | null): MediaKind | null {
  if (value === "image" || value === "video" || value === "audio") {
    return value;
  }
  return null;
}

function readyMedia(row: {
  mediaId: string | null;
  kind: MediaKind | "file" | null;
  mime: string | null;
  status: "pending" | "ready" | null;
} | undefined): AssignmentMediaItem | null {
  if (!row?.mediaId || row.status !== "ready" || !row.kind || !row.mime || row.kind === "file") {
    return null;
  }
  return { id: row.mediaId, kind: row.kind, mime: row.mime };
}

function readyDocument(
  row:
    | {
        documentId: string | null;
        documentName: string | null;
        documentMime: string | null;
        documentStatus: "pending" | "ready" | null;
      }
    | undefined,
): ResponseDocument | null {
  if (!row?.documentId || row.documentStatus !== "ready" || !row.documentMime) {
    return null;
  }
  return {
    id: row.documentId,
    name: row.documentName || "tiedosto",
    mime: row.documentMime,
  };
}

async function listResponseFiles(assignmentId: string): Promise<Map<string, ResponseDocument[]>> {
  const rows = await db
    .select({
      id: assignmentMedia.id,
      studentId: assignmentMedia.studentId,
      name: assignmentMedia.fileName,
      mime: assignmentMedia.mime,
    })
    .from(assignmentMedia)
    .where(
      and(
        eq(assignmentMedia.assignmentId, assignmentId),
        eq(assignmentMedia.kind, "file"),
        eq(assignmentMedia.status, "ready"),
        isNotNull(assignmentMedia.studentId),
      ),
    )
    .orderBy(asc(assignmentMedia.createdAt));
  const files = new Map<string, ResponseDocument[]>();
  for (const row of rows) {
    if (!row.studentId) {
      continue;
    }
    const list = files.get(row.studentId) ?? [];
    list.push({ id: row.id, name: row.name || "tiedosto", mime: row.mime });
    files.set(row.studentId, list);
  }
  return files;
}

async function loadTaskPdf(taskPdfId: string | null): Promise<ResponseDocument | null> {
  if (!taskPdfId) {
    return null;
  }
  const rows = await db
    .select({
      id: assignmentMedia.id,
      name: assignmentMedia.fileName,
      mime: assignmentMedia.mime,
      status: assignmentMedia.status,
    })
    .from(assignmentMedia)
    .where(eq(assignmentMedia.id, taskPdfId))
    .limit(1);
  const row = rows[0];
  if (!row || row.status !== "ready" || row.mime !== "application/pdf") {
    return null;
  }
  return { id: row.id, name: row.name || "tehtava.pdf", mime: row.mime };
}

export async function listTeacherDrafts(): Promise<TeacherDraftListItem[]> {
  await requireTeacher();

  return db
    .select({
      id: assignments.id,
      title: assignments.title,
      createdAt: assignments.createdAt,
      deadline: assignments.deadline,
      parentAssignmentId: assignments.parentAssignmentId,
      parentTitle: parentAssignment.title,
    })
    .from(assignments)
    .leftJoin(parentAssignment, eq(parentAssignment.id, assignments.parentAssignmentId))
    .where(eq(assignments.status, "draft"))
    .orderBy(asc(assignments.createdAt));
}

export async function listTeacherWork(): Promise<TeacherWorkItem[]> {
  await requireTeacher();
  const now = new Date();

  const rows = await db
    .select({
      assignmentId: assignments.id,
      title: assignments.title,
      createdAt: assignments.createdAt,
      deadline: assignments.deadline,
      studentId: users.id,
      studentName: users.name,
      returnedAt: assignmentStudents.returnedAt,
      reviewedAt: assignmentStudents.reviewedAt,
      parentAssignmentId: assignments.parentAssignmentId,
      parentTitle: parentAssignment.title,
    })
    .from(assignmentStudents)
    .innerJoin(assignments, eq(assignments.id, assignmentStudents.assignmentId))
    .innerJoin(users, eq(users.id, assignmentStudents.studentId))
    .leftJoin(parentAssignment, eq(parentAssignment.id, assignments.parentAssignmentId))
    .where(and(eq(assignments.status, "published"), isNull(assignments.archivedAt)))
    .orderBy(asc(assignments.createdAt), asc(users.name));

  return rows.map((row) => ({
    ...row,
    late: isLate(row.deadline, row.returnedAt, now),
  }));
}

export async function listTeacherAssignmentsForStudent(
  studentId: string,
): Promise<TeacherWorkItem[]> {
  await requireTeacher();
  if (!isUuid(studentId)) {
    notFound();
  }

  const now = new Date();
  const rows = await db
    .select({
      assignmentId: assignments.id,
      title: assignments.title,
      createdAt: assignments.createdAt,
      deadline: assignments.deadline,
      studentId: users.id,
      studentName: users.name,
      returnedAt: assignmentStudents.returnedAt,
      reviewedAt: assignmentStudents.reviewedAt,
      parentAssignmentId: assignments.parentAssignmentId,
      parentTitle: parentAssignment.title,
    })
    .from(assignmentStudents)
    .innerJoin(assignments, eq(assignments.id, assignmentStudents.assignmentId))
    .innerJoin(users, eq(users.id, assignmentStudents.studentId))
    .leftJoin(parentAssignment, eq(parentAssignment.id, assignments.parentAssignmentId))
    .where(
      and(
        eq(assignmentStudents.studentId, studentId),
        eq(assignments.status, "published"),
        isNull(assignments.archivedAt),
      ),
    );

  return rows.map((row) => ({
    ...row,
    late: isLate(row.deadline, row.returnedAt, now),
  }));
}

export async function listStudentAssignments(): Promise<StudentAssignmentListItem[]> {
  const user = await requireUser();
  if (user.role !== "student") {
    notFound();
  }

  const now = new Date();
  const rows = await db
    .select({
      id: assignments.id,
      title: assignments.title,
      createdAt: assignments.createdAt,
      deadline: assignments.deadline,
      returnedAt: assignmentStudents.returnedAt,
      reviewedAt: assignmentStudents.reviewedAt,
      parentAssignmentId: assignments.parentAssignmentId,
      parentTitle: parentAssignment.title,
    })
    .from(assignmentStudents)
    .innerJoin(assignments, eq(assignments.id, assignmentStudents.assignmentId))
    .leftJoin(parentAssignment, eq(parentAssignment.id, assignments.parentAssignmentId))
    .where(
      and(
        eq(assignmentStudents.studentId, user.id),
        eq(assignments.status, "published"),
        isNull(assignments.archivedAt),
      ),
    )
    .orderBy(asc(assignments.createdAt));

  const [drafts, responses] = await Promise.all([
    db
      .select({
        assignmentId: answers.assignmentId,
        body: answers.body,
      })
      .from(answers)
      .where(eq(answers.studentId, user.id)),
    db
      .select({
        assignmentId: assignmentResponses.assignmentId,
        body: assignmentResponses.body,
        status: assignmentMedia.status,
        documentStatus: responseDocument.status,
      })
      .from(assignmentResponses)
      .leftJoin(assignmentMedia, eq(assignmentMedia.id, assignmentResponses.mediaId))
      .leftJoin(responseDocument, eq(responseDocument.id, assignmentResponses.documentId))
      .where(eq(assignmentResponses.studentId, user.id)),
  ]);

  const draftIds = new Set(
    drafts.filter((row) => row.body.trim().length > 0).map((row) => row.assignmentId),
  );
  for (const response of responses) {
    if (
      response.body.trim().length > 0 ||
      response.status === "ready" ||
      response.documentStatus === "ready"
    ) {
      draftIds.add(response.assignmentId);
    }
  }

  return rows.map((row) => ({
    ...row,
    hasDraft: draftIds.has(row.id),
    late: isLate(row.deadline, row.returnedAt, now),
  }));
}

function formatArchiveDate(value: Date): string {
  return new Intl.DateTimeFormat("fi-FI", { dateStyle: "medium" }).format(value);
}

function archiveCursorFilter(cursor?: ArchiveCursor) {
  if (!cursor) {
    return undefined;
  }
  const archivedAt = new Date(cursor.archivedAt);
  if (!isUuid(cursor.id) || Number.isNaN(archivedAt.getTime())) {
    return undefined;
  }
  return or(
    lt(assignments.archivedAt, archivedAt),
    and(eq(assignments.archivedAt, archivedAt), lt(assignments.id, cursor.id)),
  );
}

export async function listArchivedAssignments(
  cursor?: ArchiveCursor,
): Promise<ArchivedAssignmentPage> {
  const user = await requireUser();
  if (cursor && !archiveCursorFilter(cursor)) {
    return { items: [], nextCursor: null };
  }
  const cursorFilter = archiveCursorFilter(cursor);
  const where = cursorFilter
    ? and(
        eq(assignments.status, "published"),
        isNotNull(assignments.archivedAt),
        cursorFilter,
      )
    : and(eq(assignments.status, "published"), isNotNull(assignments.archivedAt));

  if (user.role === "teacher") {
    const rows = await db
      .select({
        id: assignments.id,
        title: assignments.title,
        deadline: assignments.deadline,
        archivedAt: assignments.archivedAt,
        parentTitle: parentAssignment.title,
      })
      .from(assignments)
      .leftJoin(parentAssignment, eq(parentAssignment.id, assignments.parentAssignmentId))
      .where(where)
      .orderBy(desc(assignments.archivedAt), desc(assignments.id))
      .limit(ARCHIVE_PAGE_SIZE + 1);

    const page = rows.slice(0, ARCHIVE_PAGE_SIZE);
    const last = rows.length > ARCHIVE_PAGE_SIZE ? page[page.length - 1] : null;
    return {
      items: page.flatMap((row) => {
        if (!row.archivedAt) {
          return [];
        }
        const deadline = row.deadline ? ` · Määräaika ${formatDeadline(row.deadline)}` : "";
        return [
          {
            id: row.id,
            title: row.title,
            meta: withFeedback(
              row.parentTitle,
              `Arkistoitu ${formatArchiveDate(row.archivedAt)}${deadline}`,
            ),
          },
        ];
      }),
      nextCursor:
        last?.archivedAt != null
          ? { archivedAt: last.archivedAt.toISOString(), id: last.id }
          : null,
    };
  }

  if (user.role !== "student") {
    notFound();
  }

  const now = new Date();
  const rows = await db
    .select({
      id: assignments.id,
      title: assignments.title,
      deadline: assignments.deadline,
      archivedAt: assignments.archivedAt,
      returnedAt: assignmentStudents.returnedAt,
      reviewedAt: assignmentStudents.reviewedAt,
      parentTitle: parentAssignment.title,
    })
    .from(assignmentStudents)
    .innerJoin(assignments, eq(assignments.id, assignmentStudents.assignmentId))
    .leftJoin(parentAssignment, eq(parentAssignment.id, assignments.parentAssignmentId))
    .where(and(eq(assignmentStudents.studentId, user.id), where))
    .orderBy(desc(assignments.archivedAt), desc(assignments.id))
    .limit(ARCHIVE_PAGE_SIZE + 1);

  const page = rows.slice(0, ARCHIVE_PAGE_SIZE);
  const ids = page.map((row) => row.id);
  const draftIds = await draftIdsForStudent(user.id, ids);
  const last = rows.length > ARCHIVE_PAGE_SIZE ? page[page.length - 1] : null;

  return {
    items: page.flatMap((row) => {
      if (!row.archivedAt) {
        return [];
      }
      const deadline = row.deadline ? ` · Määräaika ${formatDeadline(row.deadline)}` : "";
      const label = studentTaskLabel({
        hasDraft: draftIds.has(row.id),
        returnedAt: row.returnedAt,
        reviewedAt: row.reviewedAt,
        late: isLate(row.deadline, row.returnedAt, now),
      });
      return [
        {
          id: row.id,
          title: row.title,
          meta: withFeedback(
            row.parentTitle,
            `${label} · Arkistoitu ${formatArchiveDate(row.archivedAt)}${deadline}`,
          ),
        },
      ];
    }),
    nextCursor:
      last?.archivedAt != null
        ? { archivedAt: last.archivedAt.toISOString(), id: last.id }
        : null,
  };
}

async function draftIdsForStudent(studentId: string, assignmentIds: string[]): Promise<Set<string>> {
  if (assignmentIds.length === 0) {
    return new Set();
  }

  const [drafts, responses] = await Promise.all([
    db
      .select({
        assignmentId: answers.assignmentId,
        body: answers.body,
      })
      .from(answers)
      .where(and(eq(answers.studentId, studentId), inArray(answers.assignmentId, assignmentIds))),
    db
      .select({
        assignmentId: assignmentResponses.assignmentId,
        body: assignmentResponses.body,
        status: assignmentMedia.status,
        documentStatus: responseDocument.status,
      })
      .from(assignmentResponses)
      .leftJoin(assignmentMedia, eq(assignmentMedia.id, assignmentResponses.mediaId))
      .leftJoin(responseDocument, eq(responseDocument.id, assignmentResponses.documentId))
      .where(
        and(
          eq(assignmentResponses.studentId, studentId),
          inArray(assignmentResponses.assignmentId, assignmentIds),
        ),
      ),
  ]);

  const draftIds = new Set(
    drafts.filter((row) => row.body.trim().length > 0).map((row) => row.assignmentId),
  );
  for (const response of responses) {
    if (
      response.body.trim().length > 0 ||
      response.status === "ready" ||
      response.documentStatus === "ready"
    ) {
      draftIds.add(response.assignmentId);
    }
  }
  return draftIds;
}

export async function getTeacherAssignment(id: string): Promise<TeacherAssignmentDetail> {
  await requireTeacher();
  if (!isUuid(id)) {
    notFound();
  }

  const assignmentRows = await db
    .select({
      id: assignments.id,
      title: assignments.title,
      instructions: assignments.instructions,
      status: assignments.status,
      archivedAt: assignments.archivedAt,
      responseKind: assignments.responseKind,
      attachmentKind: assignments.attachmentKind,
      freeFiles: assignments.freeFiles,
      taskPdfId: assignments.taskPdfId,
      parentAssignmentId: assignments.parentAssignmentId,
      deadline: assignments.deadline,
      createdAt: assignments.createdAt,
    })
    .from(assignments)
    .where(eq(assignments.id, id))
    .limit(1);

  const assignment = assignmentRows[0];
  if (!assignment) {
    notFound();
  }

  const now = new Date();
  const [links, questions, recipients, savedAnswers, responses] = await Promise.all([
    db
      .select({
        id: assignmentLinks.id,
        title: assignmentLinks.title,
        url: assignmentLinks.url,
      })
      .from(assignmentLinks)
      .where(eq(assignmentLinks.assignmentId, id))
      .orderBy(asc(assignmentLinks.sortOrder)),
    db
      .select({
        id: assignmentQuestions.id,
        prompt: assignmentQuestions.prompt,
      })
      .from(assignmentQuestions)
      .where(eq(assignmentQuestions.assignmentId, id))
      .orderBy(asc(assignmentQuestions.sortOrder)),
    db
      .select({
        id: users.id,
        name: users.name,
        returnedAt: assignmentStudents.returnedAt,
        reviewedAt: assignmentStudents.reviewedAt,
      })
      .from(assignmentStudents)
      .innerJoin(users, eq(users.id, assignmentStudents.studentId))
      .where(eq(assignmentStudents.assignmentId, id))
      .orderBy(asc(users.name)),
    db
      .select({
        studentId: answers.studentId,
        questionId: answers.questionId,
        body: answers.body,
      })
      .from(answers)
      .where(eq(answers.assignmentId, id)),
    db
      .select({
        studentId: assignmentResponses.studentId,
        body: assignmentResponses.body,
        mediaId: assignmentMedia.id,
        kind: assignmentMedia.kind,
        mime: assignmentMedia.mime,
        status: assignmentMedia.status,
        documentId: responseDocument.id,
        documentName: responseDocument.fileName,
        documentMime: responseDocument.mime,
        documentStatus: responseDocument.status,
      })
      .from(assignmentResponses)
      .leftJoin(assignmentMedia, eq(assignmentMedia.id, assignmentResponses.mediaId))
      .leftJoin(responseDocument, eq(responseDocument.id, assignmentResponses.documentId))
      .where(eq(assignmentResponses.assignmentId, id)),
  ]);

  const responseByStudent = new Map(responses.map((row) => [row.studentId, row]));

  const [media, parent, taskPdf, responseFiles, forest] = await Promise.all([
    listAssignmentMedia(id),
    loadParent(assignment.parentAssignmentId),
    loadTaskPdf(assignment.taskPdfId),
    assignment.freeFiles ? listResponseFiles(id) : Promise.resolve(new Map<string, ResponseDocument[]>()),
    loadFeedbackForest(id),
  ]);

  return {
    ...assignment,
    attachmentKind: asAttachment(assignment.attachmentKind),
    taskPdf,
    parent,
    feedbackDrafts: forest.drafts,
    links,
    media,
    questions,
    students: recipients.map((student) => ({
      ...student,
      late: isLate(assignment.deadline, student.returnedAt, now),
      feedback: forest.blocksFor(student.id),
      answers:
        student.returnedAt && !assignment.responseKind
          ? questions.map((question) => ({
              questionId: question.id,
              prompt: question.prompt,
              body:
                savedAnswers.find(
                  (answer) =>
                    answer.studentId === student.id && answer.questionId === question.id,
                )?.body ?? "",
            }))
          : [],
      response: student.returnedAt
        ? {
            body: responseByStudent.get(student.id)?.body ?? "",
            media: assignment.responseKind ? readyMedia(responseByStudent.get(student.id)) : null,
            document: readyDocument(responseByStudent.get(student.id)),
            files: assignment.freeFiles ? (responseFiles.get(student.id) ?? []) : [],
          }
        : null,
    })),
  };
}

export async function getTeacherStudentWork(studentId: string, assignmentId: string) {
  if (!isUuid(studentId) || !isUuid(assignmentId)) {
    notFound();
  }

  const assignment = await getTeacherAssignment(assignmentId);
  const student = assignment.students.find((item) => item.id === studentId);
  if (!student) {
    notFound();
  }

  return { ...assignment, feedback: student.feedback, student };
}

export async function getStudentAssignment(id: string): Promise<StudentAssignmentDetail> {
  const user = await requireUser();
  if (user.role !== "student" || !isUuid(id)) {
    notFound();
  }

  const allowed = await db
    .select({
      returnedAt: assignmentStudents.returnedAt,
      reviewedAt: assignmentStudents.reviewedAt,
      archivedAt: assignments.archivedAt,
      deadline: assignments.deadline,
      responseKind: assignments.responseKind,
      attachmentKind: assignments.attachmentKind,
      freeFiles: assignments.freeFiles,
      taskPdfId: assignments.taskPdfId,
      parentAssignmentId: assignments.parentAssignmentId,
      id: assignments.id,
      title: assignments.title,
      instructions: assignments.instructions,
    })
    .from(assignmentStudents)
    .innerJoin(assignments, eq(assignments.id, assignmentStudents.assignmentId))
    .where(
      and(
        eq(assignmentStudents.assignmentId, id),
        eq(assignmentStudents.studentId, user.id),
        eq(assignments.status, "published"),
      ),
    )
    .limit(1);

  const assignment = allowed[0];
  if (!assignment) {
    notFound();
  }

  const [links, questions, saved, media, responseRows, taskPdf, responseFiles, parent, forest] =
    await Promise.all([
    db
      .select({
        id: assignmentLinks.id,
        title: assignmentLinks.title,
        url: assignmentLinks.url,
      })
      .from(assignmentLinks)
      .where(eq(assignmentLinks.assignmentId, id))
      .orderBy(asc(assignmentLinks.sortOrder)),
    db
      .select({
        id: assignmentQuestions.id,
        prompt: assignmentQuestions.prompt,
      })
      .from(assignmentQuestions)
      .where(eq(assignmentQuestions.assignmentId, id))
      .orderBy(asc(assignmentQuestions.sortOrder)),
    db
      .select({
        questionId: answers.questionId,
        body: answers.body,
      })
      .from(answers)
      .where(and(eq(answers.assignmentId, id), eq(answers.studentId, user.id))),
    listAssignmentMedia(id),
    db
      .select({
        body: assignmentResponses.body,
        mediaId: assignmentMedia.id,
        kind: assignmentMedia.kind,
        mime: assignmentMedia.mime,
        status: assignmentMedia.status,
        documentId: responseDocument.id,
        documentName: responseDocument.fileName,
        documentMime: responseDocument.mime,
        documentStatus: responseDocument.status,
      })
      .from(assignmentResponses)
      .leftJoin(assignmentMedia, eq(assignmentMedia.id, assignmentResponses.mediaId))
      .leftJoin(responseDocument, eq(responseDocument.id, assignmentResponses.documentId))
      .where(
        and(
          eq(assignmentResponses.assignmentId, id),
          eq(assignmentResponses.studentId, user.id),
        ),
      )
      .limit(1),
    loadTaskPdf(assignment.taskPdfId),
    assignment.freeFiles ? listResponseFiles(id) : Promise.resolve(new Map<string, ResponseDocument[]>()),
    loadParent(assignment.parentAssignmentId),
    loadFeedbackForest(id, user.id),
  ]);
  const answerByQuestion = new Map(saved.map((row) => [row.questionId, row.body]));
  const files = assignment.freeFiles ? (responseFiles.get(user.id) ?? []) : [];
  const response: StoredResponse = {
    body: responseRows[0]?.body ?? "",
    media: readyMedia(responseRows[0]),
    document: readyDocument(responseRows[0]),
    files,
  };
  const hasQuestionDraft = [...answerByQuestion.values()].some((body) => body.trim().length > 0);
  const hasTypedDraft =
    assignment.responseKind === "text"
      ? response.body.trim().length > 0 ||
        response.document !== null ||
        files.length > 0 ||
        (assignment.attachmentKind !== null && response.media !== null)
      : response.media !== null || response.document !== null;

  return {
    id: assignment.id,
    title: assignment.title,
    instructions: assignment.instructions,
    deadline: assignment.deadline,
    links,
    media,
    responseKind: assignment.responseKind,
    attachmentKind: asAttachment(assignment.attachmentKind),
    freeFiles: assignment.freeFiles,
    taskPdf,
    parent,
    feedback: forest.blocksFor(user.id),
    questions: questions.map((question) => ({
      ...question,
      answer: answerByQuestion.get(question.id) ?? "",
    })),
    response,
    hasDraft: assignment.responseKind
      ? hasTypedDraft
      : hasQuestionDraft || response.document !== null,
    returnedAt: assignment.returnedAt,
    reviewedAt: assignment.reviewedAt,
    archivedAt: assignment.archivedAt,
    late: isLate(assignment.deadline, assignment.returnedAt, new Date()),
  };
}

export async function createAssignment(input: {
  title: string;
  instructions: string;
  studentIds: string[];
  mediaIds: string[];
  pdfId: string;
  deadline: string;
  publish: boolean;
  parentAssignmentId?: string;
}): Promise<FormState & { id?: string }> {
  const teacher = await requireTeacher();

  const title = input.title.trim();
  const instructions = input.instructions.trim();
  const titleError = validateTitle(title);
  if (titleError) {
    return { error: titleError };
  }
  if (instructions.length > 4000) {
    return { error: "Saateteksti on liian pitkä." };
  }

  const deadline = parseDeadlineInput(input.deadline);
  if (deadline === "invalid") {
    return { error: "Anna kelvollinen määräaika." };
  }

  const studentIds = [...new Set(input.studentIds.filter(isUuid))];
  if (input.publish && studentIds.length < 1) {
    return { error: "Valitse vähintään yksi oppilas." };
  }

  const students =
    studentIds.length === 0
      ? []
      : await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.role, "student"), inArray(users.id, studentIds)));

  if (input.publish && students.length !== studentIds.length) {
    return { error: "Valitse oppilaat uudelleen." };
  }

  const parentAssignmentId = input.parentAssignmentId?.trim() ?? "";
  const parentError = await feedbackStudentError(
    parentAssignmentId,
    input.publish ? studentIds : [],
  );
  if (parentError) {
    return { error: parentError };
  }

  let mediaIds: string[];
  let taskPdfId: string | null;
  try {
    mediaIds = await validateIntroVideo(teacher.id, input.mediaIds);
    taskPdfId = await validateTaskPdf(teacher.id, input.pdfId);
  } catch (error) {
    if (error instanceof MediaError) {
      return { error: error.message };
    }
    throw error;
  }

  const assignmentId = randomUUID();
  try {
    await db.transaction(async (tx) => {
    await tx.insert(assignments).values({
      id: assignmentId,
      title,
      instructions,
      createdBy: teacher.id,
      status: input.publish ? "published" : "draft",
      responseKind: "text",
      attachmentKind: null,
      freeFiles: true,
      taskPdfId,
      parentAssignmentId: parentAssignmentId || null,
      deadline,
    });

    if (taskPdfId) {
      await tx
        .update(assignmentMedia)
        .set({ assignmentId, sortOrder: 0 })
        .where(eq(assignmentMedia.id, taskPdfId));
    }

    if (input.publish) {
      await tx.insert(assignmentStudents).values(
        studentIds.map((studentId) => ({
          assignmentId,
          studentId,
        })),
      );
    }

      if (mediaIds.length > 0) {
        await attachMedia(tx, {
          assignmentId,
          teacherId: teacher.id,
          mediaIds,
        });
      }
    });
  } catch (error) {
    if (error instanceof MediaError) {
      return { error: error.message };
    }
    throw error;
  }

  return { id: assignmentId, message: input.publish ? "Tehtävä julkaistu." : "Luonnos tallennettu." };
}

export async function saveDraft(input: {
  assignmentId: string;
  answersByQuestion: Map<string, string>;
}): Promise<FormState> {
  const user = await requireUser();
  if (user.role !== "student" || !isUuid(input.assignmentId)) {
    return { error: "Tehtävää ei löydy." };
  }

  const allowed = await db
    .select({
      returnedAt: assignmentStudents.returnedAt,
      archivedAt: assignments.archivedAt,
    })
    .from(assignmentStudents)
    .innerJoin(assignments, eq(assignments.id, assignmentStudents.assignmentId))
    .where(
      and(
        eq(assignmentStudents.assignmentId, input.assignmentId),
        eq(assignmentStudents.studentId, user.id),
        eq(assignments.status, "published"),
      ),
    )
    .limit(1);

  if (!allowed[0]) {
    return { error: "Tehtävää ei löydy." };
  }
  if (allowed[0].archivedAt) {
    return { error: "Tehtävä on arkistoitu." };
  }
  if (allowed[0].returnedAt) {
    return { error: "Tehtävä on jo palautettu." };
  }

  const questions = await db
    .select({ id: assignmentQuestions.id })
    .from(assignmentQuestions)
    .where(eq(assignmentQuestions.assignmentId, input.assignmentId));

  const bodies = new Map<string, string>();
  for (const question of questions) {
    const body = input.answersByQuestion.get(question.id) ?? "";
    const answerError = validateAnswer(body);
    if (answerError) {
      return { error: answerError };
    }
    bodies.set(question.id, body);
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    for (const question of questions) {
      const body = bodies.get(question.id) ?? "";
      await tx
        .insert(answers)
        .values({
          id: randomUUID(),
          assignmentId: input.assignmentId,
          questionId: question.id,
          studentId: user.id,
          body,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [answers.studentId, answers.questionId],
          set: { body, updatedAt: now },
        });
    }
  });

  return { message: "Luonnos tallennettu." };
}

export async function saveTextResponse(assignmentId: string, body: string): Promise<FormState> {
  const user = await requireUser();
  if (user.role !== "student" || !isUuid(assignmentId)) {
    return { error: "Tehtävää ei löydy." };
  }
  const answerError = validateAnswer(body);
  if (answerError) {
    return { error: answerError };
  }

  const saved = await db.transaction(async (tx) => {
    const open = await lockOpenResponse(tx, assignmentId, user.id);
    if (open === "missing") {
      return "missing" as const;
    }
    if (open === "archived") {
      return "archived" as const;
    }
    if (open === "returned") {
      return "returned" as const;
    }
    if (open.responseKind !== "text") {
      return "missing" as const;
    }
    const now = new Date();
    await tx
      .insert(assignmentResponses)
      .values({
        assignmentId,
        studentId: user.id,
        body,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [assignmentResponses.assignmentId, assignmentResponses.studentId],
        set: { body, updatedAt: now },
      });
    return "saved" as const;
  });

  if (saved === "missing") {
    return { error: "Tehtävää ei löydy." };
  }
  if (saved === "archived") {
    return { error: "Tehtävä on arkistoitu." };
  }
  if (saved === "returned") {
    return { error: "Tehtävä on jo palautettu." };
  }
  return { message: "Tallennettu" };
}

export async function returnAssignment(input: {
  assignmentId: string;
  answersByQuestion: Map<string, string>;
  body?: string;
}): Promise<FormState> {
  const user = await requireUser();
  if (user.role !== "student" || !isUuid(input.assignmentId)) {
    return { error: "Tehtävää ei löydy." };
  }

  const rows = await db
    .select({
      responseKind: assignments.responseKind,
      attachmentKind: assignments.attachmentKind,
      archivedAt: assignments.archivedAt,
    })
    .from(assignmentStudents)
    .innerJoin(assignments, eq(assignments.id, assignmentStudents.assignmentId))
    .where(
      and(
        eq(assignmentStudents.assignmentId, input.assignmentId),
        eq(assignmentStudents.studentId, user.id),
        eq(assignments.status, "published"),
      ),
    )
    .limit(1);
  const kind = rows[0]?.responseKind;
  if (!rows[0]) {
    return { error: "Tehtävää ei löydy." };
  }
  if (rows[0].archivedAt) {
    return { error: "Tehtävä on arkistoitu." };
  }
  if (kind === "text") {
    return returnText(user.id, input.assignmentId, input.body ?? "");
  }
  if (kind === "image" || kind === "video" || kind === "audio") {
    return returnMedia(user.id, input.assignmentId, kind);
  }

  const draft = await saveDraft(input);
  if (draft.error) {
    return draft;
  }

  const updated = await db
    .update(assignmentStudents)
    .set({ returnedAt: new Date() })
    .where(
      and(
        eq(assignmentStudents.assignmentId, input.assignmentId),
        eq(assignmentStudents.studentId, user.id),
        isNull(assignmentStudents.returnedAt),
      ),
    )
    .returning({ returnedAt: assignmentStudents.returnedAt });

  if (!updated[0]) {
    return { error: "Tehtävä on jo palautettu." };
  }

  return { message: "Tehtävä palautettu." };
}

async function returnText(studentId: string, assignmentId: string, body: string): Promise<FormState> {
  const answerError = validateAnswer(body);
  if (answerError) {
    return { error: answerError };
  }

  return db.transaction(async (tx) => {
    const open = await lockOpenResponse(tx, assignmentId, studentId);
    if (open === "missing" || open === "archived") {
      return { error: open === "archived" ? "Tehtävä on arkistoitu." : "Tehtävää ei löydy." };
    }
    if (open === "returned" || open.responseKind !== "text") {
      return { error: open === "returned" ? "Tehtävä on jo palautettu." : "Tehtävää ei löydy." };
    }
    const now = new Date();
    await tx
      .insert(assignmentResponses)
      .values({
        assignmentId,
        studentId,
        body,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [assignmentResponses.assignmentId, assignmentResponses.studentId],
        set: { body, updatedAt: now },
      });
    if (open.attachmentKind) {
      const media = await tx
        .select({ id: assignmentMedia.id })
        .from(assignmentResponses)
        .innerJoin(assignmentMedia, eq(assignmentMedia.id, assignmentResponses.mediaId))
        .where(
          and(
            eq(assignmentResponses.assignmentId, assignmentId),
            eq(assignmentResponses.studentId, studentId),
            eq(assignmentMedia.status, "ready"),
            eq(assignmentMedia.kind, open.attachmentKind),
            eq(assignmentMedia.studentId, studentId),
          ),
        )
        .limit(1);
      if (!media[0]) {
        return { error: missingMediaMessage(open.attachmentKind) };
      }
    }
    await tx
      .update(assignmentStudents)
      .set({ returnedAt: now })
      .where(
        and(
          eq(assignmentStudents.assignmentId, assignmentId),
          eq(assignmentStudents.studentId, studentId),
          isNull(assignmentStudents.returnedAt),
        ),
      );
    return { message: "Tehtävä palautettu." };
  });
}

function missingMediaMessage(kind: "image" | "video" | "audio"): string {
  if (kind === "image") {
    return "Lisää kuva ennen palautusta.";
  }
  if (kind === "video") {
    return "Lisää video ennen palautusta.";
  }
  return "Lisää äänite ennen palautusta.";
}

async function returnMedia(
  studentId: string,
  assignmentId: string,
  kind: "image" | "video" | "audio",
): Promise<FormState> {
  return db.transaction(async (tx) => {
    const open = await lockOpenResponse(tx, assignmentId, studentId);
    if (open === "missing" || open === "archived") {
      return { error: open === "archived" ? "Tehtävä on arkistoitu." : "Tehtävää ei löydy." };
    }
    if (open === "returned") {
      return { error: "Tehtävä on jo palautettu." };
    }
    if (open.responseKind !== kind) {
      return { error: "Tehtävää ei löydy." };
    }
    const media = await tx
      .select({ id: assignmentMedia.id })
      .from(assignmentResponses)
      .innerJoin(assignmentMedia, eq(assignmentMedia.id, assignmentResponses.mediaId))
      .where(
        and(
          eq(assignmentResponses.assignmentId, assignmentId),
          eq(assignmentResponses.studentId, studentId),
          eq(assignmentMedia.status, "ready"),
          eq(assignmentMedia.kind, kind),
          eq(assignmentMedia.studentId, studentId),
        ),
      )
      .limit(1);
    if (!media[0]) {
      return { error: missingMediaMessage(kind) };
    }
    await tx
      .update(assignmentStudents)
      .set({ returnedAt: new Date() })
      .where(
        and(
          eq(assignmentStudents.assignmentId, assignmentId),
          eq(assignmentStudents.studentId, studentId),
          isNull(assignmentStudents.returnedAt),
        ),
      );
    return { message: "Tehtävä palautettu." };
  });
}

async function lockOpenResponse(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  assignmentId: string,
  studentId: string,
): Promise<
  | { responseKind: ResponseKind | null; attachmentKind: MediaKind | null }
  | "missing"
  | "returned"
  | "archived"
> {
  await tx.execute(sql`
    SELECT returned_at
    FROM assignment_students
    WHERE assignment_id = ${assignmentId} AND student_id = ${studentId}
    FOR UPDATE
  `);
  const rows = await tx
    .select({
      responseKind: assignments.responseKind,
      attachmentKind: assignments.attachmentKind,
      returnedAt: assignmentStudents.returnedAt,
      archivedAt: assignments.archivedAt,
    })
    .from(assignmentStudents)
    .innerJoin(assignments, eq(assignments.id, assignmentStudents.assignmentId))
    .where(
      and(
        eq(assignmentStudents.assignmentId, assignmentId),
        eq(assignmentStudents.studentId, studentId),
        eq(assignments.status, "published"),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) {
    return "missing";
  }
  if (row.archivedAt) {
    return "archived";
  }
  if (row.returnedAt) {
    return "returned";
  }
  return { responseKind: row.responseKind, attachmentKind: asAttachment(row.attachmentKind) };
}

export async function setDraftInstructionVideo(input: {
  assignmentId: string;
  mediaId: string | null;
}): Promise<FormState> {
  const teacher = await requireTeacher();
  if (!isUuid(input.assignmentId) || (input.mediaId !== null && !isUuid(input.mediaId))) {
    return { error: "Tehtävää ei löydy." };
  }

  const rows = await db
    .select({ status: assignments.status })
    .from(assignments)
    .where(eq(assignments.id, input.assignmentId))
    .limit(1);
  if (!rows[0]) {
    return { error: "Tehtävää ei löydy." };
  }
  if (rows[0].status !== "draft") {
    return { error: "Vain luonnosta voi muuttaa." };
  }

  try {
    await replaceDraftInstructionVideo({
      teacherId: teacher.id,
      assignmentId: input.assignmentId,
      mediaId: input.mediaId,
    });
  } catch (error) {
    if (error instanceof MediaError) {
      return { error: error.message };
    }
    throw error;
  }

  return {
    message: input.mediaId ? "Ohjevideo tallennettu." : "Ohjevideo poistettu.",
  };
}

export async function setDraftTaskPdf(input: {
  assignmentId: string;
  mediaId: string | null;
}): Promise<FormState> {
  const teacher = await requireTeacher();
  if (!isUuid(input.assignmentId) || (input.mediaId !== null && !isUuid(input.mediaId))) {
    return { error: "Tehtävää ei löydy." };
  }

  const rows = await db
    .select({ status: assignments.status })
    .from(assignments)
    .where(eq(assignments.id, input.assignmentId))
    .limit(1);
  if (!rows[0]) {
    return { error: "Tehtävää ei löydy." };
  }
  if (rows[0].status !== "draft") {
    return { error: "Vain luonnosta voi muuttaa." };
  }

  try {
    await replaceDraftTaskPdf({
      teacherId: teacher.id,
      assignmentId: input.assignmentId,
      mediaId: input.mediaId,
    });
  } catch (error) {
    if (error instanceof MediaError) {
      return { error: error.message };
    }
    throw error;
  }

  return {
    message: input.mediaId ? "Tehtäväpaperi tallennettu." : "Tehtäväpaperi poistettu.",
  };
}

export async function setAssignmentArchived(input: {
  assignmentId: string;
  archived: boolean;
}): Promise<FormState> {
  await requireTeacher();
  if (!isUuid(input.assignmentId)) {
    return { error: "Tehtävää ei löydy." };
  }

  const rows = await db
    .select({
      status: assignments.status,
      archivedAt: assignments.archivedAt,
    })
    .from(assignments)
    .where(eq(assignments.id, input.assignmentId))
    .limit(1);
  const assignment = rows[0];
  if (!assignment) {
    return { error: "Tehtävää ei löydy." };
  }
  if (assignment.status !== "published") {
    return { error: "Vain julkaistu tehtävä voidaan arkistoida." };
  }
  if (input.archived && assignment.archivedAt) {
    return { message: "Tehtävä on jo arkistoitu." };
  }
  if (!input.archived && !assignment.archivedAt) {
    return { message: "Tehtävä on jo aktiivinen." };
  }

  await db
    .update(assignments)
    .set({ archivedAt: input.archived ? new Date() : null })
    .where(eq(assignments.id, input.assignmentId));

  return {
    message: input.archived ? "Tehtävä arkistoitu." : "Tehtävä palautettu aktiiviseksi.",
  };
}

export async function publishToStudents(input: {
  assignmentId: string;
  studentIds: string[];
}): Promise<FormState> {
  await requireTeacher();
  if (!isUuid(input.assignmentId)) {
    return { error: "Tehtävää ei löydy." };
  }

  const studentIds = [...new Set(input.studentIds.filter(isUuid))];
  if (studentIds.length < 1) {
    return { error: "Valitse vähintään yksi oppilas." };
  }

  const assignmentRows = await db
    .select({
      id: assignments.id,
      parentAssignmentId: assignments.parentAssignmentId,
    })
    .from(assignments)
    .where(eq(assignments.id, input.assignmentId))
    .limit(1);
  if (!assignmentRows[0]) {
    return { error: "Tehtävää ei löydy." };
  }

  const students = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "student"), inArray(users.id, studentIds)));
  if (students.length !== studentIds.length) {
    return { error: "Valitse oppilaat uudelleen." };
  }

  const existing = await db
    .select({ studentId: assignmentStudents.studentId })
    .from(assignmentStudents)
    .where(eq(assignmentStudents.assignmentId, input.assignmentId));
  const existingIds = new Set(existing.map((row) => row.studentId));
  const additions = studentIds.filter((id) => !existingIds.has(id));
  if (additions.length < 1) {
    return { error: "Valitut oppilaat ovat jo tehtävällä." };
  }

  const parentError = await feedbackStudentError(
    assignmentRows[0].parentAssignmentId ?? "",
    additions,
  );
  if (parentError) {
    return { error: parentError };
  }

  await db.transaction(async (tx) => {
    await tx
      .update(assignments)
      .set({ status: "published" })
      .where(eq(assignments.id, input.assignmentId));
    await tx.insert(assignmentStudents).values(
      additions.map((studentId) => ({
        assignmentId: input.assignmentId,
        studentId,
      })),
    );
  });

  return { message: "Tehtävä julkaistu." };
}

export async function updateAssignmentDeadline(input: {
  assignmentId: string;
  deadline: string;
}): Promise<FormState> {
  await requireTeacher();
  if (!isUuid(input.assignmentId)) {
    return { error: "Tehtävää ei löydy." };
  }

  const deadline = parseDeadlineInput(input.deadline);
  if (deadline === "invalid") {
    return { error: "Anna kelvollinen määräaika." };
  }

  const updated = await db
    .update(assignments)
    .set({ deadline })
    .where(eq(assignments.id, input.assignmentId))
    .returning({ id: assignments.id });

  if (!updated[0]) {
    return { error: "Tehtävää ei löydy." };
  }

  return { message: deadline ? "Määräaika tallennettu." : "Määräaika poistettu." };
}

export async function reviewReturn(input: {
  assignmentId: string;
  studentId: string;
}): Promise<FormState> {
  await requireTeacher();
  if (!isUuid(input.assignmentId) || !isUuid(input.studentId)) {
    return { error: "Palautusta ei löydy." };
  }

  const rows = await db
    .select({ returnedAt: assignmentStudents.returnedAt })
    .from(assignmentStudents)
    .where(
      and(
        eq(assignmentStudents.assignmentId, input.assignmentId),
        eq(assignmentStudents.studentId, input.studentId),
      ),
    )
    .limit(1);

  if (!rows[0]?.returnedAt) {
    return { error: "Tehtävää ei voi vielä tarkistaa." };
  }

  await db
    .update(assignmentStudents)
    .set({ reviewedAt: new Date() })
    .where(
      and(
        eq(assignmentStudents.assignmentId, input.assignmentId),
        eq(assignmentStudents.studentId, input.studentId),
      ),
    );

  return { message: "Tehtävä tarkistettu." };
}

export async function getFeedbackTarget(parentId: string): Promise<{
  id: string;
  title: string;
  students: { id: string; name: string }[];
} | null> {
  await requireTeacher();
  if (!isUuid(parentId)) {
    return null;
  }

  const rows = await db
    .select({ id: assignments.id, title: assignments.title })
    .from(assignments)
    .where(eq(assignments.id, parentId))
    .limit(1);
  const parent = rows[0];
  if (!parent) {
    return null;
  }

  const students = await db
    .select({ id: users.id, name: users.name })
    .from(assignmentStudents)
    .innerJoin(users, eq(users.id, assignmentStudents.studentId))
    .where(
      and(
        eq(assignmentStudents.assignmentId, parentId),
        isNotNull(assignmentStudents.returnedAt),
      ),
    )
    .orderBy(asc(users.name));

  return { ...parent, students };
}

async function loadParent(
  parentId: string | null,
): Promise<{ id: string; title: string } | null> {
  if (!parentId) {
    return null;
  }
  const rows = await db
    .select({ id: assignments.id, title: assignments.title })
    .from(assignments)
    .where(eq(assignments.id, parentId))
    .limit(1);
  return rows[0] ?? null;
}

type FeedbackRow = {
  id: string;
  parentAssignmentId: string | null;
  title: string;
  instructions: string;
  status: "draft" | "published";
  archivedAt: Date | null;
  deadline: Date | null;
  createdAt: Date;
  responseKind: ResponseKind | null;
  attachmentKind: MediaKind | "file" | null;
  freeFiles: boolean;
  taskPdfId: string | null;
};

type FeedbackResponseRow = {
  body: string;
  mediaId: string | null;
  kind: MediaKind | "file" | null;
  mime: string | null;
  status: "pending" | "ready" | null;
  documentId: string | null;
  documentName: string | null;
  documentMime: string | null;
  documentStatus: "pending" | "ready" | null;
};

type FeedbackNode = {
  row: FeedbackRow;
  links: AssignmentLinkItem[];
  media: AssignmentMediaItem[];
  taskPdf: ResponseDocument | null;
  questions: { id: string; prompt: string }[];
  recipients: Map<string, { returnedAt: Date | null; reviewedAt: Date | null }>;
  responses: Map<string, FeedbackResponseRow>;
  answers: Map<string, Map<string, string>>;
  files: Map<string, ResponseDocument[]>;
  children: FeedbackNode[];
};

async function loadFeedbackForest(
  rootId: string,
  studentId?: string,
): Promise<{ drafts: FeedbackBlock[]; blocksFor: (id: string) => FeedbackBlock[] }> {
  const now = new Date();
  const nodes = await loadFeedbackNodes(rootId, studentId);
  return {
    drafts: studentId ? [] : feedbackDraftBlocks(nodes),
    blocksFor: (id: string) =>
      feedbackBlocksFor(nodes, id, studentId ? "student" : "teacher", now),
  };
}

async function loadFeedbackNodes(rootId: string, studentId?: string): Promise<FeedbackNode[]> {
  const rows: FeedbackRow[] = [];
  const seen = new Set<string>([rootId]);
  let parentIds = [rootId];
  while (parentIds.length > 0) {
    const batch = await db
      .select({
        id: assignments.id,
        parentAssignmentId: assignments.parentAssignmentId,
        title: assignments.title,
        instructions: assignments.instructions,
        status: assignments.status,
        archivedAt: assignments.archivedAt,
        deadline: assignments.deadline,
        createdAt: assignments.createdAt,
        responseKind: assignments.responseKind,
        attachmentKind: assignments.attachmentKind,
        freeFiles: assignments.freeFiles,
        taskPdfId: assignments.taskPdfId,
      })
      .from(assignments)
      .where(inArray(assignments.parentAssignmentId, parentIds))
      .orderBy(asc(assignments.createdAt));
    parentIds = [];
    for (const row of batch) {
      if (seen.has(row.id)) {
        continue;
      }
      seen.add(row.id);
      rows.push(row);
      parentIds.push(row.id);
    }
  }
  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);
  const pdfIds = rows.flatMap((row) => (row.taskPdfId ? [row.taskPdfId] : []));
  const recipientWhere = studentId
    ? and(inArray(assignmentStudents.assignmentId, ids), eq(assignmentStudents.studentId, studentId))
    : inArray(assignmentStudents.assignmentId, ids);
  const responseWhere = studentId
    ? and(
        inArray(assignmentResponses.assignmentId, ids),
        eq(assignmentResponses.studentId, studentId),
      )
    : inArray(assignmentResponses.assignmentId, ids);
  const answerWhere = studentId
    ? and(inArray(answers.assignmentId, ids), eq(answers.studentId, studentId))
    : inArray(answers.assignmentId, ids);
  const fileWhere = studentId
    ? and(
        inArray(assignmentMedia.assignmentId, ids),
        eq(assignmentMedia.kind, "file"),
        eq(assignmentMedia.status, "ready"),
        eq(assignmentMedia.studentId, studentId),
      )
    : and(
        inArray(assignmentMedia.assignmentId, ids),
        eq(assignmentMedia.kind, "file"),
        eq(assignmentMedia.status, "ready"),
        isNotNull(assignmentMedia.studentId),
      );

  const [linkRows, mediaRows, questionRows, recipientRows, responseRows, answerRows, fileRows, pdfRows] =
    await Promise.all([
      db
        .select({
          assignmentId: assignmentLinks.assignmentId,
          id: assignmentLinks.id,
          title: assignmentLinks.title,
          url: assignmentLinks.url,
        })
        .from(assignmentLinks)
        .where(inArray(assignmentLinks.assignmentId, ids))
        .orderBy(asc(assignmentLinks.sortOrder)),
      db
        .select({
          assignmentId: assignmentMedia.assignmentId,
          id: assignmentMedia.id,
          kind: assignmentMedia.kind,
          mime: assignmentMedia.mime,
        })
        .from(assignmentMedia)
        .where(
          and(
            inArray(assignmentMedia.assignmentId, ids),
            eq(assignmentMedia.status, "ready"),
            isNull(assignmentMedia.studentId),
          ),
        )
        .orderBy(asc(assignmentMedia.sortOrder)),
      db
        .select({
          assignmentId: assignmentQuestions.assignmentId,
          id: assignmentQuestions.id,
          prompt: assignmentQuestions.prompt,
        })
        .from(assignmentQuestions)
        .where(inArray(assignmentQuestions.assignmentId, ids))
        .orderBy(asc(assignmentQuestions.sortOrder)),
      db
        .select({
          assignmentId: assignmentStudents.assignmentId,
          studentId: assignmentStudents.studentId,
          returnedAt: assignmentStudents.returnedAt,
          reviewedAt: assignmentStudents.reviewedAt,
        })
        .from(assignmentStudents)
        .where(recipientWhere),
      db
        .select({
          assignmentId: assignmentResponses.assignmentId,
          studentId: assignmentResponses.studentId,
          body: assignmentResponses.body,
          mediaId: assignmentMedia.id,
          kind: assignmentMedia.kind,
          mime: assignmentMedia.mime,
          status: assignmentMedia.status,
          documentId: responseDocument.id,
          documentName: responseDocument.fileName,
          documentMime: responseDocument.mime,
          documentStatus: responseDocument.status,
        })
        .from(assignmentResponses)
        .leftJoin(assignmentMedia, eq(assignmentMedia.id, assignmentResponses.mediaId))
        .leftJoin(responseDocument, eq(responseDocument.id, assignmentResponses.documentId))
        .where(responseWhere),
      db
        .select({
          assignmentId: answers.assignmentId,
          studentId: answers.studentId,
          questionId: answers.questionId,
          body: answers.body,
        })
        .from(answers)
        .where(answerWhere),
      db
        .select({
          assignmentId: assignmentMedia.assignmentId,
          studentId: assignmentMedia.studentId,
          id: assignmentMedia.id,
          name: assignmentMedia.fileName,
          mime: assignmentMedia.mime,
        })
        .from(assignmentMedia)
        .where(fileWhere)
        .orderBy(asc(assignmentMedia.createdAt)),
      pdfIds.length === 0
        ? Promise.resolve([])
        : db
            .select({
              id: assignmentMedia.id,
              name: assignmentMedia.fileName,
              mime: assignmentMedia.mime,
              status: assignmentMedia.status,
            })
            .from(assignmentMedia)
            .where(inArray(assignmentMedia.id, pdfIds)),
    ]);

  const links = groupBy(linkRows, (row) => row.assignmentId);
  const media = new Map<string, AssignmentMediaItem[]>();
  for (const row of mediaRows) {
    if (!row.assignmentId || row.kind === "file") {
      continue;
    }
    const list = media.get(row.assignmentId) ?? [];
    list.push({ id: row.id, kind: row.kind, mime: row.mime });
    media.set(row.assignmentId, list);
  }
  const questions = groupBy(questionRows, (row) => row.assignmentId);
  const recipients = new Map<string, Map<string, { returnedAt: Date | null; reviewedAt: Date | null }>>();
  for (const row of recipientRows) {
    const list = recipients.get(row.assignmentId) ?? new Map();
    list.set(row.studentId, { returnedAt: row.returnedAt, reviewedAt: row.reviewedAt });
    recipients.set(row.assignmentId, list);
  }
  const responses = new Map<string, Map<string, FeedbackResponseRow>>();
  for (const row of responseRows) {
    const list = responses.get(row.assignmentId) ?? new Map();
    list.set(row.studentId, row);
    responses.set(row.assignmentId, list);
  }
  const answerMap = new Map<string, Map<string, Map<string, string>>>();
  for (const row of answerRows) {
    const byStudent = answerMap.get(row.assignmentId) ?? new Map();
    const byQuestion = byStudent.get(row.studentId) ?? new Map();
    byQuestion.set(row.questionId, row.body);
    byStudent.set(row.studentId, byQuestion);
    answerMap.set(row.assignmentId, byStudent);
  }
  const files = new Map<string, Map<string, ResponseDocument[]>>();
  for (const row of fileRows) {
    if (!row.assignmentId || !row.studentId) {
      continue;
    }
    const byStudent = files.get(row.assignmentId) ?? new Map();
    const list = byStudent.get(row.studentId) ?? [];
    list.push({ id: row.id, name: row.name || "tiedosto", mime: row.mime });
    byStudent.set(row.studentId, list);
    files.set(row.assignmentId, byStudent);
  }
  const pdfs = new Map<string, ResponseDocument>();
  for (const row of pdfRows) {
    if (row.status !== "ready" || row.mime !== "application/pdf") {
      continue;
    }
    pdfs.set(row.id, { id: row.id, name: row.name || "tehtava.pdf", mime: row.mime });
  }

  const byParent = new Map<string, FeedbackRow[]>();
  for (const row of rows) {
    if (!row.parentAssignmentId) {
      continue;
    }
    const list = byParent.get(row.parentAssignmentId) ?? [];
    list.push(row);
    byParent.set(row.parentAssignmentId, list);
  }

  function walk(parentId: string): FeedbackNode[] {
    return (byParent.get(parentId) ?? []).map((row) => ({
      row,
      links: (links.get(row.id) ?? []).map((item) => ({
        id: item.id,
        title: item.title,
        url: item.url,
      })),
      media: media.get(row.id) ?? [],
      taskPdf: row.taskPdfId ? (pdfs.get(row.taskPdfId) ?? null) : null,
      questions: (questions.get(row.id) ?? []).map((item) => ({
        id: item.id,
        prompt: item.prompt,
      })),
      recipients: recipients.get(row.id) ?? new Map(),
      responses: responses.get(row.id) ?? new Map(),
      answers: answerMap.get(row.id) ?? new Map(),
      files: files.get(row.id) ?? new Map(),
      children: walk(row.id),
    }));
  }

  return walk(rootId);
}

function groupBy<T>(rows: T[], key: (row: T) => string | null): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!id) {
      continue;
    }
    const list = grouped.get(id) ?? [];
    list.push(row);
    grouped.set(id, list);
  }
  return grouped;
}

function feedbackBlocksFor(
  nodes: FeedbackNode[],
  studentId: string,
  audience: "teacher" | "student",
  now: Date,
): FeedbackBlock[] {
  const result: FeedbackBlock[] = [];
  for (const node of nodes) {
    const children = feedbackBlocksFor(node.children, studentId, audience, now);
    const recipient = node.recipients.get(studentId);
    if (node.row.status !== "published" || !recipient) {
      result.push(...children);
      continue;
    }
    const showWork = audience === "student" || recipient.returnedAt !== null;
    const responseRow = node.responses.get(studentId);
    const answerByQuestion = node.answers.get(studentId) ?? new Map<string, string>();
    result.push({
      id: node.row.id,
      title: node.row.title,
      instructions: node.row.instructions,
      status: node.row.status,
      archivedAt: node.row.archivedAt,
      deadline: node.row.deadline,
      createdAt: node.row.createdAt,
      links: node.links,
      media: node.media,
      responseKind: node.row.responseKind,
      attachmentKind: asAttachment(node.row.attachmentKind),
      freeFiles: node.row.freeFiles,
      taskPdf: node.taskPdf,
      questions: node.questions.map((question) => ({
        ...question,
        answer: showWork ? (answerByQuestion.get(question.id) ?? "") : "",
      })),
      returnedAt: recipient.returnedAt,
      reviewedAt: recipient.reviewedAt,
      late: isLate(node.row.deadline, recipient.returnedAt, now),
      response: showWork
        ? {
            body: responseRow?.body ?? "",
            media: node.row.responseKind ? readyMedia(responseRow) : null,
            document: readyDocument(responseRow),
            files: node.row.freeFiles ? (node.files.get(studentId) ?? []) : [],
          }
        : null,
      children,
    });
  }
  return result;
}

function feedbackDraftBlocks(nodes: FeedbackNode[]): FeedbackBlock[] {
  const result: FeedbackBlock[] = [];
  for (const node of nodes) {
    const children = feedbackDraftBlocks(node.children);
    if (node.row.status !== "draft") {
      result.push(...children);
      continue;
    }
    result.push({
      id: node.row.id,
      title: node.row.title,
      instructions: node.row.instructions,
      status: "draft",
      archivedAt: null,
      deadline: node.row.deadline,
      createdAt: node.row.createdAt,
      links: node.links,
      media: node.media,
      responseKind: node.row.responseKind,
      attachmentKind: asAttachment(node.row.attachmentKind),
      freeFiles: node.row.freeFiles,
      taskPdf: node.taskPdf,
      questions: node.questions.map((question) => ({ ...question, answer: "" })),
      returnedAt: null,
      reviewedAt: null,
      late: false,
      response: null,
      children,
    });
  }
  return result;
}

async function feedbackStudentError(
  parentId: string,
  studentIds: string[],
): Promise<string | null> {
  if (!parentId) {
    return null;
  }
  if (!isUuid(parentId)) {
    return "Tehtävää ei löydy.";
  }

  const parent = await db
    .select({ id: assignments.id })
    .from(assignments)
    .where(eq(assignments.id, parentId))
    .limit(1);
  if (!parent[0]) {
    return "Tehtävää ei löydy.";
  }
  if (studentIds.length === 0) {
    return null;
  }

  const returned = await db
    .select({ studentId: assignmentStudents.studentId })
    .from(assignmentStudents)
    .where(
      and(
        eq(assignmentStudents.assignmentId, parentId),
        inArray(assignmentStudents.studentId, studentIds),
        isNotNull(assignmentStudents.returnedAt),
      ),
    );
  if (returned.length !== studentIds.length) {
    return "Palaute voidaan antaa vain oppilaalle, joka on palauttanut tehtävän.";
  }
  return null;
}
