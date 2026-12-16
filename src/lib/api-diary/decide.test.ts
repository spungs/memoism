import { describe, expect, it } from "vitest";
import { decideSave, hasContent } from "./decide";

const updatedAt = new Date("2026-12-15T13:20:11.123Z");
const photo = () => new File([new Uint8Array(10)], "a.jpg", { type: "image/jpeg" });
const MISSING_TITLE = "일기 제목이 필요해요. 제목을 지어서 다시 보내주세요";
const EMPTY_CONTENT = "일기 내용이 비어 있어요";
const APPEND_TEXT = "글은 덧붙일 수 없어요. 그날 일기를 읽어 와서 합쳐 다시 써 주세요";

type In = Parameters<typeof decideSave>[0];
const base: In = { mode: "create", title: "제목", content: "본문", baseUpdatedAt: null, photos: [] };
const empty = { hasContent: false, hasPreviousContent: false, updatedAt };
const filled = { hasContent: true, hasPreviousContent: false, updatedAt };
const revertable = { ...filled, hasPreviousContent: true };

describe("hasContent", () => {
  it("둘 중 하나라도 trim 후 비어 있지 않으면 true", () => {
    expect(hasContent({ title: "", content: "" })).toBe(false);
    expect(hasContent({ title: "  ", content: "\n " })).toBe(false);
    expect(hasContent({ title: "a", content: "" })).toBe(true);
    expect(hasContent({ title: " ", content: "b" })).toBe(true);
  });
});

describe("decideSave: 빈 날", () => {
  for (const mode of ["create", "replace"] as const) {
    it(`${mode}: 제목 없음 → 제목 누락`, () => {
      expect(decideSave({ ...base, mode, title: null }, empty)).toEqual({
        kind: "invalid",
        error: MISSING_TITLE,
      });
    });
    it(`${mode}: 내용 빈 값 → 내용 비어 있음`, () => {
      expect(decideSave({ ...base, mode, content: "" }, empty)).toEqual({
        kind: "invalid",
        error: EMPTY_CONTENT,
      });
    });
    it(`${mode}: 제목·내용 있음 → write-body`, () => {
      expect(decideSave({ ...base, mode }, empty)).toEqual({ kind: "write-body" });
    });
  }

  it("append 글 → 거절(빈 날에도 본문으로 쓰지 않음)", () => {
    expect(decideSave({ ...base, mode: "append" }, empty)).toEqual({
      kind: "invalid",
      error: APPEND_TEXT,
    });
  });
});

describe("decideSave: 본문 있는 날", () => {
  it("create → DIARY_EXISTS", () => {
    expect(decideSave({ ...base, mode: "create" }, filled)).toEqual({
      kind: "conflict",
      code: "DIARY_EXISTS",
    });
  });

  it("replace: baseUpdatedAt 없음 → invalid", () => {
    expect(decideSave({ ...base, mode: "replace" }, filled)).toEqual({
      kind: "invalid",
      error: "합칠 때는 읽어 온 일기의 updatedAt이 필요해요",
    });
  });

  it("replace 버전 불일치 → DIARY_CHANGED", () => {
    const d = decideSave(
      { ...base, mode: "replace", baseUpdatedAt: new Date(updatedAt.getTime() - 1) },
      filled,
    );
    expect(d).toEqual({ kind: "conflict", code: "DIARY_CHANGED" });
  });

  it("replace: 내용 빈 값 → invalid", () => {
    expect(
      decideSave({ ...base, mode: "replace", content: "", baseUpdatedAt: updatedAt }, filled),
    ).toEqual({ kind: "invalid", error: EMPTY_CONTENT });
  });

  it("replace 일치 → replace-body", () => {
    expect(
      decideSave(
        { ...base, mode: "replace", baseUpdatedAt: new Date(updatedAt.getTime()) },
        filled,
      ),
    ).toEqual({ kind: "replace-body" });
  });

  it("append: 사진 없음 → invalid", () => {
    expect(decideSave({ ...base, mode: "append", title: null, content: "" }, filled)).toEqual({
      kind: "invalid",
      error: "덧붙일 사진이 없어요",
    });
  });

  it("append 사진만 → append-photos", () => {
    expect(
      decideSave({ ...base, mode: "append", title: null, content: "", photos: [photo()] }, filled),
    ).toEqual({ kind: "append-photos" });
  });

  it("append 내용 → 거절(사진이 있어도)", () => {
    expect(
      decideSave({ ...base, mode: "append", title: null, content: "메모", photos: [photo()] }, filled),
    ).toEqual({ kind: "invalid", error: APPEND_TEXT });
  });

  it("append 제목만 → 거절", () => {
    expect(
      decideSave({ ...base, mode: "append", title: "저녁", content: "", photos: [photo()] }, filled),
    ).toEqual({ kind: "invalid", error: APPEND_TEXT });
  });
});

describe("decideSave: revert", () => {
  const rv: In = { ...base, mode: "revert", title: null, content: "", baseUpdatedAt: updatedAt };

  it("직전 본문 있고 버전 일치 → revert-body", () => {
    expect(decideSave(rv, revertable)).toEqual({ kind: "revert-body" });
  });

  it("제목은 같이 보낼 수 있다", () => {
    expect(decideSave({ ...rv, title: "원래 제목" }, revertable)).toEqual({ kind: "revert-body" });
  });

  it("내용이나 사진을 보내면 invalid", () => {
    const error = "되돌릴 때는 내용이나 사진을 보내지 않아요";
    expect(decideSave({ ...rv, content: "x" }, revertable)).toEqual({ kind: "invalid", error });
    expect(decideSave({ ...rv, photos: [photo()] }, revertable)).toEqual({ kind: "invalid", error });
  });

  it("빈 날 → invalid", () => {
    expect(decideSave(rv, empty)).toEqual({ kind: "invalid", error: "되돌릴 일기가 없어요" });
  });

  it("baseUpdatedAt 없음 → invalid", () => {
    expect(decideSave({ ...rv, baseUpdatedAt: null }, revertable)).toEqual({
      kind: "invalid",
      error: "되돌릴 때는 읽어 온 일기의 updatedAt이 필요해요",
    });
  });

  it("버전 불일치 → DIARY_CHANGED", () => {
    expect(
      decideSave({ ...rv, baseUpdatedAt: new Date(updatedAt.getTime() + 1) }, revertable),
    ).toEqual({ kind: "conflict", code: "DIARY_CHANGED" });
  });

  it("직전 본문 없음 → NOTHING_TO_REVERT", () => {
    expect(decideSave(rv, filled)).toEqual({ kind: "conflict", code: "NOTHING_TO_REVERT" });
  });
});
