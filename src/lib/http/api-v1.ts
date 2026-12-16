import { NextResponse } from "next/server";

// 미들웨어(Edge)가 import한다 — next/server 외에는 아무것도 import하지 않는다.

export type ApiErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED"
  | "DIARY_EXISTS"
  | "DIARY_CHANGED"
  | "NOTHING_TO_REVERT"
  | "STORAGE_FULL"
  | "IMAGE_REJECTED"
  | "INTERNAL";

/** `{ code, error, ...extra }` 모양의 에러 응답. */
export function apiError(
  status: number,
  code: ApiErrorCode,
  error: string,
  extra?: Record<string, unknown>,
): NextResponse {
  return NextResponse.json({ code, error, ...extra }, { status });
}

export function apiUnauthorized(): NextResponse {
  return apiError(401, "UNAUTHORIZED", "토큰이 올바르지 않거나 폐기되었어요");
}

/** 세션 쿠키 대신 라우트가 직접 인증하는 경로(크론 시크릿, API 토큰). */
export function isSelfAuthenticatedApiPath(pathname: string): boolean {
  return pathname.startsWith("/api/cron/") || pathname.startsWith("/api/v1/");
}

/** `withJsonErrors`와 같은 역할이지만 응답에 `code`가 있다. */
export function withApiV1Errors<A extends unknown[]>(
  handler: (...args: A) => Promise<Response>,
): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (e) {
      console.error("[api/v1] unhandled:", e instanceof Error ? e.stack ?? e.message : e);
      return apiError(500, "INTERNAL", "잠시 문제가 생겼어요. 잠시 후 다시 시도해주세요.");
    }
  };
}
