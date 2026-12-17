import "server-only";
import { prisma } from "@/lib/db";
import { MAX_IMAGES_PER_REQUEST } from "@/lib/diary/limits";
import { ImageRejectedError, loadUploadedImages, type StagedPhoto } from "./index";

export type ClaimResult =
  | { ok: true; photos: StagedPhoto[] }
  | { ok: false; error: string };

const CLAIM_FAILED_MSG = "사진을 불러오지 못했어요. 다시 시도해주세요.";

/**
 * 폼 필드(JSON 배열)로 온, 브라우저가 직접 올린 사진 경로를 받아들인다.
 * 필드가 없거나 비면 사진 0장이다.
 *
 * 이미 일기에 붙은 경로는 거절한다 — 받아들이면 한 파일을 두 행이 나눠 갖고, 저장이
 * 실패했을 때의 보상 삭제가 다른 일기의 사진을 지운다.
 */
export async function claimUploadedPhotos(
  userId: string,
  raw: FormDataEntryValue | null,
): Promise<ClaimResult> {
  if (raw === null || raw === "") return { ok: true, photos: [] };
  let paths: unknown;
  try {
    paths = typeof raw === "string" ? JSON.parse(raw) : null;
  } catch {
    paths = null;
  }
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) {
    return { ok: false, error: "사진 정보 형식이 잘못됐어요" };
  }
  if (paths.length > MAX_IMAGES_PER_REQUEST) {
    return { ok: false, error: `사진은 한 번에 ${MAX_IMAGES_PER_REQUEST}장까지 올릴 수 있어요` };
  }
  if (new Set(paths).size !== paths.length) {
    return { ok: false, error: "같은 사진이 두 번 들어 있어요" };
  }
  if (paths.length === 0) return { ok: true, photos: [] };

  const taken = await prisma.diaryImage.count({ where: { storagePath: { in: paths } } });
  if (taken > 0) return { ok: false, error: "이미 저장된 사진이 섞여 있어요" };

  try {
    return { ok: true, photos: await loadUploadedImages(userId, paths) };
  } catch (e) {
    if (e instanceof ImageRejectedError) return { ok: false, error: e.message };
    console.error("[uploaded] claim failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: CLAIM_FAILED_MSG };
  }
}
