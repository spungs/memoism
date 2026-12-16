/**
 * 월별 목록·사진 주소 API(listMonthForApi, photosForApi) 검증 — **로컬 DB(:5433)** 에 진짜로 쓰고 지운다.
 * 앱 달력(getDiariesForMonth)·그날 일기 선택(findDiaryForDate)과 같은 결과인지 대조한다.
 * 저장소는 mock(서명 주소를 `https://signed/<경로>`로 돌려준다).
 *
 *   pnpm vitest run --config vitest.manual.config.ts src/lib/api-diary/list.manual.test.ts
 *
 * 안전장치
 *   - DATABASE_URL이 localhost:5433이 아니면 파일 전체를 중단한다(운영 DB 보호).
 *   - 계정은 환경 변수 MANUAL_TEST_EMAIL(없으면 API_TOKEN_ALLOWED_EMAILS가 한 명일 때 그 사람)의
 *     로컬 테스트 계정이다. 2001-02월 칸만 쓴다. 시작할 때 그 달에 일기가 있으면 중단한다.
 *   - afterAll: 시작 검사를 통과한 실행만 그 달의 일기(사진 행은 cascade)를 지운다.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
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
});

vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return {
    ...actual,
    getSignedUrlsByPath: vi.fn(async (paths: string[]) => {
      return new Map(paths.map((p) => [p, `https://signed/${p}`]));
    }),
  };
});

import { prisma } from "@/lib/db";
import { diaryCreatedAtForDateKey, kstMonthRangeUtc } from "@/lib/diary/kst";
import { findDiaryForDate, getDiariesForMonth } from "@/lib/diary/queries";
import { listMonthForApi } from "./list";
import { photosForApi } from "./photos";

const RANGE = kstMonthRangeUtc(2001, 2);
const WHERE_RANGE = { gte: RANGE.startUtc, lt: RANGE.endUtc };

let userId = "";
let rangeOwned = false;

function testEmail(): string {
  const explicit = process.env.MANUAL_TEST_EMAIL?.trim();
  if (explicit) return explicit;
  const allowed = (process.env.API_TOKEN_ALLOWED_EMAILS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (allowed.length !== 1) {
    throw new Error("MANUAL_TEST_EMAIL을 지정하세요(API_TOKEN_ALLOWED_EMAILS가 한 명이 아님)");
  }
  return allowed[0];
}

const at = (dateKey: string) => diaryCreatedAtForDateKey(dateKey, new Date());

beforeAll(async () => {
  const user = await prisma.user.findUniqueOrThrow({ where: { email: testEmail() }, select: { id: true } });
  userId = user.id;
  const leftovers = await prisma.diary.count({ where: { userId, createdAt: WHERE_RANGE } });
  if (leftovers > 0) {
    throw new Error(`2001-02월 칸에 일기가 ${leftovers}개 있어 중단합니다 — 지난 실행의 잔여물인지 확인하세요`);
  }
  rangeOwned = true;

  // 2001-02-01: 사진 2장(orderIndex 1, 0 순서로 넣는다), 02-28: 일기, 02-10: 빈 일기 먼저 + 내용 있는 일기
  const first = await prisma.diary.create({
    data: { userId, title: "첫날", content: "첫날 본문", createdAt: at("2001-02-01") },
  });
  await prisma.diaryImage.create({
    data: { diaryId: first.id, storagePath: `${userId}/x1.jpg`, orderIndex: 1 },
  });
  await prisma.diaryImage.create({
    data: { diaryId: first.id, storagePath: `${userId}/x0.jpg`, orderIndex: 0 },
  });
  await prisma.diary.create({
    data: { userId, title: "말일", content: "말일 본문", createdAt: at("2001-02-28") },
  });
  await prisma.diary.create({
    data: { userId, title: "", content: "", createdAt: at("2001-02-10") },
  });
  await prisma.diary.create({
    data: { userId, title: "열흘", content: "열흘 본문", createdAt: at("2001-02-10") },
  });
});

afterAll(async () => {
  if (rangeOwned) {
    await prisma.diary.deleteMany({ where: { userId, createdAt: WHERE_RANGE } });
  }
  await prisma.$disconnect();
});

describe("listMonthForApi / photosForApi (로컬 DB)", () => {
  it("2001-02 목록에 02-01·02-28이 있고 이웃 달 목록엔 없다", async () => {
    const feb = await listMonthForApi(userId, "2001-02", 2001, 2);
    const keys = feb.diaries.map((d) => d.dateKey);
    expect(keys).toContain("2001-02-01");
    expect(keys).toContain("2001-02-28");
    for (const [key, y, m] of [["2001-01", 2001, 1], ["2001-03", 2001, 3]] as const) {
      const other = await listMonthForApi(userId, key, y, m);
      expect(other.diaries.map((d) => d.dateKey)).not.toContain("2001-02-01");
      expect(other.diaries.map((d) => d.dateKey)).not.toContain("2001-02-28");
    }
  });

  it("빈 일기와 내용 있는 일기가 한 날에 있으면 항목 1개, findDiaryForDate와 같은 일기", async () => {
    const feb = await listMonthForApi(userId, "2001-02", 2001, 2);
    const items = feb.diaries.filter((d) => d.dateKey === "2001-02-10");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("열흘");
    const picked = await findDiaryForDate(userId, "2001-02-10");
    expect(picked).not.toBeNull();
    const diary = await prisma.diary.findUniqueOrThrow({ where: { id: picked!.id }, select: { title: true } });
    expect(diary.title).toBe(items[0].title);
  });

  it("목록의 날짜 집합 == 앱 달력(getDiariesForMonth)의 days 키 집합", async () => {
    const feb = await listMonthForApi(userId, "2001-02", 2001, 2);
    const cal = await getDiariesForMonth(userId, 2001, 2);
    expect(new Set(feb.diaries.map((d) => d.dateKey))).toEqual(new Set(Object.keys(cal.days)));
  });

  it("photosForApi는 orderIndex 순으로 서명 주소를 준다", async () => {
    const out = await photosForApi(userId, "2001-02-01");
    expect(out.dateKey).toBe("2001-02-01");
    expect(out.photos.map((p) => p.url)).toEqual([
      `https://signed/${userId}/x0.jpg`,
      `https://signed/${userId}/x1.jpg`,
    ]);
  });
});
