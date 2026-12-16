import { z } from "zod";
import { isValidDateKey } from "@/lib/tz";
import { latestPossibleTodayKey } from "@/lib/diary/kst";
import { MAX_DIARY_TITLE_LENGTH } from "@/lib/diary/schemas";
import { MAX_IMAGES_PER_REQUEST } from "@/lib/diary/limits";

export type SaveMode = "create" | "replace" | "append" | "revert";

export type SaveInput = {
  dateKey: string;
  mode: SaveMode;
  title: string | null;
  content: string;
  baseUpdatedAt: Date | null;
  foldNoteIds: string[];
  photos: File[];
  idempotencyKey: string;
};

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const MAX_FOLD_NOTE_IDS = 200;

/** 현지 날짜 dateKey 검증: 달력에 있는 날짜이고, 어느 시간대의 "오늘"로도 미래가 아닐 것. */
export function parseApiDateKey(raw: string, now: Date): Result<{ dateKey: string }> {
  if (!isValidDateKey(raw)) return { ok: false, error: "날짜 형식이 올바르지 않아요" };
  if (raw > latestPossibleTodayKey(now)) {
    return { ok: false, error: "미래 날짜에는 일기를 쓸 수 없어요" };
  }
  return { ok: true, dateKey: raw };
}

/** 월 목록 쿼리 month(YYYY-MM) 검증. 미래 달도 통과(빈 목록). */
export function parseApiMonth(
  raw: string | null,
): Result<{ year: number; month: number; monthKey: string }> {
  if (raw === null || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) {
    return { ok: false, error: "month는 YYYY-MM 형식이어야 해요" };
  }
  return { ok: true, year: Number(raw.slice(0, 4)), month: Number(raw.slice(5)), monthKey: raw };
}

const modeSchema = z.enum(["create", "replace", "append", "revert"]);
const idempotencyKeySchema = z.string().min(1).max(100);
const foldNoteIdsSchema = z.array(z.string()).max(MAX_FOLD_NOTE_IDS);

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

/** 입력 오류는 던지지 않고 `{ ok: false, error }`로 돌려준다(→ 400). */
export function parseSaveForm(form: FormData, now: Date): Result<{ input: SaveInput }> {
  const date = parseApiDateKey(text(form, "dateKey"), now);
  if (!date.ok) return date;

  const mode = modeSchema.safeParse(form.get("mode"));
  if (!mode.success) {
    return { ok: false, error: "저장 방식(mode)은 create, replace, append, revert 중 하나여야 해요" };
  }

  const idem = idempotencyKeySchema.safeParse(form.get("idempotencyKey"));
  if (!idem.success) return { ok: false, error: "idempotencyKey가 필요해요" };

  const title = text(form, "title").trim();
  if (title.length > MAX_DIARY_TITLE_LENGTH) {
    return { ok: false, error: `제목은 ${MAX_DIARY_TITLE_LENGTH}자 이내여야 합니다` };
  }
  const content = text(form, "content").trim();

  let baseUpdatedAt: Date | null = null;
  const rawBase = text(form, "baseUpdatedAt");
  if (rawBase !== "") {
    const ms = Date.parse(rawBase);
    if (Number.isNaN(ms)) return { ok: false, error: "baseUpdatedAt 형식이 올바르지 않아요" };
    baseUpdatedAt = new Date(ms);
  }

  let foldNoteIds: string[] = [];
  const rawFold = text(form, "foldNoteIds");
  if (rawFold !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawFold);
    } catch {
      parsed = undefined;
    }
    const fold = foldNoteIdsSchema.safeParse(parsed);
    if (!fold.success) return { ok: false, error: "foldNoteIds 형식이 올바르지 않아요" };
    foldNoteIds = fold.data;
  }

  const photos = form.getAll("photos").filter((v): v is File => v instanceof File);
  if (photos.length > MAX_IMAGES_PER_REQUEST) {
    return {
      ok: false,
      error: `사진은 한 번에 ${MAX_IMAGES_PER_REQUEST}장까지 보낼 수 있어요`,
    };
  }

  return {
    ok: true,
    input: {
      dateKey: date.dateKey,
      mode: mode.data,
      title: title === "" ? null : title,
      content,
      baseUpdatedAt,
      foldNoteIds,
      photos,
      idempotencyKey: idem.data,
    },
  };
}
