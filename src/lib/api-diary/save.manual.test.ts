/**
 * 저장 API(saveDiaryFromApi) 통합 검증 — **로컬 DB(:5433)** 에 진짜로 쓰고 지운다.
 *
 * 로컬 Supabase Storage에 닿지 않아(.env.local의 옛 프로젝트) 스모크 스크립트로는 사진
 * 경로를 못 본다. 그래서 스토리지는 mock(가짜 경로·삭제 스파이), 재임베딩도 mock(Gemini
 * 호출 없음)으로 두고, 트랜잭션·보상 삭제·용량 카운터·멱등 키는 실제 DB로 확인한다.
 *
 *   pnpm vitest run --config vitest.manual.config.ts src/lib/api-diary/save.manual.test.ts
 *
 * 안전장치
 *   - DATABASE_URL이 localhost:5433이 아니면 파일 전체를 중단한다(운영 DB 보호).
 *   - 로컬 테스트 계정(local-test@memoism.test)의 2001-01-01~06 칸만 쓴다. 시작할 때 그
 *     칸에 일기가 있으면 중단한다(남의 데이터를 지우지 않는다).
 *   - afterAll: 시작 검사를 통과했을 때만(= 그 칸이 비어 있던 실행만) 그 칸의 일기(조각·
 *     사진 행은 cascade)와 이번 실행의 멱등 키를 지우고 storageUsedBytes를 시작 값으로
 *     되돌린다. 검사에 걸려 중단했으면 아무것도 지우거나 되돌리지 않는다.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => {
  // .env.local이 우선 — loadEnvFile은 이미 있는 값을 덮지 않으므로 먼저 읽는다.
  for (const f of [".env.local", ".env"]) {
    try {
      process.loadEnvFile(f);
    } catch {
      // 파일이 없으면 넘어간다
    }
  }
  const raw = process.env.DATABASE_URL ?? "";
  let target = "";
  try {
    const u = new URL(raw);
    target = `${u.hostname}:${u.port}`;
  } catch {
    target = "(파싱 불가)";
  }
  if (target !== "localhost:5433" && target !== "127.0.0.1:5433") {
    throw new Error(`로컬 DB(:5433)가 아니라서 중단합니다: ${target}`);
  }
  return {
    saved: [] as string[],
    deleteImage: vi.fn(async (path: string) => {
      void path;
    }),
    // 업로드 도중 끼어드는 동시 수정을 흉내 낼 때 쓴다.
    onSave: null as null | (() => Promise<void>),
  };
});

vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return {
    ...actual,
    saveImage: vi.fn(async (_file: File, ownerId: string) => {
      const path = `${ownerId}/manual-save-${crypto.randomUUID()}.jpg`;
      hoisted.saved.push(path);
      if (hoisted.onSave) await hoisted.onSave();
      return path;
    }),
    deleteImage: hoisted.deleteImage,
  };
});

vi.mock("@/lib/diary/fragment-embed", () => ({
  reembedDiaryWithFragments: vi.fn(async () => {}),
}));

import { prisma } from "@/lib/db";
import { diaryCreatedAtForDateKey, kstDayRangeFromKey } from "@/lib/diary/kst";
import { readDiaryForApi } from "./read";
import { saveDiaryFromApi } from "./save";
import type { SaveInput } from "./schemas";

const EMAIL = "local-test@memoism.test";
const D1 = "2001-01-01";
const D2 = "2001-01-02";
const D3 = "2001-01-03";
const D4 = "2001-01-04";
const D5 = "2001-01-05";
const D6 = "2001-01-06";
const RANGE = {
  gte: kstDayRangeFromKey("2001-01-01").startUtc,
  lt: kstDayRangeFromKey("2001-01-06").endUtc,
};
const RUN = `manual-save-${Date.now()}`;
const ORIGIN = "http://localhost:3000";
const UNKNOWN_ID = "00000000-0000-0000-0000-000000000000";

let userId = "";
let storageBefore = BigInt(0);
// 시작 검사(칸이 비어 있음)를 통과해야 true — 그래야 afterAll이 그 칸을 이번 실행 것으로 보고 치운다.
let rangeOwned = false;

const photo = (bytes: number) =>
  new File([new Uint8Array(bytes)], "p.jpg", { type: "image/jpeg" });

function input(over: Partial<SaveInput> & Pick<SaveInput, "dateKey" | "mode">): SaveInput {
  return {
    title: null,
    content: "",
    baseUpdatedAt: null,
    foldNoteIds: [],
    photos: [],
    idempotencyKey: `${RUN}-${crypto.randomUUID()}`,
    ...over,
  };
}

async function storageUsed(): Promise<bigint> {
  const c = await prisma.character.findUniqueOrThrow({
    where: { userId },
    select: { storageUsedBytes: true },
  });
  return c.storageUsedBytes;
}

async function diaryOn(dateKey: string) {
  const { startUtc, endUtc } = kstDayRangeFromKey(dateKey);
  return prisma.diary.findFirstOrThrow({
    where: { userId, createdAt: { gte: startUtc, lt: endUtc } },
    include: { images: true, fragments: true },
  });
}

beforeAll(async () => {
  const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL }, select: { id: true } });
  userId = user.id;
  const leftovers = await prisma.diary.count({ where: { userId, createdAt: RANGE } });
  if (leftovers > 0) {
    throw new Error(`2001-01-01~06 칸에 일기가 ${leftovers}개 있어 중단합니다 — 지난 실행의 잔여물인지 확인하세요`);
  }
  storageBefore = await storageUsed();
  rangeOwned = true;
});

afterAll(async () => {
  if (rangeOwned) {
    await prisma.diary.deleteMany({ where: { userId, createdAt: RANGE } });
    await prisma.apiIdempotencyKey.deleteMany({ where: { userId, key: { startsWith: RUN } } });
    await prisma.character.update({ where: { userId }, data: { storageUsedBytes: storageBefore } });
  }
  await prisma.$disconnect();
});

/** 메이로만 기록한 날: 제목·본문이 빈 일기(source "chat") + 아직 안 합쳐진 글 조각 하나. */
async function seedNotesOnlyDay(dateKey: string, note: string) {
  const diary = await prisma.diary.create({
    data: {
      userId,
      title: "",
      content: "",
      source: "chat",
      createdAt: diaryCreatedAtForDateKey(dateKey, new Date()),
    },
  });
  const fragment = await prisma.diaryFragment.create({
    data: { diaryId: diary.id, kind: "text", content: note },
  });
  return { diary, fragment };
}

