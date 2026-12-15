"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { logoutAction, changePasswordAction, type ChangePasswordState } from "@/lib/auth/actions";
import { setPhotoVisionConsentAction } from "@/lib/character/actions";
import { ACTION_FAILED_MESSAGE, safeAction } from "@/lib/safe-action";
import { ConfirmSheet } from "@/components/ui/confirm-sheet";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { PushToggle } from "@/components/settings/push-toggle";
import { ThemeToggle } from "@/components/settings/theme-toggle";
import { PageHeader } from "@/components/layout/page-header";
import { BackButton } from "@/components/nav/back-button";
import { IOSSwitch } from "@/components/ui/ios-switch";
import { ApiTokenSection } from "@/components/settings/api-token-section";
import type { ApiTokenListItem } from "@/lib/api-token/schemas";
import { deviceTimeZone, todayKeyInZone } from "@/lib/tz";

const APP_VERSION = "v0.1.0";

const PLAN_LABEL: Record<string, string> = {
  FREE: "무료",
  BASIC: "베이직",
  PRO: "프로",
};

// iOS 설정 앱 그룹 리스트 패턴
// 섹션 레이블: 카드 밖 좌측 16px, 13px / secondary
const SECTION_LABEL_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-sans)",
  fontSize: "var(--text-sm)",
  fontWeight: 400,
  color: "var(--fg-muted)",
  margin: "0 0 var(--space-2)",
  paddingLeft: "var(--space-4)",
  letterSpacing: 0,
  textTransform: "none",
};

// 흰 카드 radius 12, 테두리 없음, 그림자 없음
const CARD_STYLE: React.CSSProperties = {
  backgroundColor: "var(--surface)",
  borderRadius: "var(--radius-md)",
  overflow: "hidden",
};

// 행 48px, 좌우 패딩 16
const ROW_STYLE: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "0 var(--space-4)",
  minHeight: 48,
  gap: "var(--space-3)",
};

const ROW_LABEL_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-sans)",
  fontSize: "var(--text-base)",
  fontWeight: 400,
  color: "var(--fg)",
};

const ROW_VALUE_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-sans)",
  fontSize: "var(--text-base)",
  color: "var(--fg-muted)",
  display: "flex",
  alignItems: "center",
  gap: "var(--space-2)",
};

// 좌측 16px inset 헤어라인
const DIVIDER_STYLE: React.CSSProperties = {
  height: 1,
  backgroundColor: "var(--separator)",
  marginLeft: "var(--space-4)",
};

function getInitials(email: string): string {
  const local = email.split("@")[0] ?? "";
  const cleaned = local.replace(/[^a-zA-Z0-9가-힣]/g, "");
  if (cleaned.length === 0) return "?";
  return cleaned.slice(0, 2).toUpperCase();
}

interface SettingsViewProps {
  email: string;
  googleLinked: boolean;
  hasPassword: boolean;
  googleNotice?: string;
  usage?: { tier: string; used: number; limit: number } | null;
  photoVisionOptIn?: boolean | null;
  /** null이면 외부 연결 섹션을 숨긴다(허용 목록 밖 계정). */
  apiTokens: ApiTokenListItem[] | null;
}

