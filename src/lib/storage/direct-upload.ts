import { requestPhotoUploadTargets } from "./actions";

/** 브라우저 → 버킷 직접 업로드 중 실패. 메시지는 그대로 사용자에게 보여줘도 된다. */
export class DirectUploadError extends Error {}

const UPLOAD_FAILED_MSG = "사진을 올리지 못했어요. 잠시 후 다시 시도해주세요.";
const CONCURRENCY = 4;

/**
 * 사진을 서버를 거치지 않고 버킷에 직접 올리고, 저장 요청에 실을 경로를 같은 순서로 돌려준다.
 * 중간에 실패하면 이미 올라간 파일은 남는다 — 일기에 안 붙었으니 고아 GC가 지운다.
 */
export async function uploadPhotosDirect(
  files: File[],
  signal?: AbortSignal,
): Promise<string[]> {
  if (files.length === 0) return [];
  const res = await requestPhotoUploadTargets(
    files.map((f) => ({ type: f.type, size: f.size })),
  );
  if (!res.ok) throw new DirectUploadError(res.error);

  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const i = next++;
      // storage-js uploadToSignedUrl과 같은 모양(multipart, 덮어쓰기 금지).
      const body = new FormData();
      body.append("cacheControl", "3600");
      body.append("", files[i]);
      const put = await fetch(res.targets[i].signedUrl, {
        method: "PUT",
        headers: { "x-upsert": "false" },
        body,
        signal,
      });
      if (!put.ok) throw new DirectUploadError(UPLOAD_FAILED_MSG);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker));
  return res.targets.map((t) => t.path);
}