beforeEach(() => {
  hoisted.onSave = null;
  hoisted.deleteImage.mockClear();
});

describe("saveDiaryFromApi (로컬 DB)", () => {
  let createKey = "";
  let createBody: unknown = null;

  it("(i) create + 사진 2장 → created, imageCount 2, 용량 카운터 증가", async () => {
    const before = await storageUsed();
    const req = input({
      dateKey: D1,
      mode: "create",
      title: "피클 제목",
      content: "피클 본문",
      photos: [photo(1000), photo(2000)],
    });
    createKey = req.idempotencyKey;
    const out = await saveDiaryFromApi(userId, req, ORIGIN);

    expect(out.status).toBe(200);
    if (out.status !== 200) return;
    createBody = out.body;
    expect(out.body).toMatchObject({ ok: true, dateKey: D1, result: "created", imageCount: 2 });
    expect(out.body.url).toBe(`${ORIGIN}/diary/${out.body.diaryId}`);

    const d = await diaryOn(D1);
    expect(d.id).toBe(out.body.diaryId);
    expect(d.title).toBe("피클 제목");
    expect(d.content).toBe("피클 본문");
    expect(d.source).toBe("pickle");
    expect(d.contentEditedAt).not.toBeNull();
    expect(d.images.map((i) => i.orderIndex).sort()).toEqual([0, 1]);
    expect(d.updatedAt.toISOString()).toBe(out.body.updatedAt);
    expect(await storageUsed()).toBe(before + BigInt(3000));

    const idem = await prisma.apiIdempotencyKey.findUniqueOrThrow({
      where: { userId_key: { userId, key: createKey } },
    });
    expect(idem.response).toEqual(out.body);
  });

  it("(iv) 같은 멱등 키 재전송 → 같은 응답, 아무것도 새로 안 씀", async () => {
    const savedBefore = hoisted.saved.length;
    const storage = await storageUsed();
    const out = await saveDiaryFromApi(
      userId,
      input({
        dateKey: D1,
        mode: "create",
        title: "피클 제목",
        content: "피클 본문",
        photos: [photo(1000), photo(2000)],
        idempotencyKey: createKey,
      }),
      ORIGIN,
    );
    expect(out).toEqual({ status: 200, body: createBody });
    expect(hoisted.saved.length).toBe(savedBefore); // 업로드 안 함
    const d = await diaryOn(D1);
    expect(d.images).toHaveLength(2);
    expect(await storageUsed()).toBe(storage);
  });

  it("create를 본문 있는 날에 → 409 DIARY_EXISTS + 기존 제목, 업로드 없음", async () => {
    const savedBefore = hoisted.saved.length;
    const out = await saveDiaryFromApi(
      userId,
      input({ dateKey: D1, mode: "create", title: "다른 제목", content: "다른 본문", photos: [photo(10)] }),
      ORIGIN,
    );
    expect(out).toMatchObject({
      status: 409,
      code: "DIARY_EXISTS",
      error: "이미 이 날 일기가 있어요. 읽어 와서 합쳐 다시 쓸게요.",
      extra: { title: "피클 제목" },
    });
    expect(hoisted.saved.length).toBe(savedBefore);
  });

  it("(ii) append 빈 content + 사진 1장 → appended, 글 조각 없음, imageCount 3", async () => {
    const before = await diaryOn(D1);
    const out = await saveDiaryFromApi(
      userId,
      input({ dateKey: D1, mode: "append", content: "", photos: [photo(500)] }),
      ORIGIN,
    );
    expect(out.status).toBe(200);
    if (out.status !== 200) return;
    expect(out.body).toMatchObject({ result: "appended", imageCount: 3 });

    const d = await diaryOn(D1);
    expect(d.fragments).toHaveLength(0);
    expect(d.images).toHaveLength(3);
    expect(Math.max(...d.images.map((i) => i.orderIndex))).toBe(2);
    expect(d.content).toBe(before.content);
    // append는 일기 버전(updatedAt)을 바꾸지 않는다 — 읽어 둔 버전으로 replace할 수 있어야 한다.
    expect(d.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it("append 글 → 400, 메모 조각을 만들지 않고 업로드도 안 함", async () => {
    const out = await saveDiaryFromApi(
      userId,
      input({ dateKey: D2, mode: "create", title: "둘째 날", content: "둘째 날 본문" }),
      ORIGIN,
    );
    expect(out.status).toBe(200);
    const savedBefore = hoisted.saved.length;
    const app = await saveDiaryFromApi(
      userId,
      input({ dateKey: D2, mode: "append", title: "저녁", content: "떡볶이 먹었다", photos: [photo(300)] }),
      ORIGIN,
    );
    expect(app).toEqual({
      status: 400,
      code: "INVALID_INPUT",
      error: "글은 덧붙일 수 없어요. 그날 일기를 읽어 와서 합쳐 다시 써 주세요",
    });
    expect(hoisted.saved.length).toBe(savedBefore);
    const d = await diaryOn(D2);
    expect(d.content).toBe("둘째 날 본문");
    expect(d.fragments).toHaveLength(0);
    expect(d.images).toHaveLength(0);

    // (v)가 쓰는 "다른 일기의 메모" — 메이로 남긴 조각처럼 직접 만든다.
    await prisma.diaryFragment.create({
      data: { diaryId: d.id, kind: "text", content: "저녁\n떡볶이 먹었다" },
    });
  });

  it("(iii-a) 옛 버전으로 replace + 사진 → 409 DIARY_CHANGED, 업로드 전에 거절", async () => {
    const before = await diaryOn(D1);
    const savedBefore = hoisted.saved.length;
    const out = await saveDiaryFromApi(
      userId,
      input({
        dateKey: D1,
        mode: "replace",
        content: "옛 버전으로 덮기",
        baseUpdatedAt: new Date(before.updatedAt.getTime() - 1),
        photos: [photo(700)],
      }),
      ORIGIN,
    );
    expect(out).toMatchObject({
      status: 409,
      code: "DIARY_CHANGED",
      error: "그사이 이 날 일기가 바뀌었어요. 다시 불러와서 합칠게요.",
    });
    expect(hoisted.saved.length).toBe(savedBefore);
    expect((await diaryOn(D1)).content).toBe(before.content);
  });

  it("(iii-b) 업로드하는 사이 일기가 바뀜 → 409 DIARY_CHANGED, 올린 사진 삭제, 아무것도 안 바뀜", async () => {
    const before = await diaryOn(D1);
    const storage = await storageUsed();
    const req = input({
      dateKey: D1,
      mode: "replace",
      content: "덮으면 안 되는 본문",
      baseUpdatedAt: before.updatedAt, // 사전 판정은 통과하는 버전
      photos: [photo(700)],
    });
    // 업로드 도중 메모이즘에서 직접 고친 것처럼 버전만 올린다(본문은 그대로).
    hoisted.onSave = async () => {
      await prisma.diary.update({ where: { id: before.id }, data: { updatedAt: new Date() } });
    };
    const out = await saveDiaryFromApi(userId, req, ORIGIN);

    expect(out).toMatchObject({ status: 409, code: "DIARY_CHANGED" });
    const uploaded = hoisted.saved.at(-1);
    expect(hoisted.deleteImage).toHaveBeenCalledWith(uploaded);
    const d = await diaryOn(D1);
    expect(d.images).toHaveLength(3);
    expect(d.images.some((i) => i.storagePath === uploaded)).toBe(false);
    expect(d.content).toBe(before.content);
    expect(d.previousContent).toBe(before.previousContent);
    expect(await storageUsed()).toBe(storage);
    const idem = await prisma.apiIdempotencyKey.findUnique({
      where: { userId_key: { userId, key: req.idempotencyKey } },
    });
    expect(idem).toBeNull();
  });

  it("(v) replace 성공 → 되돌리기 슬롯, source 유지, 이 일기 메모만 합쳐짐 / 재전송은 같은 응답", async () => {
    // 메모이즘에서 직접 쓴 일기 + 메모 하나
    const manual = await prisma.diary.create({
      data: {
        userId,
        title: "직접 쓴 제목",
        content: "직접 쓴 본문",
        source: "manual",
        createdAt: diaryCreatedAtForDateKey(D3, new Date()),
      },
    });
    const note = await prisma.diaryFragment.create({
      data: { diaryId: manual.id, kind: "text", content: "점심엔 국수" },
    });
    const otherNote = (await diaryOn(D2)).fragments[0];
    expect(otherNote).toBeDefined();

    const req = input({
      dateKey: D3,
      mode: "replace",
      content: "직접 쓴 본문 + 점심엔 국수",
      baseUpdatedAt: manual.updatedAt,
      foldNoteIds: [note.id, otherNote.id, UNKNOWN_ID],
    });
    const out = await saveDiaryFromApi(userId, req, ORIGIN);
    expect(out.status).toBe(200);
    if (out.status !== 200) return;
    expect(out.body).toMatchObject({ result: "replaced", diaryId: manual.id, imageCount: 0 });

    const d = await diaryOn(D3);
    expect(d.content).toBe("직접 쓴 본문 + 점심엔 국수");
    expect(d.title).toBe("직접 쓴 제목"); // 제목을 안 보내면 유지
    expect(d.previousContent).toBe("직접 쓴 본문");
    expect(d.previousChangedAt).not.toBeNull();
    expect(d.contentEditedAt).not.toBeNull();
    expect(d.source).toBe("manual");
    expect(d.updatedAt.getTime()).toBeGreaterThan(manual.updatedAt.getTime());
    expect(d.fragments.find((f) => f.id === note.id)?.foldedAt).not.toBeNull();
    const other = await prisma.diaryFragment.findUniqueOrThrow({ where: { id: otherNote.id } });
    expect(other.foldedAt).toBeNull();

    // 성공한 replace를 다시 보내도 DIARY_CHANGED가 아니라 같은 응답
    const again = await saveDiaryFromApi(userId, req, ORIGIN);
    expect(again).toEqual(out);
    expect((await diaryOn(D3)).previousContent).toBe("직접 쓴 본문");
  });

  it("revert: (v)의 합치기를 되돌림 → 본문 맞바꿈, 접힌 메모 다시 살아남, canRevert / 옛 버전·직전 본문 없음은 409", async () => {
    const r = await readDiaryForApi(userId, D3, ORIGIN);
    expect(r.exists && r.canRevert).toBe(true);
    if (!r.exists) return;

    // 옛 버전 → DIARY_CHANGED, 아무것도 안 바뀜
    const stale = await saveDiaryFromApi(
      userId,
      input({ dateKey: D3, mode: "revert", baseUpdatedAt: new Date(Date.parse(r.updatedAt) - 1) }),
      ORIGIN,
    );
    expect(stale).toMatchObject({ status: 409, code: "DIARY_CHANGED" });
    expect((await diaryOn(D3)).content).toBe("직접 쓴 본문 + 점심엔 국수");

    const out = await saveDiaryFromApi(
      userId,
      input({ dateKey: D3, mode: "revert", title: "되돌린 제목", baseUpdatedAt: new Date(r.updatedAt) }),
      ORIGIN,
    );
    expect(out).toMatchObject({ status: 200, body: { result: "reverted" } });
    const d = await diaryOn(D3);
    expect(d.content).toBe("직접 쓴 본문");
    expect(d.previousContent).toBe("직접 쓴 본문 + 점심엔 국수");
    expect(d.title).toBe("되돌린 제목");
    // (v)에서 접힌 "점심엔 국수" 메모가 다시 안 합쳐진 메모로
    const after = await readDiaryForApi(userId, D3, ORIGIN);
    expect(after.exists && after.notes.map((n) => n.text)).toEqual(["점심엔 국수"]);

    // 직전 본문이 없는 일기(D2: create만 함) → NOTHING_TO_REVERT
    const r2 = await readDiaryForApi(userId, D2, ORIGIN);
    if (!r2.exists) throw new Error("D2 없음");
    expect(r2.canRevert).toBe(false);
    const none = await saveDiaryFromApi(
      userId,
      input({ dateKey: D2, mode: "revert", baseUpdatedAt: new Date(r2.updatedAt) }),
      ORIGIN,
    );
    expect(none).toEqual({ status: 409, code: "NOTHING_TO_REVERT", error: "되돌릴 이전 내용이 없어요" });
  });

  it("빈 날 create 제목 없음 → 400, 업로드 없음", async () => {
    const savedBefore = hoisted.saved.length;
    const out = await saveDiaryFromApi(
      userId,
      input({ dateKey: D4, mode: "create", title: null, content: "본문", photos: [photo(10)] }),
      ORIGIN,
    );
    expect(out).toMatchObject({
      status: 400,
      code: "INVALID_INPUT",
      error: "일기 제목이 필요해요. 제목을 지어서 다시 보내주세요",
    });
    expect(hoisted.saved.length).toBe(savedBefore);
  });

  let d5NoteId = "";

  it("메모만 있는 날 create → 본문 쓰기(source pickle), 메모는 그대로 안 합쳐진 채", async () => {
    const { diary, fragment } = await seedNotesOnlyDay(D5, "아침에 산책");
    d5NoteId = fragment.id;

    const out = await saveDiaryFromApi(
      userId,
      input({ dateKey: D5, mode: "create", title: "다섯째 날", content: "피클로 쓴 본문" }),
      ORIGIN,
    );
    expect(out.status).toBe(200);
    if (out.status !== 200) return;
    expect(out.body).toMatchObject({ result: "created", diaryId: diary.id });

    const d = await diaryOn(D5);
    expect(d.title).toBe("다섯째 날");
    expect(d.content).toBe("피클로 쓴 본문");
    expect(d.source).toBe("pickle");
    expect(d.fragments.map((f) => [f.id, f.foldedAt])).toEqual([[fragment.id, null]]);

    const read = await readDiaryForApi(userId, D5, ORIGIN);
    expect(read).toMatchObject({ exists: true, hasContent: true });
    if (!read.exists) return;
    expect(read.notes.map((n) => n.id)).toEqual([fragment.id]);
  });

  it("메모만 있는 날 replace + foldNoteIds → 본문 쓰기, 이 일기 메모만 합쳐짐, GET notes 비어 있음", async () => {
    const { diary, fragment } = await seedNotesOnlyDay(D6, "점심엔 김밥");
    expect(d5NoteId).not.toBe("");

    // 본문이 없으니 baseUpdatedAt 없이 보낸다(create처럼 본문 쓰기).
    const out = await saveDiaryFromApi(
      userId,
      input({
        dateKey: D6,
        mode: "replace",
        title: "여섯째 날",
        content: "점심엔 김밥을 먹었다",
        foldNoteIds: [fragment.id, d5NoteId, UNKNOWN_ID],
      }),
      ORIGIN,
    );
    expect(out.status).toBe(200);
    if (out.status !== 200) return;
    expect(out.body).toMatchObject({ result: "created", diaryId: diary.id });

    const d = await diaryOn(D6);
    expect(d.title).toBe("여섯째 날");
    expect(d.content).toBe("점심엔 김밥을 먹었다");
    expect(d.source).toBe("pickle");
    expect(d.fragments.find((f) => f.id === fragment.id)?.foldedAt).not.toBeNull();
    // 다른 날 일기의 메모 id는 조용히 무시
    const other = await prisma.diaryFragment.findUniqueOrThrow({ where: { id: d5NoteId } });
    expect(other.foldedAt).toBeNull();

    const read = await readDiaryForApi(userId, D6, ORIGIN);
    expect(read).toMatchObject({ exists: true, hasContent: true, notes: [] });
  });
});