export function SettingsView({ email, googleLinked, hasPassword, googleNotice, usage, photoVisionOptIn, apiTokens }: SettingsViewProps) {
  const router = useRouter();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutLoading, setLogoutLoading] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // 메이 대화 경계 초기화 — 비파괴(기록은 그대로, 메이가 읽는 범위만 지금부터).
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  // 사진 보여주기 동의 — null(아직 안 물음)/false 는 모두 꺼짐.
  const [visionOn, setVisionOn] = useState(photoVisionOptIn === true);

  const handleLogout = async () => {
    setLogoutLoading(true);
    setLogoutError(null);
    try {
      await logoutAction();
    } catch (e) {
      // 성공해도 redirect 에러로 reject된다 — 그건 다시 던져 이동에 맡긴다.
      unstable_rethrow(e);
      // 네트워크 단절 등으로 실패하면 로딩이 안 풀려, 로딩 중엔 닫기를 막는 확인
      // 시트에 갇혔다(점검 M15).
      setLogoutError(ACTION_FAILED_MESSAGE);
      setLogoutLoading(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const res = await fetch("/api/account/export");
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "내보내기에 실패했어요");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      // toISOString()은 UTC 날짜라 한국 자정~오전 9시엔 전날 날짜가 붙었다. 기기 날짜로.
      const today = todayKeyInZone(deviceTimeZone());
      a.download = `memoism-export-${today}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "내보내기에 실패했어요");
    } finally {
      setExporting(false);
    }
  };

  const handleDelete = async () => {
    setDeleteLoading(true);
    setDeleteError(null);
    try {
      const res = await fetch("/api/account/delete", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "탈퇴에 실패했어요");
      }
      router.push("/login");
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "탈퇴에 실패했어요");
      setDeleteLoading(false);
    }
  };

  const handleVisionToggle = async (next: boolean) => {
    setVisionOn(next); // 낙관적
    const r = await safeAction(() => setPhotoVisionConsentAction(next));
    if (!r.ok) setVisionOn(!next); // 실패하면 되돌린다
  };

  const handleChatReset = async () => {
    if (resetting) return;
    setResetting(true);
    setResetError(null);
    try {
      const res = await fetch("/api/chat/reset", { method: "POST" });
      if (!res.ok) {
        setResetError("기억을 새로 고치지 못했어요. 잠시 후 다시 시도해주세요.");
        return;
      }
      setResetOpen(false);
      // 메이 화면은 서버에서 경계를 다시 읽는다 — 새로고침으로 반영.
      router.refresh();
    } catch {
      setResetError("네트워크 오류로 기억을 새로 고치지 못했어요.");
    } finally {
      setResetting(false);
    }
  };

  return (
    <div
      style={{
        backgroundColor: "var(--bg)",
        minHeight: "100svh",
        paddingBottom: "var(--space-10)",
      }}
    >
      <PageHeader title="설정" leading={<BackButton />} />

      {/* 계정 프로필 카드 — 그룹 상단 */}
      <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-8)" }}>
        <div
          style={{
            ...CARD_STYLE,
            display: "flex",
            alignItems: "center",
            gap: "var(--space-4)",
            padding: "var(--space-4)",
          }}
        >
          <div
            aria-hidden
            style={{
              width: 44,
              height: 44,
              borderRadius: "var(--radius-pill)",
              backgroundColor: "var(--tint)",
              color: "var(--on-tint)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-base)",
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            {getInitials(email)}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <p
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: "var(--text-base)",
                fontWeight: 500,
                color: "var(--fg)",
                margin: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {email}
            </p>
            <p
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: "var(--text-sm)",
                color: "var(--fg-muted)",
                margin: "2px 0 0",
              }}
            >
              로그인된 계정
            </p>
          </div>
        </div>
      </div>

      {/* 계정 그룹 */}
      <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-6)" }}>
        <p style={SECTION_LABEL_STYLE}>계정</p>
        <div style={CARD_STYLE}>
          {hasPassword && (
            <>
              <RowButton label="비밀번호 변경" onClick={() => setPasswordOpen(true)} />
              <div style={DIVIDER_STYLE} />
            </>
          )}
          {googleLinked ? (
            <div style={ROW_STYLE}>
              <span style={ROW_LABEL_STYLE}>Google 계정</span>
              <span style={ROW_VALUE_STYLE}>연결됨</span>
            </div>
          ) : (
            <a
              href="/api/auth/google?flow=link"
              className="pressable"
              style={{
                ...ROW_STYLE,
                width: "100%",
                textDecoration: "none",
                cursor: "pointer",
              }}
            >
              <span style={ROW_LABEL_STYLE}>Google 계정 연결</span>
              <ChevronIcon />
            </a>
          )}
        </div>
        {googleNotice && (
          <p
            role="status"
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-sm)",
              color: "var(--fg-muted)",
              margin: "var(--space-2) 0 0",
              paddingLeft: "var(--space-4)",
            }}
          >
            {googleNotice}
          </p>
        )}
      </div>

      {apiTokens !== null && <ApiTokenSection initialTokens={apiTokens} />}

      {/* 구독 그룹 — 요금제 배지 + 오늘 AI 사용량 (읽기전용) */}
      {usage && (
        <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-6)" }}>
          <p style={SECTION_LABEL_STYLE}>구독</p>
          <div style={CARD_STYLE}>
            <div style={ROW_STYLE}>
              <span style={ROW_LABEL_STYLE}>요금제</span>
              <span style={ROW_VALUE_STYLE}>
                <span
                  style={{
                    fontFamily: "var(--font-sans)",
                    fontSize: "var(--text-sm)",
                    fontWeight: 600,
                    color: "var(--tint)",
                    backgroundColor: "var(--tint-soft)",
                    padding: "2px 10px",
                    borderRadius: "var(--radius-pill)",
                  }}
                >
                  {PLAN_LABEL[usage.tier] ?? usage.tier}
                </span>
              </span>
            </div>
            <div style={DIVIDER_STYLE} />
            <div style={ROW_STYLE}>
              <span style={ROW_LABEL_STYLE}>오늘 정리·회상</span>
              <span style={ROW_VALUE_STYLE}>
                {usage.used} / {usage.limit}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* 메이 그룹 — 대화 경계 초기화.
          구독 카드 안에 두면 안 된다: 그 카드는 `usage &&` 조건부라 사용량을 못 읽는
          순간 이 항목이 통째로 사라지는데, 이건 메이가 틀린 사실을 반복할 때 쓰는
          유일한 탈출구다. "구독" 라벨 아래라 찾기도 어렵다. */}
      <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-6)" }}>
        <p style={SECTION_LABEL_STYLE}>메이</p>
        <div style={CARD_STYLE}>
          <div style={ROW_STYLE}>
            <span style={ROW_LABEL_STYLE}>사진 보여주기</span>
            <IOSSwitch
              checked={visionOn}
              label="사진 보여주기"
              onToggle={() => void handleVisionToggle(!visionOn)}
            />
          </div>
          <div style={DIVIDER_STYLE} />
          <RowButton
            label="메이 기억 새로 고치기"
            onClick={() => setResetOpen(true)}
          />
        </div>
        <p
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: "var(--text-xs)",
            color: "var(--fg-muted)",
            margin: "var(--space-2) 0 0",
            paddingLeft: "var(--space-4)",
            lineHeight: "var(--leading-normal)",
          }}
        >
          켜면 메이가 사진을 보고 대화해요. 사진 설명이 일기에 저장되지는 않아요.
        </p>
        <p
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: "var(--text-xs)",
            color: "var(--fg-muted)",
            margin: "var(--space-2) 0 0",
            paddingLeft: "var(--space-4)",
            lineHeight: "var(--leading-normal)",
          }}
        >
          메이가 지난 대화를 자꾸 잘못 기억하거나 엉뚱한 말을 반복할 때 눌러주세요.
          주고받은 이야기와 일기는 그대로 남고, 메이만 여기서부터 새로 시작해요.
        </p>
        {resetError && (
          <p
            role="alert"
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-sm)",
              color: "var(--danger)",
              margin: "var(--space-2) 0 0",
              paddingLeft: "var(--space-4)",
            }}
          >
            {resetError}
          </p>
        )}
      </div>

      {/* 알림 그룹 */}
      <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-6)" }}>
        <p style={SECTION_LABEL_STYLE}>알림</p>
        <div style={CARD_STYLE}>
          <PushToggle />
        </div>
      </div>

      {/* 화면 그룹 */}
      <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-6)" }}>
        <p style={SECTION_LABEL_STYLE}>화면</p>
        <div style={CARD_STYLE}>
          <ThemeToggle />
        </div>
      </div>

      {/* 데이터 그룹 */}
      <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-6)" }}>
        <p style={SECTION_LABEL_STYLE}>데이터</p>
        <div style={CARD_STYLE}>
          <RowButton
            label={exporting ? "내보내는 중..." : "데이터 내보내기"}
            onClick={handleExport}
            disabled={exporting}
          />
          <div style={DIVIDER_STYLE} />
          <RowButton
            label="계정 탈퇴"
            onClick={() => setDeleteOpen(true)}
            danger
          />
        </div>
        {exportError && (
          <p
            role="alert"
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-sm)",
              color: "var(--danger)",
              margin: "var(--space-2) 0 0",
              paddingLeft: "var(--space-4)",
            }}
          >
            {exportError}
          </p>
        )}
      </div>

      {/* 정보 그룹 */}
      <div style={{ padding: "0 var(--space-5)", marginBottom: "var(--space-8)" }}>
        <p style={SECTION_LABEL_STYLE}>정보</p>
        <div style={CARD_STYLE}>
          <div style={{ ...ROW_STYLE }}>
            <span style={ROW_LABEL_STYLE}>버전</span>
            <span style={ROW_VALUE_STYLE}>{APP_VERSION}</span>
          </div>
        </div>
      </div>

      {/* 로그아웃 — 별도 그룹, danger 글자 */}
      <div style={{ padding: "0 var(--space-5)" }}>
        <div style={CARD_STYLE}>
          <button
            type="button"
            onClick={() => {
              setLogoutError(null);
              setLogoutOpen(true);
            }}
            className="pressable"
            style={{
              ...ROW_STYLE,
              width: "100%",
              background: "transparent",
              border: "none",
              cursor: "pointer",
              justifyContent: "center",
            }}
          >
            <span
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: "var(--text-base)",
                fontWeight: 500,
                color: "var(--danger)",
              }}
            >
              로그아웃
            </span>
          </button>
        </div>
      </div>

      <ConfirmSheet
        isOpen={logoutOpen}
        onClose={() => !logoutLoading && setLogoutOpen(false)}
        onConfirm={handleLogout}
        title="로그아웃 할까요?"
        description={logoutError ?? "다시 로그인하면 모든 기록을 다시 볼 수 있어요."}
        confirmLabel="로그아웃"
        confirmVariant="danger"
        isLoading={logoutLoading}
      />

      {/* 열 때마다 새로 마운트한다 — 직전 변경 성공 상태(state.ok)가 남아 있으면
          다시 열자마자 0.6초 뒤 저절로 닫혔다(점검 M14). BottomSheet는 닫히면
          아무것도 그리지 않아 닫힘 애니메이션 손실은 없다. */}
      {passwordOpen && (
        <PasswordSheet
          isOpen={passwordOpen}
          onClose={() => setPasswordOpen(false)}
        />
      )}

      <ConfirmSheet
        isOpen={deleteOpen}
        onClose={() => !deleteLoading && setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="정말 탈퇴할까요?"
        description={
          deleteError ??
          "모든 일기·사진·대화가 즉시 삭제되며 복구할 수 없어요."
        }
        confirmLabel="탈퇴하기"
        confirmVariant="danger"
        isLoading={deleteLoading}
      />

      <ConfirmSheet
        isOpen={resetOpen}
        onClose={() => setResetOpen(false)}
        onConfirm={() => void handleChatReset()}
        title="메이 기억을 새로 고칠까요?"
        description="주고받은 이야기와 일기는 그대로 남아요. 메이가 지난 대화를 참고하지 않고 여기서부터 새로 시작해요."
        confirmLabel="새로 고치기"
        confirmVariant="primary"
        isLoading={resetting}
      />
    </div>
  );
}

// 이동 행 — 우측 chevron, press 시 fill-3 하이라이트
function RowButton({
  label,
  onClick,
  disabled,
  danger,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="pressable"
      style={{
        ...ROW_STYLE,
        width: "100%",
        background: "transparent",
        border: "none",
        cursor: disabled ? "default" : "pointer",
        textAlign: "left",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <span
        style={{
          ...ROW_LABEL_STYLE,
          color: danger ? "var(--danger)" : "var(--fg)",
        }}
      >
        {label}
      </span>
      <ChevronIcon />
    </button>
  );
}


function ChevronIcon() {
  return (
    <svg
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="var(--fg-placeholder)"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

function PasswordSheet({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const [state, formAction, pending] = useActionState<ChangePasswordState, FormData>(
    changePasswordAction,
    {},
  );
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.ok) {
      formRef.current?.reset();
      const t = setTimeout(() => onClose(), 600);
      return () => clearTimeout(t);
    }
  }, [state.ok, onClose]);

  return (
    <BottomSheet isOpen={isOpen} onClose={pending ? () => {} : onClose}>
      <div style={{ padding: "var(--space-4) var(--space-5) 0" }}>
        <p
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: "var(--text-md)",
            fontWeight: 600,
            color: "var(--fg)",
            margin: "0 0 var(--space-5)",
            textAlign: "center",
            letterSpacing: "var(--tracking-tight)",
          }}
        >
          비밀번호 변경
        </p>

        <form
          ref={formRef}
          action={formAction}
          style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}
        >
          <PasswordField
            name="currentPassword"
            label="현재 비밀번호"
            autoComplete="current-password"
            error={state.fieldErrors?.currentPassword}
          />
          <PasswordField
            name="newPassword"
            label="새 비밀번호"
            autoComplete="new-password"
            error={state.fieldErrors?.newPassword}
            hint="8자 이상"
          />
          <PasswordField
            name="confirmPassword"
            label="새 비밀번호 확인"
            autoComplete="new-password"
            error={state.fieldErrors?.confirmPassword}
          />

          {state.error && (
            <p
              role="alert"
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: "var(--text-sm)",
                color: "var(--danger)",
                margin: 0,
              }}
            >
              {state.error}
            </p>
          )}

          {state.ok && (
            <p
              role="status"
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: "var(--text-sm)",
                color: "var(--success)",
                margin: 0,
                textAlign: "center",
              }}
            >
              비밀번호가 변경되었어요
            </p>
          )}

          <div style={{ display: "flex", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
            <button
              type="button"
              onClick={onClose}
              disabled={pending}
              style={{
                flex: 1,
                height: 50,
                borderRadius: "var(--radius-md)",
                border: "none",
                backgroundColor: "var(--fill-2)",
                color: "var(--fg-muted)",
                fontFamily: "var(--font-sans)",
                fontSize: "var(--text-base)",
                fontWeight: 500,
                cursor: pending ? "default" : "pointer",
              }}
            >
              취소
            </button>
            <button
              type="submit"
              disabled={pending}
              className="pressable"
              style={{
                flex: 1,
                height: 50,
                borderRadius: "var(--radius-md)",
                border: "none",
                backgroundColor: pending ? "var(--tint-soft)" : "var(--tint)",
                color: pending ? "var(--tint)" : "var(--on-tint)",
                fontFamily: "var(--font-sans)",
                fontSize: "var(--text-base)",
                fontWeight: 600,
                cursor: pending ? "default" : "pointer",
              }}
            >
              {pending ? "저장 중..." : "저장"}
            </button>
          </div>
        </form>
      </div>
    </BottomSheet>
  );
}

function PasswordField({
  name,
  label,
  autoComplete,
  error,
  hint,
}: {
  name: string;
  label: string;
  autoComplete: string;
  error?: string;
  hint?: string;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div>
      <label
        htmlFor={name}
        style={{
          display: "block",
          fontFamily: "var(--font-sans)",
          fontSize: "var(--text-sm)",
          color: "var(--fg-muted)",
          fontWeight: 400,
          marginBottom: "var(--space-1)",
        }}
      >
        {label}
      </label>
      <input
        id={name}
        name={name}
        type="password"
        autoComplete={autoComplete}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        aria-invalid={Boolean(error)}
        style={{
          width: "100%",
          height: 50,
          padding: "0 var(--space-4)",
          fontFamily: "var(--font-sans)",
          fontSize: "var(--text-input)",
          color: "var(--fg)",
          backgroundColor: focused ? "var(--fill-1)" : "var(--fill-2)",
          border: error ? "1.5px solid var(--danger)" : "none",
          borderRadius: "var(--radius-md)",
          outline: "none",
          transition: `background-color var(--duration-fast) var(--ease-out)`,
        }}
      />
      {error ? (
        <p style={{ fontFamily: "var(--font-sans)", fontSize: "var(--text-sm)", color: "var(--danger)", margin: "var(--space-1) 0 0" }}>
          {error}
        </p>
      ) : hint ? (
        <p style={{ fontFamily: "var(--font-sans)", fontSize: "var(--text-sm)", color: "var(--fg-muted)", margin: "var(--space-1) 0 0" }}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}
