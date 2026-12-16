import "server-only";
import { prisma } from "@/lib/db";
import { findDiaryForDate } from "@/lib/diary/queries";
import { hasContent } from "./decide";

export type ApiDiaryRead =
  | { dateKey: string; exists: false }
  | {
      dateKey: string;
      exists: true;
      hasContent: boolean;
      diaryId: string;
      title: string;
      content: string;
      notes: { id: string; text: string; createdAt: string }[];
      source: string;
      imageCount: number;
      updatedAt: string;
      /** 직전 본문이 있어 mode=revert로 되돌릴 수 있는지. */
      canRevert: boolean;
      url: string;
    };

type DiaryRow = {
  id: string;
  title: string;
  content: string;
  source: string;
  updatedAt: Date;
  previousContent: string | null;
  _count: { images: number };
  fragments: {
    id: string;
    kind: string;
    content: string | null;
    createdAt: Date;
    foldedAt: Date | null;
  }[];
};

type FragmentRow = {
  id: string;
  kind: string;
  content: string | null;
  createdAt: Date;
  foldedAt: Date | null;
};

/** 아직 정리에 안 들어간 글 조각(회상 맥락의 규칙과 같다)을 시간순으로. */
export function unfoldedNotes(
  fragments: FragmentRow[],
): { id: string; text: string; createdAt: string }[] {
  return fragments
    .filter((f) => f.kind === "text" && f.foldedAt === null && (f.content ?? "").trim() !== "")
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
    .map((f) => ({ id: f.id, text: f.content as string, createdAt: f.createdAt.toISOString() }));
}

/** 순수 변환. notes는 아직 정리에 안 들어간 글 조각(회상 맥락의 규칙과 같다)을 시간순으로. */
export function toApiDiaryRead(
  dateKey: string,
  diary: DiaryRow | null,
  origin: string,
): ApiDiaryRead {
  if (!diary) return { dateKey, exists: false };
  const notes = unfoldedNotes(diary.fragments);
  return {
    dateKey,
    exists: true,
    hasContent: hasContent(diary),
    diaryId: diary.id,
    title: diary.title,
    content: diary.content,
    notes,
    source: diary.source,
    imageCount: diary._count.images,
    updatedAt: diary.updatedAt.toISOString(),
    canRevert: diary.previousContent !== null,
    url: `${origin}/diary/${diary.id}`,
  };
}

export async function readDiaryForApi(
  userId: string,
  dateKey: string,
  origin: string,
): Promise<ApiDiaryRead> {
  const found = await findDiaryForDate(userId, dateKey);
  if (!found || found.empty) return { dateKey, exists: false };
  const diary = await prisma.diary.findUnique({
    where: { id: found.id },
    select: {
      id: true,
      title: true,
      content: true,
      source: true,
      updatedAt: true,
      previousContent: true,
      _count: { select: { images: true } },
      fragments: {
        select: { id: true, kind: true, content: true, createdAt: true, foldedAt: true },
      },
    },
  });
  return toApiDiaryRead(dateKey, diary, origin);
}
