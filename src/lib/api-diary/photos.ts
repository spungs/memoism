import "server-only";
import { prisma } from "@/lib/db";
import { findDiaryForDate } from "@/lib/diary/queries";
import { getSignedUrlsByPath, SIGNED_URL_TTL_SECONDS } from "@/lib/storage";

export type ApiPhoto = { id: string; url: string; expiresAt: string };
export type ApiPhotos = { dateKey: string; photos: ApiPhoto[] };

type ImageRow = { id: string; storagePath: string };

/** 순수 변환. 입력 순서를 유지하고, 남의 경로·서명 안 된 사진은 뺀다. */
export function toApiPhotos(
  dateKey: string,
  userId: string,
  images: ImageRow[],
  urls: Map<string, string>,
  signedAt: Date,
): ApiPhotos {
  const expiresAt = new Date(signedAt.getTime() + SIGNED_URL_TTL_SECONDS * 1000).toISOString();
  const photos: ApiPhoto[] = [];
  for (const image of images) {
    if (!image.storagePath.startsWith(`${userId}/`)) continue;
    const url = urls.get(image.storagePath);
    if (!url) continue;
    photos.push({ id: image.id, url, expiresAt });
  }
  return { dateKey, photos };
}

export async function photosForApi(userId: string, dateKey: string): Promise<ApiPhotos> {
  const diary = await findDiaryForDate(userId, dateKey);
  if (!diary || diary.empty) return { dateKey, photos: [] };

  const images = await prisma.diaryImage.findMany({
    where: { diaryId: diary.id },
    orderBy: { orderIndex: "asc" },
    select: { id: true, storagePath: true },
  });
  const own = images.filter((i) => i.storagePath.startsWith(`${userId}/`));
  const signedAt = new Date();
  const urls = await getSignedUrlsByPath(own.map((i) => i.storagePath));
  return toApiPhotos(dateKey, userId, own, urls, signedAt);
}
