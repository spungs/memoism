"use client";

import { useState } from "react";
import { createApiTokenAction, revokeApiTokenAction } from "@/lib/api-token/actions";
import type { ApiTokenListItem } from "@/lib/api-token/schemas";
import { safeAction } from "@/lib/safe-action";
import { dateKeyInZone, formatHmInZone, todayKeyInZone } from "@/lib/tz";
import { useDeviceTimeZone } from "@/lib/tz-client";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { ConfirmSheet } from "@/components/ui/confirm-sheet";

const DEFAULT_TOKEN_NAME = "피클";

const SECTION_LABEL_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-sans)",
  fontSize: "var(--text-sm)",
  fontWeight: 400,
  color: "var(--fg-muted)",
  margin: "0 0 var(--space-2)",
  paddingLeft: "var(--space-4)",
};

const CARD_STYLE: React.CSSProperties = {
  backgroundColor: "var(--surface)",
  borderRadius: "var(--radius-md)",
  overflow: "hidden",
};

const ROW_STYLE: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "var(--space-2) var(--space-4)",
  minHeight: 48,
  gap: "var(--space-3)",
};

const DIVIDER_STYLE: React.CSSProperties = {
  height: 1,
  backgroundColor: "var(--separator)",
  marginLeft: "var(--space-4)",
};

const HINT_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-sans)",
  fontSize: "var(--text-sm)",
  color: "var(--fg-muted)",
  margin: 0,
  lineHeight: "var(--leading-normal)",
};

const ERROR_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-sans)",
  fontSize: "var(--text-sm)",
  color: "var(--danger)",
  margin: 0,
};

const PRIMARY_BUTTON_STYLE: React.CSSProperties = {
  width: "100%",
  minHeight: 50,
  padding: "var(--space-3) var(--space-4)",
  borderRadius: "var(--radius-md)",
  border: "none",
  backgroundColor: "var(--tint)",
  color: "var(--on-tint)",
  fontFamily: "var(--font-sans)",
  fontSize: "var(--text-md)",
  fontWeight: 600,
  cursor: "pointer",
};

const SECONDARY_BUTTON_STYLE: React.CSSProperties = {
  ...PRIMARY_BUTTON_STYLE,
  backgroundColor: "var(--fill-2)",
  color: "var(--fg)",
};

/** 마지막 사용 시각 — 기기 시간대 기준. 오늘이면 "오늘 HH:mm", 아니면 "M/D HH:mm"(해가 다르면 연도 포함). */
function formatLastUsed(iso: string | null, tz: string): string {
  if (!iso) return "아직 안 씀";
  const date = new Date(iso);
  const key = dateKeyInZone(date, tz);
  const today = todayKeyInZone(tz);
  const hm = formatHmInZone(date, tz);
  if (key === today) return `오늘 ${hm}`;
  const [y, m, d] = key.split("-").map(Number);
  const md = `${m}/${d} ${hm}`;
  return y === Number(today.slice(0, 4)) ? md : `${y}/${md}`;
}

