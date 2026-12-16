import type { SaveInput } from "./schemas";

export type SaveDecision =
  | { kind: "write-body" }
  | { kind: "replace-body" }
  | { kind: "append-photos" }
  | { kind: "revert-body" }
  | { kind: "conflict"; code: "DIARY_EXISTS" | "DIARY_CHANGED" | "NOTHING_TO_REVERT" }
  | { kind: "invalid"; error: string };

/** 제목·내용 중 하나라도 trim 후 비어 있지 않으면 "본문이 있는 일기". */
export function hasContent(d: { title: string; content: string }): boolean {
  return d.title.trim() !== "" || d.content.trim() !== "";
}

const TITLE_REQUIRED = "일기 제목이 필요해요. 제목을 지어서 다시 보내주세요";
const CONTENT_EMPTY = "일기 내용이 비어 있어요";
const APPEND_TEXT_REFUSED = "글은 덧붙일 수 없어요. 그날 일기를 읽어 와서 합쳐 다시 써 주세요";

/**
 * 저장 방식과 그날 일기의 현재 상태로 무엇을 할지 정한다. DB를 보지 않는 순수 함수.
 * `state.updatedAt`과 `baseUpdatedAt`은 Date 순간으로 비교한다(오프셋 표기 무관).
 */
export function decideSave(
  input: Pick<SaveInput, "mode" | "title" | "content" | "baseUpdatedAt" | "photos">,
  state: { hasContent: boolean; hasPreviousContent: boolean; updatedAt: Date },
): SaveDecision {
  const { mode, title, content, baseUpdatedAt, photos } = input;

  // append는 사진 전용이다(5장 이상 나눠 보내기·못 넣은 사진 다시 넣기).
  // 글을 메모로 덧붙이지 않는다 — 글은 replace로 본문에 합친다.
  if (mode === "append" && (title || content)) {
    return { kind: "invalid", error: APPEND_TEXT_REFUSED };
  }

  // revert — 본문과 직전 본문(previousContent)을 맞바꾼다(웹 "이전 내용으로 되돌리기"와 같음).
  // 제목은 백업이 없어서 보냈을 때만 바꾼다.
  if (mode === "revert") {
    if (content || photos.length > 0) {
      return { kind: "invalid", error: "되돌릴 때는 내용이나 사진을 보내지 않아요" };
    }
    if (!state.hasContent) return { kind: "invalid", error: "되돌릴 일기가 없어요" };
    if (!baseUpdatedAt) {
      return { kind: "invalid", error: "되돌릴 때는 읽어 온 일기의 updatedAt이 필요해요" };
    }
    if (baseUpdatedAt.getTime() !== state.updatedAt.getTime()) {
      return { kind: "conflict", code: "DIARY_CHANGED" };
    }
    if (!state.hasPreviousContent) return { kind: "conflict", code: "NOTHING_TO_REVERT" };
    return { kind: "revert-body" };
  }

  if (!state.hasContent) {
    if (!title) return { kind: "invalid", error: TITLE_REQUIRED };
    if (!content) return { kind: "invalid", error: CONTENT_EMPTY };
    return { kind: "write-body" };
  }

  if (mode === "create") return { kind: "conflict", code: "DIARY_EXISTS" };

  if (mode === "replace") {
    if (!baseUpdatedAt) {
      return { kind: "invalid", error: "합칠 때는 읽어 온 일기의 updatedAt이 필요해요" };
    }
    if (baseUpdatedAt.getTime() !== state.updatedAt.getTime()) {
      return { kind: "conflict", code: "DIARY_CHANGED" };
    }
    if (!content) return { kind: "invalid", error: CONTENT_EMPTY };
    return { kind: "replace-body" };
  }

  // append — 사진만
  if (photos.length === 0) return { kind: "invalid", error: "덧붙일 사진이 없어요" };
  return { kind: "append-photos" };
}
