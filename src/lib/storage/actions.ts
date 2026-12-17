"use server";

import { getSession } from "@/lib/auth/session";
import { UNAUTHORIZED_MESSAGE } from "@/lib/auth/unauthorized";
import { MAX_IMAGES_PER_REQUEST } from "@/lib/diary/limits";
import {
  createUploadTarget,
  getSignedUrlsForOwner,
  isAllowedImageType,
  MAX_IMAGE_BYTES,
} from "./index";
import { assertStorageQuota, STORAGE_FULL_MSG } from "./quota";

// 검토 게이트가 한 번에 요청하는 최대 path 수 = 요청당 사진 상한.
// 별도 숫자로 두면 상한을 올렸을 때 검토 화면만 조용히 깨진다.
const MAX_PATHS = MAX_IMAGES_PER_REQUEST;

export type SignedUrlsResult =
  | { ok: true; urls: (string | null)[] }
  | { ok: false; error: string };

/**
 * Diary 미리보기·검토 게이트가 storagePath들에 대한 signed URL을 받기 위한 server action.
 *   - 세션 검증
 *   - 본인 storagePath만 통과 (getSignedUrlsForOwner)
 *   - 최대 10개 path
 */
export async function getDiaryImageSignedUrls(
  storagePaths: string[],
): Promise<SignedUrlsResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: UNAUTHORIZED_MESSAGE };

  if (!Array.isArray(storagePaths)) {
    return { ok: false, error: "잘못된 요청 형식" };
  }
  if (storagePaths.length === 0) {
    return { ok: true, urls: [] };
  }
  if (storagePaths.length > MAX_PATHS) {
    return { ok: false, error: `한 번에 최대 ${MAX_PATHS}개까지 가능합니다` };
  }
  if (!storagePaths.every((p) => typeof p === "string" && p.length > 0)) {
    return { ok: false, error: "잘못된 storage path" };
  }

  const urls = await getSignedUrlsForOwner(storagePaths, session.userId);
  return { ok: true, urls };
}

export type UploadTargetsResult =
  | { ok: true; targets: { path: string; signedUrl: string }[] }
  | { ok: false; error: string };

/**
 * 브라우저가 사진을 버킷에 직접 올릴 서명된 주소를 사진 수만큼 발급한다.
 * 사진이 서버(Server Action 4MB·Vercel 4.5MB 본문 한도)를 거치지 않게 하려는 것.
 *
 * 형식·크기·쿼터는 여기서 미리 걸러 친절하게 알리고, 실제 판정은 저장할 때
 * (`claimUploadedPhotos` → 쿼터) 다시 한다 — 여기 적힌 값은 브라우저가 보낸 것이다.
 */
export async function requestPhotoUploadTargets(
  files: { type: string; size: number }[],
): Promise<UploadTargetsResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: UNAUTHORIZED_MESSAGE };

  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, error: "잘못된 요청 형식" };
  }
  if (files.length > MAX_IMAGES_PER_REQUEST) {
    return { ok: false, error: `사진은 한 번에 ${MAX_IMAGES_PER_REQUEST}장까지 올릴 수 있어요` };
  }
  let total = 0;
  for (const f of files) {
    if (!f || typeof f.size !== "number" || !isAllowedImageType(f.type)) {
      return { ok: false, error: `지원하지 않는 이미지 형식입니다: ${f?.type}` };
    }
    if (f.size <= 0 || f.size > MAX_IMAGE_BYTES) {
      return { ok: false, error: "이미지는 10MB 이하만 업로드할 수 있습니다." };
    }
    total += f.size;
  }
  const quota = await assertStorageQuota(session.userId, total);
  if (!quota.ok) return { ok: false, error: STORAGE_FULL_MSG };

  try {
    const targets = await Promise.all(
      files.map((f) => createUploadTarget(session.userId, f.type as Parameters<typeof createUploadTarget>[1])),
    );
    return { ok: true, targets };
  } catch (e) {
    console.error("[storage] upload targets failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: "사진을 올리지 못했어요. 잠시 후 다시 시도해주세요." };
  }
}
