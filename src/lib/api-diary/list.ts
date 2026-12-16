import "server-only";
import { prisma } from "@/lib/db";
import { NOT_EMPTY_DIARY } from "@/lib/diary/not-empty";
import { kstDateKey, kstMonthRangeUtc } from "@/lib/diary/kst";
import { unfoldedNotes } from "./read";

export type ApiMonthItem = { dateKey: string; title: string; preview: string; imageCount: number };
export type ApiMonthList = { month: string; diaries: ApiMonthItem[] };

type MonthRow = {
  id: string;
  title: string;
  content: string;
  createdAt: Date;
  _count: { images: number };
  fragments: Parameters<typeof unfoldedNotes>[0];
};

const PREVIEW_MAX = 80;

/** 본문이 공백 아니면 본문, 아니면 첫 메모. 공백을 접고 80자까지. */
export function previewOf(content: string, notes: { text: string }[]): string {
  const source = content.trim() !== "" ? content : (notes[0]?.text ?? "");
  const flat = source.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_MAX ? flat.slice(0, PREVIEW_MAX) + "…" : flat;
}

/** rows는 [createdAt asc, id asc]·빈 일기 제외 상태. 날짜(KST)별 첫 행만 남긴다. */
export function toApiMonthList(monthKey: string, rows: MonthRow[]): ApiMonthList {
  const byDate = new Map<string, ApiMonthItem>();
  for (const r of rows) {
    const dateKey = kstDateKey(r.createdAt);
    if (byDate.has(dateKey)) continue;
    byDate.set(dateKey, {
      dateKey,
      title: r.title,
      preview: previewOf(r.content, unfoldedNotes(r.fragments)),
      imageCount: r._count.images,
    });
  }
  const diaries = [...byDate.values()].sort((a, b) => (a.dateKey < b.dateKey ? -1 : 1));
  return { month: monthKey, diaries };
}

export async function listMonthForApi(
  userId: string,
  monthKey: string,
  year: number,
  month: number,
): Promise<ApiMonthList> {
  const { startUtc, endUtc } = kstMonthRangeUtc(year, month);
  const rows = await prisma.diary.findMany({
    where: { userId, createdAt: { gte: startUtc, lt: endUtc }, ...NOT_EMPTY_DIARY },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      title: true,
      content: true,
      createdAt: true,
      _count: { select: { images: true } },
      fragments: {
        select: { id: true, kind: true, content: true, createdAt: true, foldedAt: true },
      },
    },
  });
  return toApiMonthList(monthKey, rows);
}
