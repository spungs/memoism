import { beforeEach, describe, expect, it, vi } from "vitest";

const { findDiaryForDate, getSignedUrlsByPath, findMany } = vi.hoisted(() => ({
  findDiaryForDate: vi.fn(),
  getSignedUrlsByPath: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { diaryImage: { findMany } } }));
vi.mock("@/lib/diary/queries", () => ({ findDiaryForDate }));
vi.mock("@/lib/storage", () => ({ getSignedUrlsByPath, SIGNED_URL_TTL_SECONDS: 3600 }));

import { photosForApi, toApiPhotos } from "./photos";

const img = (id: string, storagePath: string) => ({ id, storagePath });
const signedAt = new Date("2026-12-16T00:00:00.000Z");

describe("toApiPhotos", () => {
  it("남의 prefix를 빼고 입력 순서를 유지하며 url 그대로", () => {
    const urls = new Map([
      ["u1/a.jpg", "https://s/a"],
      ["u2/b.jpg", "https://s/b"],
      ["u1/c.jpg", "https://s/c"],
    ]);
    const r = toApiPhotos(
      "2026-12-16",
      "u1",
      [img("1", "u1/a.jpg"), img("2", "u2/b.jpg"), img("3", "u1/c.jpg")],
      urls,
      signedAt,
    );
    expect(r.dateKey).toBe("2026-12-16");
    expect(r.photos.map((p) => [p.id, p.url])).toEqual([
      ["1", "https://s/a"],
      ["3", "https://s/c"],
    ]);
  });

  it("urls에 없는 사진은 뺀다", () => {
    const urls = new Map([["u1/a.jpg", "https://s/a"]]);
    const r = toApiPhotos("2026-12-16", "u1", [img("1", "u1/a.jpg"), img("3", "u1/c.jpg")], urls, signedAt);
    expect(r.photos.map((p) => p.id)).toEqual(["1"]);
  });

  it("expiresAt = signedAt + 1시간", () => {
    const r = toApiPhotos("2026-12-16", "u1", [img("1", "u1/a.jpg")], new Map([["u1/a.jpg", "x"]]), signedAt);
    expect(r.photos[0].expiresAt).toBe("2026-12-16T01:00:00.000Z");
  });

  it("사진 0개", () => {
    expect(toApiPhotos("2026-12-16", "u1", [], new Map(), signedAt)).toEqual({
      dateKey: "2026-12-16",
      photos: [],
    });
  });
});

describe("photosForApi", () => {
  beforeEach(() => vi.clearAllMocks());

  it("일기 없음 → []", async () => {
    findDiaryForDate.mockResolvedValue(null);
    expect(await photosForApi("u1", "2026-12-16")).toEqual({ dateKey: "2026-12-16", photos: [] });
    expect(getSignedUrlsByPath).not.toHaveBeenCalled();
  });

  it("빈 일기 → 서명 호출 없이 []", async () => {
    findDiaryForDate.mockResolvedValue({ id: "d1", empty: true });
    expect(await photosForApi("u1", "2026-12-16")).toEqual({ dateKey: "2026-12-16", photos: [] });
    expect(getSignedUrlsByPath).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  it("남의 prefix 경로는 서명 요청에 안 들어간다", async () => {
    findDiaryForDate.mockResolvedValue({ id: "d1", empty: false });
    findMany.mockResolvedValue([img("1", "u1/a.jpg"), img("2", "u2/b.jpg")]);
    getSignedUrlsByPath.mockResolvedValue(new Map([["u1/a.jpg", "https://s/a"]]));
    const r = await photosForApi("u1", "2026-12-16");
    expect(getSignedUrlsByPath).toHaveBeenCalledWith(["u1/a.jpg"]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { diaryId: "d1" }, orderBy: { orderIndex: "asc" } }),
    );
    expect(r.photos.map((p) => p.id)).toEqual(["1"]);
  });

  it("서명 실패(빈 Map) → photos []", async () => {
    findDiaryForDate.mockResolvedValue({ id: "d1", empty: false });
    findMany.mockResolvedValue([img("1", "u1/a.jpg")]);
    getSignedUrlsByPath.mockResolvedValue(new Map());
    expect(await photosForApi("u1", "2026-12-16")).toEqual({ dateKey: "2026-12-16", photos: [] });
  });
});
