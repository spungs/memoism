import type { SaveInput } from "./schemas";

export type SaveDecision =
  | { kind: "write-body" }
  | { kind: "replace-body" }
  | { kind: "append-note"; noteText: string | null }
  | { kind: "conflict"; code: "DIARY_EXISTS" | "DIARY_CHANGED" }
  | { kind: "invalid"; error: string };

/** 제목·내용 중 하나라도 trim 후 비어 있지 않으면 "본문이 있는 일기". */
export function hasContent(d: { title: string; content: string }): boolean {
  return d.title.trim() !== "" || d.content.trim() !== "";
}

const TITLE_REQUIRED = "일기 제목이 필요해요. 제목을 지어서 다시 보내주세요";
const CONTENT_EMPTY = "일기 내용이 비어 있어요";

/**
 * 저장 방식과 그날 일기의 현재 상태로 무엇을 할지 정한다. DB를 보지 않는 순수 함수.
 * `state.updatedAt`과 `baseUpdatedAt`은 Date 순간으로 비교한다(오프셋 표기 무관).
 */
export function decideSave(
  input: Pick<SaveInput, "mode" | "title" | "content" | "baseUpdatedAt" | "photos">,
  state: { hasContent: boolean; updatedAt: Date },
): SaveDecision {
  const { mode, title, content, baseUpdatedAt, photos } = input;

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

  // append
  if (!content && photos.length === 0) {
    return { kind: "invalid", error: "덧붙일 내용이나 사진이 없어요" };
  }
  const noteText = content ? (title ? `${title}\n${content}` : content) : null;
  return { kind: "append-note", noteText };
}
