import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { ApiErrorCode } from "@/lib/http/api-v1";
import {
  deleteUploaded,
  insertPhotoRows,
  PHOTO_SAVE_FAILED_MSG,
  uploadPhotos,
} from "@/lib/diary/capture-photos";
import { getOrCreateDiaryForDate, lockUserDiaries } from "@/lib/diary/queries";
import { reembedDiaryWithFragments } from "@/lib/diary/fragment-embed";
import { decideSave, hasContent, type SaveDecision } from "./decide";
import type { SaveInput } from "./schemas";

export type ApiSaveResult = {
  ok: true;
  diaryId: string;
  dateKey: string;
  result: "created" | "replaced" | "appended" | "reverted";
  imageCount: number;
  updatedAt: string;
  url: string;
};

type SaveFailure = {
  status: 400 | 409 | 413 | 422 | 500;
  code: ApiErrorCode;
  error: string;
  extra?: Record<string, unknown>;
};

export type ApiSaveOutcome = { status: 200; body: ApiSaveResult } | SaveFailure;

const DIARY_EXISTS_MSG = "이미 이 날 일기가 있어요. 읽어 와서 합쳐 다시 쓸게요.";
const DIARY_CHANGED_MSG = "그사이 이 날 일기가 바뀌었어요. 다시 불러와서 합칠게요.";
const NOTHING_TO_REVERT_MSG = "되돌릴 이전 내용이 없어요";

/** 트랜잭션 안에서 "저장하지 않고 끝낸다"를 알리는 신호. 던져서 롤백시키고 바깥에서 받는다. */
class StopSave extends Error {
  constructor(readonly outcome: ApiSaveOutcome) {
    super("save stopped");
  }
}

function refuse(
  decision: Extract<SaveDecision, { kind: "conflict" | "invalid" }>,
  existingTitle: string,
): SaveFailure {
  if (decision.kind === "invalid") {
    return { status: 400, code: "INVALID_INPUT", error: decision.error };
  }
  if (decision.code === "DIARY_EXISTS") {
    return { status: 409, code: "DIARY_EXISTS", error: DIARY_EXISTS_MSG, extra: { title: existingTitle } };
  }
  if (decision.code === "NOTHING_TO_REVERT") {
    return { status: 409, code: "NOTHING_TO_REVERT", error: NOTHING_TO_REVERT_MSG };
  }
  return { status: 409, code: "DIARY_CHANGED", error: DIARY_CHANGED_MSG };
}

async function storedResponse(
  db: Prisma.TransactionClient,
  userId: string,
  key: string,
): Promise<ApiSaveResult | null> {
  const row = await db.apiIdempotencyKey.findUnique({
    where: { userId_key: { userId, key } },
    select: { response: true },
  });
  return row ? (row.response as unknown as ApiSaveResult) : null;
}

const DIARY_STATE = {
  title: true,
  content: true,
  updatedAt: true,
  previousContent: true,
  previousChangedAt: true,
} as const;

function stateOf(d: {
  title: string;
  content: string;
  updatedAt: Date;
  previousContent: string | null;
}) {
  return {
    hasContent: hasContent(d),
    hasPreviousContent: d.previousContent !== null,
    updatedAt: d.updatedAt,
  };
}

/**
 * 새 본문에 합친 메모를 접는다 — 이 일기의 아직 안 합쳐진 글 조각만. 다른 id는 조용히 무시한다.
 * 본문이 비어 있던 날(메이로만 기록한 날)에 합쳐 써도 접어야 회상에 같은 내용이 두 번 나오지 않는다.
 */
async function foldNotes(
  tx: Prisma.TransactionClient,
  diaryId: string,
  noteIds: string[],
  now: Date,
): Promise<void> {
  if (noteIds.length === 0) return;
  await tx.diaryFragment.updateMany({
    where: { id: { in: noteIds }, diaryId, kind: "text", foldedAt: null },
    data: { foldedAt: now },
  });
}

/**
 * 외부 API(피클) 저장. 한 요청은 전부 저장되거나 아무것도 저장되지 않는다(스펙 §5.3).
 *
 *   1. 멱등 키 확인 → 있으면 기록된 응답 그대로
 *   2. 그날 일기 확보 + 사전 판정(409/400이면 업로드 없이 끝)
 *   3. 사진 업로드(쿼터 판정 포함, DB 쓰기 없음)
 *   4. 트랜잭션 하나: 잠금 → 멱등 키 재확인 → 다시 읽고 재판정 → 본문/접기(되돌리기는 펴기) →
 *      사진 행 + 용량 카운터 → 멱등 키 기록
 *   5. 트랜잭션이 409·예외로 끝나면 3에서 올린 파일을 지운다
 *   6. 커밋 후 재임베딩(best-effort)
 */