export function ApiTokenSection({ initialTokens }: { initialTokens: ApiTokenListItem[] }) {
  const tz = useDeviceTimeZone();
  const [tokens, setTokens] = useState(initialTokens);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState(DEFAULT_TOKEN_NAME);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // 원문은 만든 직후 이 시트에서만 보인다. 시트를 닫으면 버린다.
  const [rawToken, setRawToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiTokenListItem | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<{ id: string; message: string } | null>(null);

  const openCreate = () => {
    setName(DEFAULT_TOKEN_NAME);
    setCreateError(null);
    setRawToken(null);
    setCopied(false);
    setCreateOpen(true);
  };

  const closeCreate = () => {
    if (creating) return;
    setCreateOpen(false);
    setRawToken(null);
    setCopied(false);
  };

  const handleCreate = async () => {
    setCreating(true);
    setCreateError(null);
    const res = await safeAction(() => createApiTokenAction(name));
    setCreating(false);
    if (!res.ok) {
      setCreateError(res.error);
      return;
    }
    setTokens((prev) => [res.item, ...prev]);
    setRawToken(res.token);
  };

  const handleCopy = async () => {
    if (!rawToken) return;
    try {
      await navigator.clipboard.writeText(rawToken);
      setCopied(true);
    } catch {
      setCreateError("복사하지 못했어요. 토큰을 길게 눌러 직접 복사해 주세요.");
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    const target = revokeTarget;
    setRevoking(true);
    setRevokeError(null);
    const res = await safeAction(() => revokeApiTokenAction(target.id));
    setRevoking(false);
    setRevokeTarget(null);
    if (!res.ok) {
      setRevokeError({ id: target.id, message: res.error });
      return;
    }
    setTokens((prev) => prev.filter((t) => t.id !== target.id));
  };

  return (
    <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-6)" }}>
      <p style={SECTION_LABEL_STYLE}>외부 연결</p>
      <div style={CARD_STYLE}>
        <div style={{ padding: "var(--space-3) var(--space-4)" }}>
          <p style={HINT_STYLE}>
            피클 같은 AI 비서에서 메모이즘 일기를 읽고 쓸 수 있어요. 만든 토큰은 피클 미니앱 설정
            화면에 붙여 넣으세요.
          </p>
        </div>
        {tokens.map((t) => (
          <div key={t.id}>
            <div style={DIVIDER_STYLE} />
            <div style={ROW_STYLE}>
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontFamily: "var(--font-sans)",
                    fontSize: "var(--text-base)",
                    color: "var(--fg)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {t.name} · {t.prefix}…
                </div>
                <div style={{ ...HINT_STYLE, marginTop: 2 }}>
                  마지막 사용: {formatLastUsed(t.lastUsedAt, tz)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRevokeTarget(t)}
                className="pressable"
                style={{
                  flexShrink: 0,
                  background: "transparent",
                  border: "none",
                  padding: "var(--space-2)",
                  minHeight: 44,
                  color: "var(--danger)",
                  fontFamily: "var(--font-sans)",
                  fontSize: "var(--text-base)",
                  cursor: "pointer",
                }}
              >
                폐기
              </button>
            </div>
            {revokeError?.id === t.id && (
              <p role="alert" style={{ ...ERROR_STYLE, padding: "0 var(--space-4) var(--space-3)" }}>
                {revokeError.message}
              </p>
            )}
          </div>
        ))}
        <div style={DIVIDER_STYLE} />
        <button
          type="button"
          onClick={openCreate}
          className="pressable"
          style={{
            ...ROW_STYLE,
            width: "100%",
            background: "transparent",
            border: "none",
            cursor: "pointer",
            textAlign: "left",
            fontFamily: "var(--font-sans)",
            fontSize: "var(--text-base)",
            color: "var(--tint)",
          }}
        >
          새 토큰 만들기
        </button>
      </div>

      <BottomSheet isOpen={createOpen} onClose={closeCreate} closeOnOverlay={!creating}>
        <div
          style={{
            padding: "var(--space-4) var(--space-5) 0",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-3)",
          }}
        >
          <p
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-md)",
              fontWeight: 600,
              color: "var(--fg)",
              margin: 0,
              textAlign: "center",
            }}
          >
            {rawToken ? "토큰을 만들었어요" : "새 토큰 만들기"}
          </p>

          {rawToken ? (
            <>
              <code
                data-testid="raw-token"
                style={{
                  display: "block",
                  padding: "var(--space-3) var(--space-4)",
                  backgroundColor: "var(--fill-2)",
                  borderRadius: "var(--radius-md)",
                  fontSize: "var(--text-sm)",
                  color: "var(--fg)",
                  wordBreak: "break-all",
                  userSelect: "all",
                }}
              >
                {rawToken}
              </code>
              <p style={HINT_STYLE}>이 창을 닫으면 다시 볼 수 없어요.</p>
              {copied && (
                <p role="status" style={{ ...HINT_STYLE, color: "var(--success)" }}>
                  복사했어요
                </p>
              )}
              {createError && (
                <p role="alert" style={ERROR_STYLE}>
                  {createError}
                </p>
              )}
              <button type="button" onClick={handleCopy} className="pressable" style={PRIMARY_BUTTON_STYLE}>
                복사
              </button>
              <button type="button" onClick={closeCreate} className="pressable" style={SECONDARY_BUTTON_STYLE}>
                닫기
              </button>
            </>
          ) : (
            <>
              <p style={HINT_STYLE}>
                이 토큰이 있으면 날짜별로 일기를 읽고 쓸 수 있어요. 읽어 간 일기와 보낸 글·사진은
                피클 서비스를 거쳐요. 토큰은 다른 사람에게 보여 주지 마세요.
              </p>
              <div>
                <label
                  htmlFor="api-token-name"
                  style={{ ...HINT_STYLE, display: "block", marginBottom: "var(--space-1)" }}
                >
                  이름
                </label>
                <input
                  id="api-token-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={40}
                  autoComplete="off"
                  style={{
                    width: "100%",
                    height: 50,
                    padding: "0 var(--space-4)",
                    fontFamily: "var(--font-sans)",
                    fontSize: "var(--text-input)",
                    color: "var(--fg)",
                    backgroundColor: "var(--fill-2)",
                    border: "none",
                    borderRadius: "var(--radius-md)",
                    outline: "none",
                  }}
                />
              </div>
              {createError && (
                <p role="alert" style={ERROR_STYLE}>
                  {createError}
                </p>
              )}
              <button
                type="button"
                onClick={handleCreate}
                disabled={creating}
                className="pressable"
                style={{ ...PRIMARY_BUTTON_STYLE, opacity: creating ? 0.7 : 1 }}
              >
                {creating ? "만드는 중..." : "만들기"}
              </button>
              <button
                type="button"
                onClick={closeCreate}
                disabled={creating}
                className="pressable"
                style={SECONDARY_BUTTON_STYLE}
              >
                취소
              </button>
            </>
          )}
        </div>
      </BottomSheet>

      <ConfirmSheet
        isOpen={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        onConfirm={handleRevoke}
        title="이 토큰을 폐기할까요?"
        description="폐기하면 이 토큰을 쓰는 앱은 더 이상 일기에 접근할 수 없어요."
        confirmLabel="폐기"
        confirmVariant="danger"
        isLoading={revoking}
      />
    </div>
  );
}
