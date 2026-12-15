import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { deleteImage, ImageRejectedError, saveImage } from "@/lib/storage";
import { assertStorageQuota, STORAGE_FULL_MSG } from "@/lib/storage/quota";
import { getOrCreateDiaryForDate } from "./queries";
// EXIF 입력 타입은 auto-generate가 단일 출처다(preview-generate도 같은 걸 쓴다).
// 같은 모양을 여기 또 선언하면 이름만 같은 타입이 둘이 되어 import 출처가 헷갈린다.
import type { ClientExif } from "./auto-generate";

export type CaptureEntry = {
  dateKey: string;
  diaryId: string;
  imageIds: string[];
};

/** 사진 저장 실패 안내. 오류 원문 대신 이 문구를 준다(메이 채팅·밀린 날 채우기 공용). */
export const PHOTO_SAVE_FAILED_MSG = "사진을 저장하지 못했어요. 잠시 후 다시 시도해주세요.";

export type UploadPhotosResult =
  | { ok: true; paths: string[]; addBytes: number }
  | { ok: false; error: string; code: "STORAGE_FULL" | "IMAGE_REJECTED" | "FAILED" };

/** 업로드된 파일 보상 삭제. 실패는 로그만 남긴다(호출자의 에러 경로를 가리지 않는다). */
export async function deleteUploaded(paths: string[]): Promise<void> {
  await Promise.all(
    paths.map(async (path) => {
      try {
        await deleteImage(path);
      } catch (e) {
        console.error("[capture-photos] compensate delete failed:", e instanceof Error ? e.message : e);
      }
    }),
  );
}

/**
 * 쿼터 판정 → 순서대로 업로드. 중간에 실패하면 이미 올린 것을 전부 지운다.
 *
 * Plan 02 쿼터 규약: 업로드 **전** 판정 → 업로드 → insert와 카운터 증분을
 * **한 트랜잭션**(`insertPhotoRows`) → 실패 시 업로드분 보상 삭제(`deleteUploaded`).
 */
export async function uploadPhotos(userId: string, photos: File[]): Promise<UploadPhotosResult> {
  const addBytes = photos.reduce((sum, p) => sum + p.size, 0);
  if (addBytes > 0) {
    const quota = await assertStorageQuota(userId, addBytes);
    if (!quota.ok) return { ok: false, code: "STORAGE_FULL", error: STORAGE_FULL_MSG };
  }

  const paths: string[] = [];
  try {
    for (const p of photos) paths.push(await saveImage(p, userId));
  } catch (e) {
    await deleteUploaded(paths);
    // 원문(스토리지 오류)은 로그에만 — 메이 채팅에 그대로 남았다(점검 M3).
    console.error("[capture-photos] upload failed:", e instanceof Error ? e.message : e);
    // 파일 자체 문제(형식·크기·손상)는 다시 보내도 같다 — "잠시 후 다시"가 아니라 원인을 알린다.
    if (e instanceof ImageRejectedError) return { ok: false, code: "IMAGE_REJECTED", error: e.message };
    return { ok: false, code: "FAILED", error: PHOTO_SAVE_FAILED_MSG };
  }
  return { ok: true, paths, addBytes };
}

/**
 * 업로드된 사진의 DiaryImage 행을 넣고 카운터를 올린다 — **호출자의 트랜잭션 안에서**.
 * orderIndex는 일기별로 트랜잭션 안에서 기존 최대값 다음부터 주어진 순서대로 이어 붙인다.
 * 반환: diaryId → 새 image id 목록.
 */
export async function insertPhotoRows(
  tx: Prisma.TransactionClient,
  userId: string,
  rows: { diaryId: string; storagePath: string; sizeBytes: number; exif: ClientExif | null }[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const nextOrder = new Map<string, number>();
  let totalBytes = 0;
  for (const r of rows) {
    if (!nextOrder.has(r.diaryId)) {
      const agg = await tx.diaryImage.aggregate({
        where: { diaryId: r.diaryId },
        _max: { orderIndex: true },
      });
      nextOrder.set(r.diaryId, (agg._max.orderIndex ?? -1) + 1);
    }
    const order = nextOrder.get(r.diaryId)!;
    nextOrder.set(r.diaryId, order + 1);
    const row = await tx.diaryImage.create({
      data: {
        diaryId: r.diaryId,
        storagePath: r.storagePath,
        sizeBytes: r.sizeBytes,
        exifTakenAt: r.exif?.takenAt ? new Date(r.exif.takenAt) : null,
        exifLat: r.exif?.lat ?? null,
        exifLng: r.exif?.lng ?? null,
        orderIndex: order,
      },
      select: { id: true },
    });
    out.set(r.diaryId, [...(out.get(r.diaryId) ?? []), row.id]);
    totalBytes += r.sizeBytes;
  }
  // 카운터는 총합 1회만 증분한다(같은 사용자라 일기가 갈려도 총량은 하나).
  if (totalBytes > 0) {
    await tx.character.update({
      where: { userId },
      data: { storageUsedBytes: { increment: BigInt(totalBytes) } },
    });
  }
  return out;
}

/**
 * 채팅으로 받은 사진을 **각자의 날짜** 일기에 DiaryImage로 저장한다.
 * `photos[i]`는 `dateKeys[i]`로 간다 — 여러 날 사진을 한 날에 몰지 않는다.
 *
 * 사진 조각(DiaryFragment.kind="photo")은 만들지 않는다 — 쿼터·GC·EXIF·캐러셀이
 * 전부 DiaryImage 기준으로 이미 완성돼 있어 인프라를 두 벌로 만들지 않는다.
 *
 * 쿼터 규약은 `uploadPhotos` 참고.
 */
export async function savePhotosByDate(
  userId: string,
  photos: File[],
  exifs: ClientExif[],
  dateKeys: string[],
): Promise<
  { ok: true; entries: CaptureEntry[] } | { ok: false; error: string }
> {
  const up = await uploadPhotos(userId, photos);
  if (!up.ok) return { ok: false, error: up.error };
  const uploaded = up.paths;

  // 날짜별 컨테이너를 **트랜잭션 밖에서** 확보한다(get-or-create가 자체 쓰기를 한다).
  const uniqueDates = [...new Set(dateKeys)];
  const diaryIdByDate = new Map<string, string>();
  try {
    for (const d of uniqueDates) {
      const { id } = await getOrCreateDiaryForDate(userId, d);
      diaryIdByDate.set(d, id);
    }
  } catch (e) {
    // 예전엔 업로드 전에 던졌다 — 던지는 동작은 그대로 두고 올린 파일만 치운다.
    await deleteUploaded(uploaded);
    throw e;
  }

  try {
    const idsByDiary = await prisma.$transaction((tx) =>
      insertPhotoRows(
        tx,
        userId,
        uploaded.map((storagePath, i) => ({
          diaryId: diaryIdByDate.get(dateKeys[i])!,
          storagePath,
          sizeBytes: photos[i].size,
          exif: exifs[i] ?? null,
        })),
      ),
    );

    const entries: CaptureEntry[] = uniqueDates.map((d) => ({
      dateKey: d,
      diaryId: diaryIdByDate.get(d)!,
      imageIds: idsByDiary.get(diaryIdByDate.get(d)!) ?? [],
    }));
    return { ok: true, entries };
  } catch (e) {
    // DB 실패 시 업로드분 보상 삭제 (Plan 02 규약: 고아를 남기지 않는다)
    await deleteUploaded(uploaded);
    console.error("[capture-photos] save failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: PHOTO_SAVE_FAILED_MSG };
  }
}
