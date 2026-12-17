import { beforeEach, describe, expect, it, vi } from "vitest";

const download = vi.fn();
const upload = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => ({ download, upload }) } }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "key";

import { ImageRejectedError, loadUploadedImages, saveImage, StagedPhoto } from "./index";

const UUID = "123e4567-e89b-12d3-a456-426614174000";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

beforeEach(() => {
  download.mockReset();
  upload.mockReset();
});

describe("loadUploadedImages", () => {
  it("본인 폴더의 jpeg를 검증해 StagedPhoto로 돌려준다", async () => {
    download.mockResolvedValue({ data: new Blob([JPEG]), error: null });
    const [p] = await loadUploadedImages("u1", [`u1/${UUID}.jpg`]);
    expect(p).toBeInstanceOf(StagedPhoto);
    expect(p.storagePath).toBe(`u1/${UUID}.jpg`);
    expect(p.type).toBe("image/jpeg");
    expect(p.size).toBe(JPEG.length);
  });

  it("남의 폴더·서버가 정하지 않은 모양의 경로는 읽지도 않고 거절", async () => {
    await expect(loadUploadedImages("u1", [`u2/${UUID}.jpg`])).rejects.toBeInstanceOf(ImageRejectedError);
    await expect(loadUploadedImages("u1", ["u1/../u2/x.jpg"])).rejects.toBeInstanceOf(ImageRejectedError);
    await expect(loadUploadedImages("u1", [`u1/${UUID}.svg`])).rejects.toBeInstanceOf(ImageRejectedError);
    expect(download).not.toHaveBeenCalled();
  });

  it("내용이 확장자와 다르면 거절", async () => {
    download.mockResolvedValue({ data: new Blob([PNG_BYTES]), error: null });
    await expect(loadUploadedImages("u1", [`u1/${UUID}.jpg`])).rejects.toBeInstanceOf(ImageRejectedError);
  });

  it("파일이 없으면 거절이 아닌 스토리지 오류", async () => {
    download.mockResolvedValue({ data: null, error: { message: "not found" } });
    const e = await loadUploadedImages("u1", [`u1/${UUID}.jpg`]).catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(ImageRejectedError);
  });
});

describe("saveImage(StagedPhoto)", () => {
  it("다시 올리지 않고 경로만 돌려준다", async () => {
    const p = new StagedPhoto(Buffer.from(JPEG), "image/jpeg", `u1/${UUID}.jpg`);
    expect(await saveImage(p, "u1")).toBe(`u1/${UUID}.jpg`);
    expect(upload).not.toHaveBeenCalled();
  });

  it("다른 사용자 경로면 거절", async () => {
    const p = new StagedPhoto(Buffer.from(JPEG), "image/jpeg", `u2/${UUID}.jpg`);
    await expect(saveImage(p, "u1")).rejects.toBeInstanceOf(ImageRejectedError);
  });
});
