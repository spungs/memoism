import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { toApiDiaryRead } from "./read";

const O = "http://localhost:3000";
type Diary = NonNullable<Parameters<typeof toApiDiaryRead>[1]>;

const f = (
  id: string,
  kind: string,
  content: string | null,
  createdAt: string,
  foldedAt: Date | null,
) => ({ id, kind, content, createdAt: new Date(createdAt), foldedAt });

const diary = (over: Partial<Diary> = {}): Diary => ({
  id: "d1",
  title: "제목",
  content: "본문",
  source: "manual",
  updatedAt: new Date("2026-12-15T13:20:11.123Z"),
  _count: { images: 2 },
  previousContent: null,
  fragments: [],
  ...over,
});

describe("toApiDiaryRead", () => {
  it("일기가 없으면 exists:false", () => {
    expect(toApiDiaryRead("2026-12-15", null, O)).toEqual({ dateKey: "2026-12-15", exists: false });
  });

  it("notes는 안 합친 글 조각만 시간순, 사진 조각·합친 조각·빈 조각 제외", () => {
    const r = toApiDiaryRead(
      "2026-12-15",
      diary({
        fragments: [
          f("b", "text", "저녁", "2026-12-15T11:00:00Z", null),
          f("a", "text", "아침", "2026-12-15T00:00:00Z", null),
          f("p", "photo", null, "2026-12-15T01:00:00Z", null),
          f("x", "text", "합침", "2026-12-15T02:00:00Z", new Date()),
          f("e", "text", "  ", "2026-12-15T03:00:00Z", null),
        ],
      }),
      O,
    );
    expect(r.exists && r.notes.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("같은 시각 조각은 id 순으로 고정", () => {
    const r = toApiDiaryRead(
      "2026-12-15",
      diary({
        fragments: [
          f("z", "text", "Z", "2026-12-15T00:00:00Z", null),
          f("m", "text", "M", "2026-12-15T00:00:00Z", null),
        ],
      }),
      O,
    );
    expect(r.exists && r.notes.map((n) => n.id)).toEqual(["m", "z"]);
  });

  it("notes 시각은 밀리초까지 ISO", () => {
    const r = toApiDiaryRead(
      "2026-12-15",
      diary({ fragments: [f("a", "text", "아침", "2026-12-15T00:00:00.456Z", null)] }),
      O,
    );
    expect(r.exists && r.notes[0]).toEqual({
      id: "a",
      text: "아침",
      createdAt: "2026-12-15T00:00:00.456Z",
    });
  });

  it("updatedAt은 밀리초까지 ISO", () => {
    const r = toApiDiaryRead("2026-12-15", diary(), O);
    expect(r.exists && r.updatedAt).toBe("2026-12-15T13:20:11.123Z");
  });

  it("url은 origin + /diary/{id}, imageCount·source 전달", () => {
    const r = toApiDiaryRead("2026-12-15", diary(), O);
    expect(r.exists && r.url).toBe("http://localhost:3000/diary/d1");
    expect(r.exists && r.imageCount).toBe(2);
    expect(r.exists && r.source).toBe("manual");
  });

  it("조각만 있는 일기(제목·본문 빈)는 exists:true, hasContent:false", () => {
    const r = toApiDiaryRead(
      "2026-12-15",
      diary({
        title: "",
        content: "",
        fragments: [f("a", "text", "메모", "2026-12-15T00:00:00Z", null)],
      }),
      O,
    );
    expect(r.exists).toBe(true);
    expect(r.exists && r.hasContent).toBe(false);
    expect(r.exists && r.notes).toHaveLength(1);
  });

  it("본문은 있고 조각이 없으면 notes:[] 와 hasContent:true", () => {
    const r = toApiDiaryRead("2026-12-15", diary(), O);
    expect(r.exists && r.hasContent).toBe(true);
    expect(r.exists && r.notes).toEqual([]);
  });

  it("canRevert는 직전 본문(previousContent)이 있을 때만 true", () => {
    const no = toApiDiaryRead("2026-12-15", diary(), O);
    const yes = toApiDiaryRead("2026-12-15", diary({ previousContent: "옛 본문" }), O);
    expect(no.exists && no.canRevert).toBe(false);
    expect(yes.exists && yes.canRevert).toBe(true);
  });
});
