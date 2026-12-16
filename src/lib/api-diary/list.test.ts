import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { previewOf, toApiMonthList } from "./list";

type Row = Parameters<typeof toApiMonthList>[1][number];

const frag = (id: string, createdAt: string, content: string, foldedAt: Date | null = null) => ({
  id,
  kind: "text",
  content,
  createdAt: new Date(createdAt),
  foldedAt,
});

const row = (id: string, createdAt: string, over: Partial<Row> = {}): Row => ({
  id,
  title: `제목-${id}`,
  content: "본문",
  createdAt: new Date(createdAt),
  _count: { images: 0 },
  fragments: [],
  ...over,
});

describe("previewOf", () => {
  it("공백을 접고 trim", () => {
    expect(previewOf("  첫 줄\n둘째 줄 ", [])).toBe("첫 줄 둘째 줄");
  });
  it("80자 초과는 자르고 말줄임, 정확히 80자는 그대로", () => {
    expect(previewOf("가".repeat(81), [])).toBe("가".repeat(80) + "…");
    expect(previewOf("가".repeat(80), [])).toBe("가".repeat(80));
  });
  it("본문이 비면 첫 메모, 없으면 빈 문자열", () => {
    expect(previewOf("", [{ text: "메모" }])).toBe("메모");
    expect(previewOf(" ", [])).toBe("");
  });
});

describe("toApiMonthList", () => {
  it("같은 KST 날짜는 첫 행만", () => {
    const r = toApiMonthList("2026-12", [
      row("d-a", "2026-12-15T01:00:00Z"),
      row("d-b", "2026-12-15T05:00:00Z"),
    ]);
    expect(r.diaries).toEqual([
      { dateKey: "2026-12-15", title: "제목-d-a", preview: "본문", imageCount: 0 },
    ]);
  });

  it("dateKey 오름차순, imageCount는 _count.images", () => {
    const r = toApiMonthList("2026-12", [
      row("a", "2026-12-03T01:00:00Z", { _count: { images: 3 } }),
      row("b", "2026-12-20T01:00:00Z"),
    ]);
    expect(r.month).toBe("2026-12");
    expect(r.diaries.map((d) => d.dateKey)).toEqual(["2026-12-03", "2026-12-20"]);
    expect(r.diaries[0].imageCount).toBe(3);
  });

  it("본문 빈 행 + 접힌 메모만이면 preview 빈 문자열", () => {
    const r = toApiMonthList("2026-12", [
      row("a", "2026-12-03T01:00:00Z", {
        content: "",
        fragments: [frag("f1", "2026-12-03T02:00:00Z", "접힘", new Date())],
      }),
    ]);
    expect(r.diaries[0].preview).toBe("");
  });

  it("본문 빈 행 + 안 접힌 메모 둘이면 더 이른 메모", () => {
    const r = toApiMonthList("2026-12", [
      row("a", "2026-12-03T01:00:00Z", {
        content: "",
        fragments: [
          frag("f2", "2026-12-03T05:00:00Z", "나중"),
          frag("f1", "2026-12-03T02:00:00Z", "먼저"),
        ],
      }),
    ]);
    expect(r.diaries[0].preview).toBe("먼저");
  });
});
