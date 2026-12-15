import { beforeEach, describe, expect, it, vi } from "vitest";

// IO(스토리지·쿼터·DB)는 모듈째 대체한다.
vi.mock("@/lib/storage", () => {
  class ImageRejectedError extends Error {}
  return { saveImage: vi.fn(), deleteImage: vi.fn(), ImageRejectedError };
});
vi.mock("@/lib/storage/quota", () => ({
  assertStorageQuota: vi.fn(),
  STORAGE_FULL_MSG: "저장 공간이 가득 찼어요.",
}));
vi.mock("@/lib/db", () => ({ prisma: { $transaction: vi.fn() } }));
vi.mock("./queries", () => ({ getOrCreateDiaryForDate: vi.fn() }));

import { prisma } from "@/lib/db";
import { deleteImage, ImageRejectedError, saveImage } from "@/lib/storage";
import { assertStorageQuota, STORAGE_FULL_MSG } from "@/lib/storage/quota";
import {
  insertPhotoRows,
  PHOTO_SAVE_FAILED_MSG,
  savePhotosByDate,
  uploadPhotos,
} from "./capture-photos";
import { getOrCreateDiaryForDate } from "./queries";

const saveImageMock = vi.mocked(saveImage);
const deleteImageMock = vi.mocked(deleteImage);
const quotaMock = vi.mocked(assertStorageQuota);
const getOrCreateMock = vi.mocked(getOrCreateDiaryForDate);
const transactionMock = vi.mocked(prisma.$transaction);

const file = (size: number) => ({ size }) as unknown as File;