export async function saveDiaryFromApi(
  userId: string,
  input: SaveInput,
  origin: string,
): Promise<ApiSaveOutcome> {
  // 1. 버전 비교·409보다 먼저 — 성공한 replace의 재전송이 DIARY_CHANGED가 되지 않게.
  const replay = await storedResponse(prisma, userId, input.idempotencyKey);
  if (replay) return { status: 200, body: replay };

  // 2. 사전 판정 — 어차피 거절될 요청이면 사진을 올리지 않는다.
  const { id: diaryId } = await getOrCreateDiaryForDate(userId, input.dateKey);
  const before = await prisma.diary.findFirstOrThrow({
    where: { id: diaryId, userId },
    select: DIARY_STATE,
  });
  const pre = decideSave(input, stateOf(before));
  if (pre.kind === "conflict" || pre.kind === "invalid") return refuse(pre, before.title);

  // 3. 업로드
  let paths: string[] = [];
  if (input.photos.length > 0) {
    const up = await uploadPhotos(userId, input.photos);
    if (!up.ok) {
      if (up.code === "STORAGE_FULL") return { status: 413, code: "STORAGE_FULL", error: up.error };
      if (up.code === "IMAGE_REJECTED") return { status: 422, code: "IMAGE_REJECTED", error: up.error };
      return { status: 500, code: "INTERNAL", error: PHOTO_SAVE_FAILED_MSG };
    }
    paths = up.paths;
  }

  // 4. 트랜잭션
  const now = new Date();
  let body: ApiSaveResult;
  try {
    body = await prisma.$transaction(async (tx) => {
      // 가장 먼저 잠근다 — 같은 사용자의 그날 일기 쓰기를 한 줄로 세우고,
      // insertPhotoRows의 orderIndex 계산(_max)도 이 잠금에 기댄다.
      await lockUserDiaries(tx, userId);

      // 같은 키가 동시에 들어왔다면 앞선 요청이 잠금을 풀 때 이미 기록했다.
      const raced = await storedResponse(tx, userId, input.idempotencyKey);
      if (raced) throw new StopSave({ status: 200, body: raced });

      const cur = await tx.diary.findFirstOrThrow({
        where: { id: diaryId, userId },
        select: DIARY_STATE,
      });
      const decision = decideSave(input, stateOf(cur));

      let result: ApiSaveResult["result"];
      switch (decision.kind) {
        case "conflict":
        case "invalid":
          throw new StopSave(refuse(decision, cur.title));
        case "write-body":
          await tx.diary.update({
            where: { id: diaryId },
            data: {
              title: input.title!,
              content: input.content,
              source: "pickle",
              contentEditedAt: now,
            },
          });
          await foldNotes(tx, diaryId, input.foldNoteIds, now);
          result = "created";
          break;
        case "replace-body": {
          // 조건부 update — 다시 읽은 뒤에도 잠금 밖의 쓰기(웹 수정 등)가 끼어들 수 있다.
          // source는 바꾸지 않는다(처음 쓴 곳 기록).
          const { count } = await tx.diary.updateMany({
            where: { id: diaryId, userId, updatedAt: input.baseUpdatedAt! },
            data: {
              previousContent: cur.content,
              previousChangedAt: now,
              content: input.content,
              contentEditedAt: now,
              ...(input.title ? { title: input.title } : {}),
            },
          });
          if (count === 0) {
            throw new StopSave(refuse({ kind: "conflict", code: "DIARY_CHANGED" }, cur.title));
          }
          await foldNotes(tx, diaryId, input.foldNoteIds, now);
          result = "replaced";
          break;
        }
        case "revert-body": {
          // replace와 같은 조건부 update. 맞바꾸기라 한 번 더 부르면 다시 원래대로(redo).
          const { count } = await tx.diary.updateMany({
            where: {
              id: diaryId,
              userId,
              updatedAt: input.baseUpdatedAt!,
              previousContent: { not: null },
            },
            data: {
              content: cur.previousContent!,
              previousContent: cur.content,
              previousChangedAt: now,
              contentEditedAt: now,
              ...(input.title ? { title: input.title } : {}),
            },
          });
          if (count === 0) {
            throw new StopSave(refuse({ kind: "conflict", code: "DIARY_CHANGED" }, cur.title));
          }
          // 직전 본문 변경(replace·AI 정리)이 접은 메모는 foldedAt = previousChangedAt이다.
          // 메모가 안 들어간 옛 본문으로 돌아가니 그 메모를 다시 살린다 — 안 그러면 화면에서 사라진다.
          if (cur.previousChangedAt) {
            await tx.diaryFragment.updateMany({
              where: { diaryId, kind: "text", foldedAt: cur.previousChangedAt },
              data: { foldedAt: null },
            });
          }
          result = "reverted";
          break;
        }
        case "append-photos":
          result = "appended";
          break;
      }

      if (paths.length > 0) {
        await insertPhotoRows(
          tx,
          userId,
          paths.map((storagePath, i) => ({
            diaryId,
            storagePath,
            sizeBytes: input.photos[i].size,
            exif: null,
          })),
        );
      }

      const after = await tx.diary.findUniqueOrThrow({
        where: { id: diaryId },
        select: { updatedAt: true, _count: { select: { images: true } } },
      });
      const saved: ApiSaveResult = {
        ok: true,
        diaryId,
        dateKey: input.dateKey,
        result,
        imageCount: after._count.images,
        updatedAt: after.updatedAt.toISOString(),
        url: `${origin}/diary/${diaryId}`,
      };
      await tx.apiIdempotencyKey.create({
        data: { userId, key: input.idempotencyKey, response: saved },
      });
      return saved;
    });
  } catch (e) {
    // 5. 롤백됐으니 올린 파일을 지운다(Plan 02 규약: 고아를 남기지 않는다).
    await deleteUploaded(paths);
    if (e instanceof StopSave) return e.outcome;
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const stored = await storedResponse(prisma, userId, input.idempotencyKey);
      if (stored) return { status: 200, body: stored };
    }
    throw e;
  }

  // 6. 저장은 이미 성공 — 재임베딩은 실패해도 삼킨다.
  await reembedDiaryWithFragments(diaryId);
  return { status: 200, body };
}
