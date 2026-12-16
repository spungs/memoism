import { describe, expect, it } from "vitest";
import { parseApiDateKey, parseApiMonth, parseSaveForm } from "./schemas";
import { decideSave } from "./decide";

const now = new Date("2026-12-15T03:00:00Z"); // KST 12/15 12:00
const photo = () => new File([new Uint8Array(10)], "a.jpg", { type: "image/jpeg" });

function form(over: Record<string, string | File | File[] | null> = {}): FormData {
  const base: Record<string, string | File | File[] | null> = {
    dateKey: "2026-12-15",
    mode: "create",
    title: "제목",
    content: "본문",
    idempotencyKey: "k1",
  };
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...base, ...over })) {
    if (v === null) continue;
    if (Array.isArray(v)) v.forEach((f) => fd.append(k, f));
    else fd.append(k, v);
  }
  return fd;
}

describe("parseApiDateKey", () => {
  it("현지 오늘이 KST 내일이어도 허용, 그다음 날은 거부", () => {
    expect(parseApiDateKey("2026-12-16", now)).toEqual({ ok: true, dateKey: "2026-12-16" });
    expect(parseApiDateKey("2026-12-17", now)).toEqual({
      ok: false,
      error: "미래 날짜에는 일기를 쓸 수 없어요",
    });
  });
  it("달력에 없는 날짜·형식 오류는 거부", () => {
    expect(parseApiDateKey("2026-02-31", now)).toEqual({
      ok: false,
      error: "날짜 형식이 올바르지 않아요",
    });
    expect(parseApiDateKey("어제", now).ok).toBe(false);
  });
});

describe("parseSaveForm", () => {
  it("정상 입력", () => {
    const r = parseSaveForm(form({ photos: [photo()] }), now);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.input).toMatchObject({
        dateKey: "2026-12-15",
        mode: "create",
        title: "제목",
        content: "본문",
        baseUpdatedAt: null,
        foldNoteIds: [],
        idempotencyKey: "k1",
      });
      expect(r.input.photos).toHaveLength(1);
    }
  });

  it("'   ' 제목은 null로", () => {
    const r = parseSaveForm(form({ title: "   " }), now);
    expect(r.ok && r.input.title).toBeNull();
  });

  it("제목·내용은 trim", () => {
    const r = parseSaveForm(form({ title: "  a  ", content: "\n b \n" }), now);
    expect(r.ok && [r.input.title, r.input.content]).toEqual(["a", "b"]);
  });

  it("공백뿐인 제목의 create는 제목 누락으로 판단", () => {
    const r = parseSaveForm(form({ title: "   " }), now);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(decideSave(r.input, { hasContent: false, hasPreviousContent: false, updatedAt: now })).toEqual({
        kind: "invalid",
        error: "일기 제목이 필요해요. 제목을 지어서 다시 보내주세요",
      });
    }
  });

  it("미래 날짜는 거부", () => {
    expect(parseSaveForm(form({ dateKey: "2026-12-17" }), now)).toEqual({
      ok: false,
      error: "미래 날짜에는 일기를 쓸 수 없어요",
    });
  });

  it("mode=revert 통과", () => {
    const r = parseSaveForm(form({ mode: "revert", title: "", content: "" }), now);
    expect(r.ok && r.input.mode).toBe("revert");
  });

  it("mode 누락·오류는 거부", () => {
    const msg = "저장 방식(mode)은 create, replace, append, revert 중 하나여야 해요";
    expect(parseSaveForm(form({ mode: "overwrite" }), now)).toEqual({ ok: false, error: msg });
    expect(parseSaveForm(form({ mode: null }), now)).toEqual({ ok: false, error: msg });
  });

  it("idempotencyKey 누락·100자 초과는 거부", () => {
    const msg = "idempotencyKey가 필요해요";
    expect(parseSaveForm(form({ idempotencyKey: null }), now)).toEqual({ ok: false, error: msg });
    expect(parseSaveForm(form({ idempotencyKey: "" }), now)).toEqual({ ok: false, error: msg });
    expect(parseSaveForm(form({ idempotencyKey: "x".repeat(101) }), now)).toEqual({ ok: false, error: msg });
    expect(parseSaveForm(form({ idempotencyKey: "x".repeat(100) }), now).ok).toBe(true);
  });

  it("제목 200자 초과는 기존 문구", () => {
    expect(parseSaveForm(form({ title: "가".repeat(201) }), now)).toEqual({
      ok: false,
      error: "제목은 200자 이내여야 합니다",
    });
  });

  it("baseUpdatedAt은 오프셋 표기가 달라도 같은 순간이면 통과", () => {
    const updatedAt = new Date("2026-12-15T13:20:11.123Z");
    const r = parseSaveForm(
      form({ mode: "replace", baseUpdatedAt: "2026-12-15T22:20:11.123+09:00" }),
      now,
    );
    expect(r.ok && decideSave(r.input, { hasContent: true, hasPreviousContent: false, updatedAt })).toEqual({
      kind: "replace-body",
    });
  });

  it("깨진 baseUpdatedAt은 400 사유 (throw 없음)", () => {
    expect(parseSaveForm(form({ baseUpdatedAt: "어제" }), now)).toEqual({
      ok: false,
      error: "baseUpdatedAt 형식이 올바르지 않아요",
    });
  });

  it("빈 문자열 baseUpdatedAt은 없음으로 취급", () => {
    const r = parseSaveForm(form({ baseUpdatedAt: "" }), now);
    expect(r.ok && r.input.baseUpdatedAt).toBeNull();
  });

  it("foldNoteIds 파싱", () => {
    const r = parseSaveForm(form({ foldNoteIds: '["a","b"]' }), now);
    expect(r.ok && r.input.foldNoteIds).toEqual(["a", "b"]);
  });

  it("깨진 foldNoteIds JSON → 400", () => {
    const msg = "foldNoteIds 형식이 올바르지 않아요";
    expect(parseSaveForm(form({ foldNoteIds: "[1," }), now)).toEqual({ ok: false, error: msg });
    expect(parseSaveForm(form({ foldNoteIds: "[1,2]" }), now)).toEqual({ ok: false, error: msg });
    expect(parseSaveForm(form({ foldNoteIds: '{"a":1}' }), now)).toEqual({ ok: false, error: msg });
    const many = JSON.stringify(Array.from({ length: 201 }, (_, i) => `n${i}`));
    expect(parseSaveForm(form({ foldNoteIds: many }), now)).toEqual({ ok: false, error: msg });
  });

  it("사진 10장 초과는 거부", () => {
    const eleven = Array.from({ length: 11 }, photo);
    expect(parseSaveForm(form({ photos: eleven }), now)).toEqual({
      ok: false,
      error: "사진은 한 번에 10장까지 보낼 수 있어요",
    });
    expect(parseSaveForm(form({ photos: eleven.slice(0, 10) }), now).ok).toBe(true);
  });

  it("File이 아닌 photos 항목은 무시", () => {
    const fd = form({ photos: [photo()] });
    fd.append("photos", "not-a-file");
    const r = parseSaveForm(fd, now);
    expect(r.ok && r.input.photos).toHaveLength(1);
  });
});

describe("parseApiMonth", () => {
  it("YYYY-MM을 받는다", () => {
    expect(parseApiMonth("2026-12")).toEqual({ ok: true, year: 2026, month: 12, monthKey: "2026-12" });
  });
  it.each(["2026-13", "2026-1", "", null, "2026-12-01"])("%s는 거절", (raw) => {
    expect(parseApiMonth(raw)).toEqual({ ok: false, error: "month는 YYYY-MM 형식이어야 해요" });
  });
});