beforeEach(() => {
  saveImageMock.mockReset();
  deleteImageMock.mockReset();
  quotaMock.mockReset();
  quotaMock.mockResolvedValue({ ok: true } as never);
  getOrCreateMock.mockReset();
  transactionMock.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("uploadPhotos", () => {
  it("쿼터 초과면 업로드하지 않고 STORAGE_FULL", async () => {
    quotaMock.mockResolvedValue({ ok: false, used: 1, limit: 1 } as never);
    const r = await uploadPhotos("u", [file(10)]);
    expect(r).toEqual({ ok: false, code: "STORAGE_FULL", error: STORAGE_FULL_MSG });
    expect(saveImageMock).not.toHaveBeenCalled();
  });

  it("두 번째 업로드가 실패하면 첫 번째를 지우고 FAILED", async () => {
    saveImageMock.mockResolvedValueOnce("u/a.jpg").mockRejectedValueOnce(new Error("net"));
    const r = await uploadPhotos("u", [file(10), file(20)]);
    expect(r).toMatchObject({ ok: false, code: "FAILED", error: PHOTO_SAVE_FAILED_MSG });
    expect(deleteImageMock).toHaveBeenCalledWith("u/a.jpg");
  });

  it("파일 거절은 그 문구 그대로 IMAGE_REJECTED", async () => {
    saveImageMock.mockRejectedValueOnce(
      new ImageRejectedError("이미지 파일이 손상되었거나 형식이 일치하지 않아요."),
    );
    expect(await uploadPhotos("u", [file(10)])).toMatchObject({
      code: "IMAGE_REJECTED",
      error: "이미지 파일이 손상되었거나 형식이 일치하지 않아요.",
    });
  });

  it("성공하면 경로와 총 바이트", async () => {
    saveImageMock.mockResolvedValueOnce("u/a.jpg").mockResolvedValueOnce("u/b.jpg");
    expect(await uploadPhotos("u", [file(10), file(20)])).toEqual({
      ok: true,
      paths: ["u/a.jpg", "u/b.jpg"],
      addBytes: 30,
    });
  });

  it("사진이 없으면 쿼터 판정 없이 빈 성공", async () => {
    expect(await uploadPhotos("u", [])).toEqual({ ok: true, paths: [], addBytes: 0 });
    expect(quotaMock).not.toHaveBeenCalled();
  });
});

describe("insertPhotoRows", () => {
  it("일기별로 기존 최대 orderIndex 다음부터 잇고 카운터는 총합 1회 증분", async () => {
    let n = 0;
    const tx = {
      diaryImage: {
        aggregate: vi.fn(async ({ where }: { where: { diaryId: string } }) => ({
          _max: { orderIndex: where.diaryId === "A" ? 2 : null },
        })),
        create: vi
          .fn<(a: { data: { diaryId: string; orderIndex: number } }) => Promise<{ id: string }>>()
          .mockImplementation(async () => ({ id: `img${++n}` })),
      },
      character: { update: vi.fn(async () => ({})) },
    };
    const row = (diaryId: string, sizeBytes: number) => ({
      diaryId,
      storagePath: `u/${diaryId}${sizeBytes}.jpg`,
      sizeBytes,
      exif: null,
    });
    const out = await insertPhotoRows(tx as never, "u", [
      row("A", 10),
      row("B", 20),
      row("A", 30),
    ]);

    const orders = tx.diaryImage.create.mock.calls.map((c) => [c[0].data.diaryId, c[0].data.orderIndex]);
    expect(orders).toEqual([["A", 3], ["B", 0], ["A", 4]]);
    expect(out).toEqual(new Map([["A", ["img1", "img3"]], ["B", ["img2"]]]));
    expect(tx.character.update).toHaveBeenCalledOnce();
    expect(tx.character.update).toHaveBeenCalledWith({
      where: { userId: "u" },
      data: { storageUsedBytes: { increment: BigInt(60) } },
    });
  });

  it("행이 없으면 카운터를 건드리지 않는다", async () => {
    const tx = { diaryImage: {}, character: { update: vi.fn() } };
    expect(await insertPhotoRows(tx as never, "u", [])).toEqual(new Map());
    expect(tx.character.update).not.toHaveBeenCalled();
  });
});

describe("savePhotosByDate", () => {
  type ImageCreate = {
    data: {
      diaryId: string;
      storagePath: string;
      sizeBytes: number;
      exifTakenAt: Date | null;
      exifLat: number | null;
      exifLng: number | null;
      orderIndex: number;
    };
  };

  /** 기존 사진이 없는 일기들 — create마다 img1, img2… 를 돌려준다. */
  function fakeTx() {
    let n = 0;
    return {
      diaryImage: {
        aggregate: vi.fn(async () => ({ _max: { orderIndex: null } })),
        create: vi
          .fn<(a: ImageCreate) => Promise<{ id: string }>>()
          .mockImplementation(async () => ({ id: `img${++n}` })),
      },
      character: { update: vi.fn(async () => ({})) },
    };
  }

  /** $transaction(cb)가 가짜 tx로 콜백을 실행하게 한다. */
  function runTransactionWith(tx: ReturnType<typeof fakeTx>) {
    transactionMock.mockImplementation((async (cb: (t: unknown) => unknown) => cb(tx)) as never);
  }

  const DAY1 = "2026-12-14";
  const DAY2 = "2026-12-15";

  it("두 날짜 사진 → 날짜마다 entry 하나(새 image id), EXIF는 exifTakenAt·exifLat·exifLng로", async () => {
    saveImageMock
      .mockResolvedValueOnce("u/a.jpg")
      .mockResolvedValueOnce("u/b.jpg")
      .mockResolvedValueOnce("u/c.jpg");
    getOrCreateMock.mockImplementation(async (_u, d) => ({ id: d === DAY1 ? "D1" : "D2" }));
    const tx = fakeTx();
    runTransactionWith(tx);

    const r = await savePhotosByDate(
      "u",
      [file(10), file(20), file(30)],
      [
        { takenAt: "2026-12-14T03:00:00.000Z", lat: 37.5, lng: 127.1 },
        { takenAt: null, lat: null, lng: null },
      ], // 셋째 사진은 EXIF 없음
      [DAY1, DAY2, DAY1],
    );

    expect(r).toEqual({
      ok: true,
      entries: [
        { dateKey: DAY1, diaryId: "D1", imageIds: ["img1", "img3"] },
        { dateKey: DAY2, diaryId: "D2", imageIds: ["img2"] },
      ],
    });
    // 날짜별 컨테이너는 고유 날짜마다 한 번
    expect(getOrCreateMock.mock.calls).toEqual([
      ["u", DAY1],
      ["u", DAY2],
    ]);
    expect(tx.diaryImage.create.mock.calls.map((c) => c[0].data)).toEqual([
      {
        diaryId: "D1",
        storagePath: "u/a.jpg",
        sizeBytes: 10,
        exifTakenAt: new Date("2026-12-14T03:00:00.000Z"),
        exifLat: 37.5,
        exifLng: 127.1,
        orderIndex: 0,
      },
      {
        diaryId: "D2",
        storagePath: "u/b.jpg",
        sizeBytes: 20,
        exifTakenAt: null,
        exifLat: null,
        exifLng: null,
        orderIndex: 0,
      },
      {
        diaryId: "D1",
        storagePath: "u/c.jpg",
        sizeBytes: 30,
        exifTakenAt: null,
        exifLat: null,
        exifLng: null,
        orderIndex: 1,
      },
    ]);
    expect(tx.character.update).toHaveBeenCalledWith({
      where: { userId: "u" },
      data: { storageUsedBytes: { increment: BigInt(60) } },
    });
    expect(deleteImageMock).not.toHaveBeenCalled();
  });

  it("그날 일기 확보가 실패하면 올린 파일을 지우고 같은 오류를 다시 던진다", async () => {
    saveImageMock.mockResolvedValueOnce("u/a.jpg").mockResolvedValueOnce("u/b.jpg");
    const boom = new Error("미래 날짜로는 일기를 만들 수 없어요: 2999-01-01");
    getOrCreateMock.mockResolvedValueOnce({ id: "D1" }).mockRejectedValueOnce(boom);

    await expect(
      savePhotosByDate("u", [file(10), file(20)], [], [DAY1, "2999-01-01"]),
    ).rejects.toBe(boom);
    expect(deleteImageMock.mock.calls.map((c) => c[0]).sort()).toEqual(["u/a.jpg", "u/b.jpg"]);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("트랜잭션이 실패하면 올린 파일을 지우고 PHOTO_SAVE_FAILED_MSG", async () => {
    saveImageMock.mockResolvedValueOnce("u/a.jpg").mockResolvedValueOnce("u/b.jpg");
    getOrCreateMock.mockResolvedValue({ id: "D1" });
    transactionMock.mockRejectedValueOnce(new Error("db down"));

    expect(await savePhotosByDate("u", [file(10), file(20)], [], [DAY1, DAY1])).toEqual({
      ok: false,
      error: PHOTO_SAVE_FAILED_MSG,
    });
    expect(deleteImageMock.mock.calls.map((c) => c[0]).sort()).toEqual(["u/a.jpg", "u/b.jpg"]);
  });

  it("쿼터 초과면 STORAGE_FULL_MSG, 업로드·일기 확보·DB 쓰기 없음", async () => {
    quotaMock.mockResolvedValue({ ok: false, used: 1, limit: 1 } as never);

    expect(await savePhotosByDate("u", [file(10)], [], [DAY1])).toEqual({
      ok: false,
      error: STORAGE_FULL_MSG,
    });
    expect(saveImageMock).not.toHaveBeenCalled();
    expect(getOrCreateMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("사진이 없으면 빈 entries로 성공 — 쿼터 판정·업로드·일기 확보·행 추가 없음", async () => {
    const tx = fakeTx();
    runTransactionWith(tx);

    expect(await savePhotosByDate("u", [], [], [])).toEqual({ ok: true, entries: [] });
    expect(quotaMock).not.toHaveBeenCalled();
    expect(saveImageMock).not.toHaveBeenCalled();
    expect(getOrCreateMock).not.toHaveBeenCalled();
    expect(tx.diaryImage.create).not.toHaveBeenCalled();
    expect(tx.character.update).not.toHaveBeenCalled();
  });
});
