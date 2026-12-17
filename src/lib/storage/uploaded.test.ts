import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: { diaryImage: { count: vi.fn() } } }));
vi.mock("./index", () => {
  class ImageRejectedError extends Error {}
  return { loadUploadedImages: vi.fn(), ImageRejectedError };
});

import { prisma } from "@/lib/db";
import { ImageRejectedError, loadUploadedImages } from "./index";
import { claimUploadedPhotos } from "./uploaded";

const countMock = vi.mocked(prisma.diaryImage.count);
const loadMock = vi.mocked(loadUploadedImages);
const paths = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => `u/${i}.jpg`));

beforeEach(() => {
  countMock.mockReset();
  countMock.mockResolvedValue(0);
  loadMock.mockReset();
  loadMock.mockResolvedValue([]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("claimUploadedPhotos", () => {
  it("필드가 없거나 빈 배열이면 사진 0장", async () => {
    expect(await claimUploadedPhotos("u", null)).toEqual({ ok: true, photos: [] });
    expect(await claimUploadedPhotos("u", "[]")).toEqual({ ok: true, photos: [] });
    expect(loadMock).not.toHaveBeenCalled();
  });

  it("깨진 JSON·문자열 아닌 항목은 거절", async () => {
    expect((await claimUploadedPhotos("u", "[1,")).ok).toBe(false);
    expect((await claimUploadedPhotos("u", "[1]")).ok).toBe(false);
  });

  it("20장 초과는 거절, 20장은 통과", async () => {
    expect(await claimUploadedPhotos("u", paths(21))).toEqual({
      ok: false,
      error: "사진은 한 번에 20장까지 올릴 수 있어요",
    });
    expect((await claimUploadedPhotos("u", paths(20))).ok).toBe(true);
  });

  it("같은 경로가 두 번이면 거절", async () => {
    const r = await claimUploadedPhotos("u", JSON.stringify(["u/a.jpg", "u/a.jpg"]));
    expect(r.ok).toBe(false);
    expect(loadMock).not.toHaveBeenCalled();
  });

  it("이미 일기에 붙은 경로가 섞이면 읽지 않고 거절", async () => {
    countMock.mockResolvedValue(1);
    const r = await claimUploadedPhotos("u", paths(2));
    expect(r).toEqual({ ok: false, error: "이미 저장된 사진이 섞여 있어요" });
    expect(loadMock).not.toHaveBeenCalled();
  });

  it("파일 거절은 그 문구 그대로, 그 밖의 실패는 일반 문구", async () => {
    loadMock.mockRejectedValueOnce(new ImageRejectedError("손상"));
    expect(await claimUploadedPhotos("u", paths(1))).toEqual({ ok: false, error: "손상" });
    loadMock.mockRejectedValueOnce(new Error("network"));
    expect(await claimUploadedPhotos("u", paths(1))).toEqual({
      ok: false,
      error: "사진을 불러오지 못했어요. 다시 시도해주세요.",
    });
  });
});
