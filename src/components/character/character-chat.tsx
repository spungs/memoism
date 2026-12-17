"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp, ImagePlus, X } from "lucide-react";
import { CaptureCorrectionSheet } from "./capture-correction-sheet";
import { PhotoConsentSheet } from "./photo-consent-sheet";
import {
  OrganizeSuggestionCard,
  type OrganizeSuggestion,
} from "./organize-suggestion-card";
import { getCapturePhotoUrls } from "@/lib/diary/capture-actions";
import { setPhotoVisionConsentAction } from "@/lib/character/actions";
import { AiUsageCounter } from "@/components/ai/ai-usage-counter";
import { SettingsLink } from "@/components/nav/settings-link";
import { extractExif, exifToWire } from "@/lib/diary/exif";
import { compressImages } from "@/lib/diary/image-compress";
import { MAX_IMAGES_PER_REQUEST } from "@/lib/diary/limits";
import { DirectUploadError, uploadPhotosDirect } from "@/lib/storage/direct-upload";
import { dateKeyLabel } from "@/lib/diary/kst";
import { dateKeyInZone, shiftDateKey, todayKeyInZone } from "@/lib/tz";
import { useDeviceTimeZone } from "@/lib/tz-client";
import { readJson, responseErrorMessage } from "@/lib/http/client";
import { organizeAllReply } from "@/lib/diary/organize-all";

type Role = "user" | "assistant";
type RelatedDiary = { id: string; title: string; createdAt: string };
/**
 * record 메시지가 들어간 일기 포인터. 조각 원본은 DiaryFragment다(단일 원본).
 *
 * `entries`·`fragmentId`는 **옵셔널**이다 — 운영에 세 키(diaryId/dateKey/label)만
 * 있는 구버전 행이 쌓여 있어서, 없을 때도 칩이 그대로 그려져야 한다.
 */
type CaptureRef = {
  diaryId: string;
  dateKey: string;
  label: string;
  entries?: { dateKey: string; diaryId: string; imageIds: string[] }[];
  fragmentId?: string | null;
};
type Message = {
  id: string;
  role: Role;
  content: string;
  createdAt: string;
  relatedDiaries?: RelatedDiary[];
  captureRef?: CaptureRef | null;
  /** 전송 직후 낙관적 표시용(서버 응답 전). 새로고침 뒤엔 captureRef로 센다. */
  photoCount?: number;
};

/** 이 메시지에 붙은 사진 id들 — 썸네일 조회용. 구버전 행(entries 없음)은 빈 배열. */
function photoIdsOf(m: Message): string[] {
  return m.captureRef?.entries?.flatMap((e) => e.imageIds) ?? [];
}

/** 이 메시지에 붙은 사진 장수 — 본문이 비어도 빈 말풍선이 되지 않게. */
function photoCountOf(m: Message): number {
  const ids = photoIdsOf(m).length;
  if (ids > 0) return ids;
  return m.photoCount ?? 0;
}

type PickedPhoto = { id: string; file: File; previewUrl: string };

// 날짜 구분선 비교용 YYYY-MM-DD 키. 보는 기기 시간대 기준.
function dayKey(iso: string, timeZone: string): string {
  return dateKeyInZone(new Date(iso), timeZone);
}

// 날짜 구분선 라벨: 오늘 / 어제 / "6월 10일 (수)". 어제는 달력 날짜로 센다 — 서머타임이
// 있는 시간대에선 24시간 차감이 하루가 아닐 수 있다.
function dayDividerLabel(iso: string, timeZone: string): string {
  const today = todayKeyInZone(timeZone);
  const yesterday = shiftDateKey(today, -1);
  const key = dayKey(iso, timeZone);
  if (key === today) return "오늘";
  if (key === yesterday) return "어제";
  return new Date(iso).toLocaleDateString("ko-KR", {
    timeZone,
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

// 빈 화면에서 탭하면 바로 전송되는 예시 질문 (메이가 먼저 건네는 첫 대화 가이드)
const EXAMPLE_QUESTIONS = [
  "최근에 행복했던 날은?",
  "요즘 기분이 어땠어?",
  "지난주에 뭐 했지?",
];

const INPUT_MIN_H = 38;

// 입력줄 아이콘 버튼: 누를 영역 44px(투명) 안에 보이는 원 34px.
const HIT_44: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 44,
  height: 44,
  padding: 0,
  border: "none",
  background: "transparent",
  flexShrink: 0,
};
const CIRCLE_34: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 34,
  height: 34,
  borderRadius: "var(--radius-pill)",
};
const INPUT_MAX_H = 160;

interface Props {
  characterName: string;
  initialMessages: Message[];
  initialBoundaryAt: string | null;
  initialCapExhausted: boolean;
  initialPhotoVisionOptIn: boolean | null;
}

export function CharacterChat({
  characterName,
  initialMessages,
  initialBoundaryAt,
  initialCapExhausted,
  initialPhotoVisionOptIn,
}: Props) {
  const router = useRouter();
  const timeZone = useDeviceTimeZone();
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  // "새 대화" 경계 시각(ISO). 이 시각 이후가 현재 대화 — 그 앞에 "새 대화" 구분선을 그린다.
  // 경계는 이제 설정 화면에서만 바뀐다 → 서버가 새 값을 내려주면 그대로 반영된다.
  // (useState로 잡아두면 prop이 바뀌어도 갱신되지 않는 함정이 있다.)
  const boundaryAt = initialBoundaryAt;
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capExhausted, setCapExhausted] = useState(initialCapExhausted);
  // AI 사용량 카운터 갱신 신호 — 전송 후 올리면 "오늘 AI X/N"이 다시 조회된다.
  const [usageSignal, setUsageSignal] = useState(0);
  const [picked, setPicked] = useState<PickedPhoto[]>([]);
  // null = 아직 묻지 않음 → 사진을 처음 첨부할 때 한 번 묻는다.
  const [visionOptIn, setVisionOptIn] = useState<boolean | null>(
    initialPhotoVisionOptIn,
  );
  const [consentOpen, setConsentOpen] = useState(false);
  const [consentSaving, setConsentSaving] = useState(false);
  // 지난 날의 미반영 조각 제안. 파생 상태라 진입할 때마다 서버에 새로 묻는다.
  const [suggestion, setSuggestion] = useState<OrganizeSuggestion | null>(null);
  // 한번에 정리할 지난 날들(최근 날짜순). 제안과 같이 매번 서버에 새로 묻는다.
  const [organizeDays, setOrganizeDays] = useState<{ diaryId: string }[]>([]);
  const [organizing, setOrganizing] = useState(false);
  const [organizeProgress, setOrganizeProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  /** 제안을 접어뒀는가. 지우는 게 아니라 접는 것이라 재조회는 계속 돌고 개수도 갱신된다. */
  const [suggestionCollapsed, setSuggestionCollapsed] = useState(false);
  // 저장 칩을 탭해서 연 교정 대상(메시지 id + 그 메시지가 기록한 날들).
  const [correcting, setCorrecting] = useState<{
    messageId: string;
    entries: { dateKey: string; diaryId: string; imageIds: string[] }[];
    dateKey: string;
  } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** 직전 입력창 높이 — 높이가 바뀔 때만 대화 목록을 따라 내리기 위해. */
  const prevInputH = useRef(INPUT_MIN_H);
  const fileRef = useRef<HTMLInputElement>(null);

  // 대화에 보이는 사진의 signed URL (id → url). captureRef엔 id만 있어 서버에서 해석한다.
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  // 이미 조회를 시도한 id — 삭제된 사진이 계속 재조회되는 루프를 막는다.
  const triedPhotoIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    const missing = messages
      .flatMap(photoIdsOf)
      .filter((id) => !triedPhotoIds.current.has(id));
    if (missing.length === 0) return;
    missing.forEach((id) => triedPhotoIds.current.add(id));
    // **cleanup에서 결과를 버리지 않는다.** StrictMode는 개발에서 effect를 두 번
    // 실행하는데, 1회차가 tried 표시만 남기고 cleanup이 응답을 폐기하면 2회차는
    // "이미 조회함"으로 건너뛰어 썸네일이 영영 안 뜬다(실제로 그렇게 죽어 있었다).
    // 이건 단순 캐시 채우기라 늦게 도착한 응답을 반영해도 해롭지 않다.
    void getCapturePhotoUrls(missing)
      .then((urls) => {
        if (Object.keys(urls).length > 0) {
          setPhotoUrls((prev) => ({ ...prev, ...urls }));
        }
      })
      .catch(() => {
        // 썸네일은 부가 정보다 — 실패해도 대화를 막지 않는다("사진 N장"으로 남는다).
        // 단, 다음 기회에 다시 시도할 수 있게 tried 표시는 되돌린다.
        missing.forEach((id) => triedPhotoIds.current.delete(id));
      });
  }, [messages]);

  // 제안 조회. 저장하지 않는 파생 상태라 마운트할 때와 메이 답변이 올 때마다 다시 묻는다.
  //
  // 전송 후에도 부르는 이유: 캡처는 날짜 라우팅을 한다("어제 저녁에 ~"는 어제 일기로
  // 간다). 그래서 채팅 한 통이 *지난 날*의 미반영 조각 수를 바꿀 수 있는데, 마운트
  // 때만 물으면 새로고침 전까지 옛 숫자가 그대로 남는다.
  //
  // 접혀 있어도 계속 갱신한다 — 접힌 칩에 현재 개수가 그대로 보여야 한다.
  const refreshSuggestion = useCallback(async () => {
    try {
      const res = await fetch("/api/diaries/unfolded");
      if (!res.ok) return;
      const data = await res.json();
      setSuggestion(data?.suggestion ?? null);
      setOrganizeDays(Array.isArray(data?.days) ? data.days : []);
    } catch {
      // 제안은 부가 기능이다 — 실패해도 대화를 막지 않는다.
    }
  }, []);

  useEffect(() => {
    void refreshSuggestion();
  }, [refreshSuggestion]);

  async function handleOrganize() {
    if (!suggestion || organizing) return;
    setOrganizing(true);
    setError(null);
    try {
      const res = await fetch(`/api/diaries/${suggestion.diaryId}/organize`, {
        method: "POST",
      });
      const data = await readJson(res);
      if (!res.ok || !data) {
        setError(
          responseErrorMessage(res, data, "정리하다가 문제가 생겼어. 조금 뒤에 다시 해볼래?"),
        );
        // 캡 소진·조각 없음은 다시 눌러도 같은 결과다 — 제안을 내린다.
        if (data?.capExhausted || data?.nothingToFold) setSuggestion(null);
        if (data?.capExhausted) setCapExhausted(true);
        return;
      }
      // 서버가 ChatMessage로 저장했으면 그 행을 그대로 붙인다(새로고침 후에도 남는다).
      // 저장에 실패했으면 낙관적 메시지로 대체 — 이번 화면에만 보인다.
      const userMsg: Message = data.userChatMessage ?? {
        id: `organize-user-${data.diary.id}-${Date.now()}`,
        role: "user",
        content: `${data.label} 조각 정리해줘`,
        createdAt: new Date().toISOString(),
      };
      const msg: Message = data.chatMessage ?? {
        id: `organize-${data.diary.id}-${Date.now()}`,
        role: "assistant",
        content: `${data.label} 일기로 정리했어.`,
        createdAt: new Date().toISOString(),
        relatedDiaries: [
          {
            id: data.diary.id,
            title: data.diary.title,
            // 정리한 시각이 아니라 일기의 날짜다(칩에 찍히는 날짜).
            createdAt: data.diaryCreatedAt,
          },
        ],
      };
      setMessages((prev) => [...prev, userMsg, msg]);
      setSuggestion(null);
      // 접어둔 채로 정리했더라도 다음 제안은 펼친 상태로 보여준다 — 접기는
      // "이 제안 지금은 됐다"였지 "앞으로 계속 접어둬라"가 아니다.
      setSuggestionCollapsed(false);
      // 정리는 비싼 경로라 캡을 하나 쓴다 — 카운터를 다시 읽게 한다.
      setUsageSignal((n) => n + 1);
      // 일기 목록·상세가 바뀌었다.
      router.refresh();
    } catch {
      setError("정리하다가 연결이 끊겼어. 조금 뒤에 다시 해볼래?");
    } finally {
      setOrganizing(false);
    }
  }

  // 한번에 정리 — 하루 정리 경로를 최근 날짜부터 차례로 부른다. 서버 한 번에 몰면 함수 시간
  // 제한(90초)에 걸리고 진행 상황도 못 보여준다. 결과 말풍선은 끝에 한 쌍으로 묶어 남긴다.
  // 도중에 화면을 떠나면 끝난 날까지는 정리되고 묶음 말풍선만 남지 않는다.
  async function handleOrganizeAll() {
    if (organizing || organizeDays.length < 2) return;
    const targets = organizeDays;
    setOrganizing(true);
    setError(null);
    setOrganizeProgress({ done: 0, total: targets.length });
    const doneIds: string[] = [];
    let failed = 0;
    let capStopped = 0;
    let lastError = "정리하다가 문제가 생겼어. 조금 뒤에 다시 해볼래?";
    // 안전 펜스 차단(422)의 안내문. 하루 정리는 이걸 배너로 보여준다 — 한번에 정리에서도
    // 삼키지 않는다(위기 안내가 사라지면 안 된다). 다시 해도 같은 결과라 실패로 세지 않는다.
    let safetyReply: string | null = null;
    try {
      for (const [i, t] of targets.entries()) {
        try {
          const res = await fetch(`/api/diaries/${t.diaryId}/organize`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ skipChat: true }),
          });
          const data = await readJson(res);
          if (res.ok && data) {
            doneIds.push(t.diaryId);
          } else {
            lastError = responseErrorMessage(res, data, lastError);
            if (data?.capExhausted) {
              // 남은 날은 시도해도 같은 결과다 — 여기서 멈춘다.
              capStopped = targets.length - i;
              setCapExhausted(true);
              break;
            }
            if (res.status === 422) {
              safetyReply ??= lastError;
            } else if (!data?.nothingToFold) {
              // 그새 다른 곳에서 정리된 날은 실패가 아니다.
              failed++;
            }
          }
        } catch {
          failed++;
        }
        setOrganizeProgress({ done: i + 1, total: targets.length });
      }

      if (doneIds.length === 0) {
        setError(safetyReply ?? lastError);
        return;
      }
      if (safetyReply) setError(safetyReply);
      // 서버가 말풍선을 저장했으면 그 행을 붙인다. 실패하면 이번 화면에만 보이는 낙관적 메시지.
      let pair: Message[] | null = null;
      try {
        const res = await fetch("/api/chat/organize-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            diaryIds: doneIds,
            failedCount: failed,
            capStoppedCount: capStopped,
          }),
        });
        const data = await readJson(res);
        if (res.ok && data?.userChatMessage && data?.chatMessage) {
          pair = [data.userChatMessage, data.chatMessage];
        }
      } catch {
        // 말풍선은 부가 기능이다 — 정리는 이미 끝났다.
      }
      const now = Date.now();
      setMessages((prev) => [
        ...prev,
        ...(pair ?? [
          {
            id: `organize-all-user-${now}`,
            role: "user" as const,
            content: "조각 한번에 정리해줘",
            createdAt: new Date(now).toISOString(),
          },
          {
            id: `organize-all-${now}`,
            role: "assistant" as const,
            content: organizeAllReply(doneIds.length, failed, capStopped),
            createdAt: new Date(now + 1).toISOString(),
          },
        ]),
      ]);
      setUsageSignal((n) => n + 1);
      router.refresh();
    } finally {
      setOrganizing(false);
      setOrganizeProgress(null);
      setSuggestionCollapsed(false);
      // 횟수가 떨어졌으면 제안을 내린다(하루 정리와 같다). 아니면 남은 날이 있는지 다시 묻는다.
      if (capStopped > 0) {
        setSuggestion(null);
        setOrganizeDays([]);
      } else {
        void refreshSuggestion();
      }
    }
  }

  // 언마운트 시 미리보기 objectURL 회수 (SPA 이동으로는 문서가 안 죽어 남는다).
  const pickedRef = useRef<PickedPhoto[]>([]);
  useEffect(() => {
    pickedRef.current = picked;
  }, [picked]);
  useEffect(
    () => () => pickedRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl)),
    [],
  );

  // 새 메시지 추가 / 새 대화 시작 시 스크롤 최하단으로 (리셋 땐 messages는 그대로라 boundaryAt도 의존)
  //
  // suggestion은 의존하지 않는다: 제안 카드는 대화 위에 **떠 있어서**(absolute)
  // 레이아웃 높이를 먹지 않는다. 예전엔 입력 바 위에 끼워 넣어 카드가 도착할 때마다
  // 목록이 줄었고, 그래서 여기서 따라 내려야 했다. 지금은 그럴 필요가 없다.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, boundaryAt]);

  // 입력창 높이 자동 조정 — 내용 없을 때 minHeight로 리셋, 입력하면 최대 maxHeight까지 확장
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "1px";
    const contentH = ta.scrollHeight;
    const nextH = Math.min(Math.max(contentH, INPUT_MIN_H), INPUT_MAX_H);
    ta.style.height = nextH + "px";
    // 최대 높이에 닿으면 스크롤을 열어준다. overflow가 계속 hidden이면 넘친 줄이
    // 잘려서 사라진다 — 브라우저는 커서만 보이게 내부 스크롤을 하므로 윗줄이
    // 글자 중간에서 끊긴다. 자라는 동안엔 hidden이라야 리사이즈 중 스크롤바가
    // 깜빡이지 않는다(그게 hidden을 넣은 원래 이유다).
    ta.style.overflowY = contentH > INPUT_MAX_H ? "auto" : "hidden";
    // 여러 줄이 되면 pill(999px)을 버린다. 높이 120px 박스에 999px를 주면 모서리가
    // 60px 곡선이라 첫 줄·마지막 줄의 앞글자를 깎아먹는다("록"이 "룩"으로 보인다).
    ta.style.borderRadius =
      nextH > INPUT_MIN_H ? "var(--radius-xl)" : "var(--radius-pill)";

    // 입력창이 자라면 대화 목록이 그만큼 줄어든다. 따라 내려주지 않으면 방금 온
    // 답변이 위로 밀려 가려진다. 높이가 *바뀔 때만* 내린다 — 매 타건마다 내리면
    // 사용자가 위로 올려 읽는 중에 끌어내리게 된다.
    if (prevInputH.current !== nextH) {
      prevInputH.current = nextH;
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [draft]);

  async function answerConsent(allow: boolean) {
    if (consentSaving) return;
    setConsentSaving(true);
    try {
      await setPhotoVisionConsentAction(allow);
      setVisionOptIn(allow);
    } catch {
      // 저장 실패해도 이번 첨부는 진행한다 — 다음에 다시 묻게 된다.
    } finally {
      setConsentSaving(false);
      setConsentOpen(false);
      // 동의하든 거부하든 사진은 첨부할 수 있다.
      fileRef.current?.click();
    }
  }

  function handlePick(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (fileRef.current) fileRef.current.value = "";
    if (files.length === 0) return;
    const room = MAX_IMAGES_PER_REQUEST - picked.length;
    if (room <= 0) {
      setError(`사진은 한 번에 ${MAX_IMAGES_PER_REQUEST}장까지 보낼 수 있어요`);
      return;
    }
    // 초과분을 조용히 버리지 않는다 — 몇 장만 담겼는지 알린다.
    if (files.length > room) {
      setError(
        `사진은 한 번에 ${MAX_IMAGES_PER_REQUEST}장까지예요. ${room}장만 담았어요.`,
      );
    }
    setPicked((prev) => [
      ...prev,
      ...files.slice(0, room).map((f) => ({
        id: crypto.randomUUID(),
        file: f,
        previewUrl: URL.createObjectURL(f),
      })),
    ]);
  }

  function removePhoto(id: string) {
    setPicked((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  }

  async function send(textArg?: string) {
    const text = (textArg ?? draft).trim();
    const photos = picked;
    // 한도가 차도 막지 않는다 — **기록은 캡을 쓰지 않는다.** 회상만 서버에서
    // 429로 걸러지고, 그건 메이의 말로 설명된다.
    if ((!text && photos.length === 0) || sending) return;
    setSending(true);
    setError(null);
    const userMsg: Message = {
      id: `local-${Date.now()}-u`,
      role: "user",
      content: text,
      createdAt: new Date().toISOString(),
      photoCount: photos.length || undefined,
    };
    setMessages((prev) => [...prev, userMsg]);
    setDraft("");
    setPicked([]);
    // 실패하면 보낸 것처럼 남기지 않고 입력 상태로 되돌린다. 예전엔 사진만 되돌리고
    // 글은 말풍선만 남긴 채 입력창을 비워, 기록된 줄 알았는데 원문이 사라졌다(점검 M13).
    // 기다리는 동안 새로 친 글이 있으면 덮지 않는다.
    const rollback = () => {
      setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
      if (photos.length > 0) setPicked(photos);
      if (text) setDraft((cur) => cur || text);
    };

    try {
      let res: Response;
      if (photos.length > 0) {
        // EXIF는 **압축 전에** 뽑는다 — 압축하면 메타데이터가 날아간다.
        const metas = await Promise.all(photos.map((p) => extractExif(p.file)));
        const files = await compressImages(photos.map((p) => p.file));
        // 사진은 버킷에 직접 올리고 경로만 보낸다(본문 4.5MB 한도 회피).
        const photoPaths = await uploadPhotosDirect(files);
        const fd = new FormData();
        fd.set("message", text);
        fd.set("photoPaths", JSON.stringify(photoPaths));
        fd.set("exifs", JSON.stringify(metas.map(exifToWire)));
        res = await fetch("/api/chat", { method: "POST", body: fd });
      } else {
        res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text }),
        });
      }
      const data = await readJson(res);
      if (!res.ok || !data) {
        // 한도 소진은 **에러가 아니라 대화**로 알린다. 빨간 배너로 띄우면 사용자가
        // 뭘 잘못한 것처럼 읽히고, "기록은 계속된다"는 사실도 전달되지 않는다.
        if (data?.capExhausted) {
          setCapExhausted(true);
          setMessages((prev) => [
            ...prev,
            {
              id: `local-${Date.now()}-cap`,
              role: "assistant",
              content:
                data?.error ??
                "오늘 기억을 꺼내보는 건 여기까지야. 기록은 계속 남길 수 있으니까 편하게 얘기해줘.",
              createdAt: new Date().toISOString(),
            },
          ]);
          return;
        }
        setError(
          responseErrorMessage(res, data, "메이가 잠시 응답하지 못했어요. 잠시 후 다시 시도해주세요."),
        );
        rollback();
        return;
      }
      photos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      setMessages((prev) => [
        // 캡처된 경우 방금 보낸 내 메시지에 "기록됨" 칩을 붙인다(칩은 record 메시지 아래).
        ...prev.map((m) =>
          m.id === userMsg.id
            ? {
                ...m,
                // 서버가 저장한 id로 교체 — 칩 교정 시트가 이 id로 호출한다.
                id: data.userMessageId ?? m.id,
                captureRef: data.captureRef ?? null,
              }
            : m,
        ),
        {
          id: `local-${Date.now()}-a`,
          role: "assistant",
          content: data.message,
          createdAt: new Date().toISOString(),
          relatedDiaries: data.relatedDiaries,
        },
      ]);
    } catch (e) {
      setError(
        e instanceof DirectUploadError
          ? e.message
          : "메이가 잠시 응답하지 못했어요. 잠시 후 다시 시도해주세요.",
      );
      rollback();
    } finally {
      setSending(false);
      setUsageSignal((n) => n + 1);
      // 이 메시지가 지난 날 일기에 조각으로 들어갔을 수 있다(날짜 라우팅).
      // 답변이 온 시점에 제안 숫자를 다시 맞춘다.
      void refreshSuggestion();
      textareaRef.current?.focus();
    }
  }

  // "현재 대화"(경계선 이후)가 비었는가 — 첫 사용이거나 방금 새 대화를 시작한 직후.
  // 이때 인사말+예시 칩을 보여준다. `messages.length === 0`으로 바꾸면 설정에서
  // 새 대화를 시작하고 돌아왔을 때 인사말이 안 떠 대화가 썰렁하게 시작된다.
  const currentEmpty = boundaryAt
    ? !messages.some((m) => m.createdAt >= boundaryAt)
    : messages.length === 0;

  const canSend =
    (!!draft.trim() || picked.length > 0) && !sending;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "calc(100svh - 52px - env(safe-area-inset-bottom))",
        backgroundColor: "var(--bg)",
      }}
    >
      {/* 헤더 — glass 블러 바 */}
      <header
        className="glass"
        style={{
          position: "relative",
          borderBottom: "1px solid var(--separator)",
          padding: "12px var(--space-5)",
          flexShrink: 0,
          textAlign: "center",
        }}
      >
        <h1
          style={{
            margin: 0,
            fontFamily: "var(--font-sans)",
            fontSize: "var(--text-md)",
            fontWeight: 600,
            letterSpacing: "var(--tracking-tight)",
            color: "var(--fg)",
          }}
        >
          {characterName}
        </h1>
        <p
          style={{
            margin: "2px 0 0 0",
            fontFamily: "var(--font-sans)",
            fontSize: "var(--text-xs)",
            color: "var(--fg-placeholder)",
            letterSpacing: 0,
          }}
        >
          내 일기를 기억하는 AI 친구
        </p>
        {/* 우: 설정. ("새 대화하기"는 설정 화면으로 옮겼다 — 여긴 설정 하나뿐) */}
        <div
          style={{
            position: "absolute",
            right: "var(--space-4)",
            top: "50%",
            transform: "translateY(-50%)",
          }}
        >
          <SettingsLink />
        </div>
      </header>

      {/* 목록 영역 — 스크롤하지 않는 래퍼. 제안 카드가 이 안에서 떠 있어야
          스크롤을 따라 움직이지 않고, 헤더를 덮지도 않는다. */}
      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex" }}>
      {/* 제안 — 카톡 공지처럼 대화 위에 **떠 있다**(absolute).
          목록 *안*에 두면 스크롤과 함께 사라지고, 레이아웃에 끼우면 대화를 밀어
          올린다 — 둘 다 겪었다. 띄우면 뒤 대화가 전부 보이면서 버튼만 남는다. */}
      {suggestion && (
        <div
          style={{
            position: "absolute",
            top: "var(--space-2)",
            left: "var(--space-4)",
            right: "var(--space-4)",
            zIndex: 20,
            display: "flex",
            justifyContent: suggestionCollapsed ? "flex-start" : "stretch",
            // 래퍼는 클릭을 통과시키고(뒤 대화 스크롤 가능), 카드 본체만 받는다.
            pointerEvents: "none",
          }}
        >
          <div style={{ pointerEvents: "auto", width: "100%" }}>
          <OrganizeSuggestionCard
            suggestion={suggestion}
            busy={organizing}
            collapsed={suggestionCollapsed}
            onAccept={() => void handleOrganize()}
            // 접기/펼치기만 한다. 서버에 스누즈를 기록하지 않으므로 새로고침하면
            // 다시 펼친 상태로 돌아온다(스펙 §3.2).
            onToggle={() => setSuggestionCollapsed((v) => !v)}
            allDays={organizeDays.length}
            progress={organizeProgress}
            onAcceptAll={() => void handleOrganizeAll()}
          />
          </div>
        </div>
      )}

      {/* 메시지 목록 */}
      <div
        ref={listRef}
        style={{
          flex: 1,
          padding: "var(--space-4) var(--space-4)",
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          gap: 0,
        }}
      >
        {currentEmpty && (
          <Greeting
            // 메이는 반말로 말한다 — 인사·한도 안내만 존댓말이라 한 사람이 두 말투를 썼다(점검 L16).
            text={`안녕, 나는 ${characterName}야.\n일기에 대해 뭐든 편하게 물어봐.`}
            sending={sending}
            capExhausted={capExhausted}
            onPick={(q) => void send(q)}
          />
        )}

        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const sameSenderAsPrev = prev?.role === m.role;
          const photoCount = photoCountOf(m);
          // URL이 아직 안 온 사진은 "📷 사진 N장"으로 남는다(썸네일은 부가 정보).
          const thumbs = photoIdsOf(m)
            .map((id) => photoUrls[id])
            .filter((u): u is string => !!u);
          const ref = m.captureRef ?? null;
          // entries 없는 구버전 행(Plan 04 배포분)은 대표 세 키로 폴백한다 —
          // 안 하면 운영에 쌓인 과거 칩이 전부 깨진다.
          const captureEntries = ref
            ? (ref.entries ?? [
                { dateKey: ref.dateKey, diaryId: ref.diaryId, imageIds: [] },
              ])
            : [];
          // 날짜가 바뀌면(또는 첫 메시지) 날짜 구분선 — 카톡식 연속 스크롤 + 날짜 divider.
          const showDateDivider =
            !prev || dayKey(prev.createdAt, timeZone) !== dayKey(m.createdAt, timeZone);
          // 구분선은 날짜 하나로 통일한다. 예전엔 "새 대화" 경계선이 이 자리를
          // 가로채서, 리셋한 날의 날짜 표시가 통째로 사라졌다.
          return (
            <Fragment key={m.id}>
              {showDateDivider && <DateDivider label={dayDividerLabel(m.createdAt, timeZone)} />}
              <div
                style={{
                  marginTop: showDateDivider ? 0 : sameSenderAsPrev ? 4 : 12,
                }}
              >
                <Bubble role={m.role} showAvatar={!sameSenderAsPrev}>
                  {/* 사진은 **텍스트가 있어도** 표시한다. 예전엔 본문이 있으면
                      사진 표시를 안 해서, 사진+글을 보내면 대화에서 사진의 흔적이
                      통째로 사라졌다("사진이 날아갔다"로 읽힘). */}
                  {photoCount > 0 &&
                    (thumbs.length > 0 ? (
                      <span
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 4,
                          marginBottom: m.content ? 6 : 0,
                        }}
                      >
                        {thumbs.map((url, i) => (
                          // 로컬/서명 URL이라 next/image 최적화 대상이 아니다.
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            key={i}
                            src={url}
                            alt=""
                            style={{
                              width: 96,
                              height: 96,
                              objectFit: "cover",
                              borderRadius: "var(--radius-sm)",
                              display: "block",
                            }}
                          />
                        ))}
                      </span>
                    ) : (
                      <span
                        style={{
                          display: "block",
                          fontSize: "var(--text-sm)",
                          opacity: 0.75,
                          marginBottom: m.content ? 4 : 0,
                        }}
                      >
                        📷 사진 {photoCount}장
                      </span>
                    ))}
                  {m.content}
                </Bubble>
                {m.role === "assistant" && m.relatedDiaries && m.relatedDiaries.length > 0 && (
                  <div style={{ paddingLeft: 36 }}>
                    <RelatedDiaryChips diaries={m.relatedDiaries} onNavigate={(id) => router.push(`/diary/${id}`)} />
                  </div>
                )}
                {/* 저장 확인은 시스템 멘트가 아니라 은근한 칩으로 (스펙 §3).
                    탭하면 교정 시트 — 날짜가 틀렸을 때 고칠 수 있는 유일한 입구다. */}
                {m.role === "user" && ref && (
                  <div style={{ marginTop: 4, textAlign: "right" }}>
                    <button
                      type="button"
                      // 낙관적 메시지(local-)는 서버에 없어 교정할 수 없다.
                      disabled={m.id.startsWith("local-")}
                      onClick={() =>
                        setCorrecting({
                          messageId: m.id,
                          entries: captureEntries,
                          dateKey: ref.dateKey,
                        })
                      }
                      style={{
                        background: "none",
                        border: "none",
                        padding: 0,
                        cursor: m.id.startsWith("local-") ? "default" : "pointer",
                        fontFamily: "var(--font-sans)",
                        fontSize: "var(--text-xs)",
                        color: "var(--fg-placeholder)",
                      }}
                    >
                      {captureEntries.length === 1
                        ? `📖 ${ref.label} 일기에 기록됨`
                        : `📖 ${captureEntries.length}일에 나눠 기록됨`}
                    </button>
                  </div>
                )}
              </div>
            </Fragment>
          );
        })}

        {/* 경계가 모든 메시지 뒤(방금 설정에서 새 대화 시작)이면 인사말로 다시 연다.
            구분선은 두지 않는다 — 인사말 말풍선 자체가 "여기서 다시 시작"이라는 표시고,
            선을 얹으면 날짜 구분선과 의미가 겹친다. */}
        {boundaryAt &&
          messages.length > 0 &&
          messages[messages.length - 1].createdAt < boundaryAt && (
            <Greeting
              text={"다시 만나서 반가워.\n뭐든 편하게 물어봐."}
              sending={sending}
              capExhausted={capExhausted}
              onPick={(q) => void send(q)}
            />
          )}

        {sending && (
          <div style={{ marginTop: 12 }}>
            <TypingIndicator />
          </div>
        )}
      </div>
      </div>

      {/* 에러 배너 — 한도 소진은 여기 오지 않는다(대화 말풍선으로 알린다) */}
      {error && (
        <div
          role="alert"
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: "var(--text-xs)",
            color: "var(--danger)",
            backgroundColor: "color-mix(in srgb, var(--danger) 8%, transparent)",
            padding: "var(--space-2) var(--space-5)",
            borderTop: "1px solid var(--separator)",
            textAlign: "center",
          }}
        >
          {error}
        </div>
      )}

      {/* 입력 바 — glass */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="glass"
        style={{
          borderTop: "1px solid var(--separator)",
          padding: "var(--space-2) var(--space-4)",
          paddingBottom: "var(--space-2)",
          flexShrink: 0,
        }}
      >
        <div style={{ padding: "0 var(--space-2) 4px" }}>
          <AiUsageCounter
            refreshSignal={usageSignal}
            align="right"
            variant="low-only"
          />
        </div>
        {picked.length > 0 && (
          <div
            style={{
              display: "flex",
              gap: "var(--space-2)",
              overflowX: "auto",
              padding: "4px var(--space-2) var(--space-2)",
            }}
          >
            {picked.map((p) => (
              <div key={p.id} style={{ position: "relative", flexShrink: 0 }}>
                {/* 로컬 objectURL이라 next/image의 최적화 대상이 아니다. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.previewUrl}
                  alt=""
                  style={{
                    width: 56,
                    height: 56,
                    objectFit: "cover",
                    borderRadius: "var(--radius-sm)",
                    display: "block",
                  }}
                />
                {/* 제거는 **항상 보이게** — 탭해야 나타나는 숨은 어포던스 금지. */}
                <button
                  type="button"
                  onClick={() => removePhoto(p.id)}
                  aria-label="사진 빼기"
                  style={{
                    position: "absolute",
                    top: -5,
                    right: -5,
                    width: 20,
                    height: 20,
                    padding: 0,
                    borderRadius: "var(--radius-pill)",
                    border: "none",
                    backgroundColor: "var(--fg)",
                    color: "var(--bg)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <X size={12} aria-hidden strokeWidth={2.5} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div
          style={{
            display: "flex",
            gap: "var(--space-2)",
            alignItems: "flex-end",
          }}
        >
          {/* label이 아니라 button — label은 a11y 트리에 안 잡히고 키보드로도 못 간다. */}
          <button
            type="button"
            className="pressable"
            aria-label="사진 첨부"
            disabled={sending}
            onClick={() => {
              if (visionOptIn === null) setConsentOpen(true);
              else fileRef.current?.click();
            }}
            // 누를 영역은 44px, 보이는 원은 34px 그대로 — 음수 여백으로 자리도 34px를 유지한다(점검 L19).
            style={{ ...HIT_44, margin: -5, cursor: sending ? "not-allowed" : "pointer" }}
          >
            <span
              style={{
                ...CIRCLE_34,
                backgroundColor: "var(--fill-2)",
                color: "var(--fg-muted)",
              }}
            >
              <ImagePlus size={18} aria-hidden />
            </span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            onChange={handlePick}
            style={{ display: "none" }}
          />
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            // disabled면 포커스를 잃어 보낼 때마다 모바일 키보드가 닫혔다(점검 L15).
            // readOnly는 포커스를 유지한 채 전송 중 입력만 막는다. 전송은 버튼·send()가 막는다.
            readOnly={sending}
            // 한도가 차도 입력은 열어둔다 — 기록은 캡을 쓰지 않는다.
            // "물어보기"는 회상만 가리켰다 — 이 입력창은 이제 기록이 주 용도다.
            placeholder={`${characterName}에게 말하기`}
            aria-label="메시지 입력"
            style={{
              flex: 1,
              resize: "none",
              height: INPUT_MIN_H,
              maxHeight: INPUT_MAX_H,
              overflow: "hidden",
              padding: "9px var(--space-4)",
              border: "none",
              borderRadius: "var(--radius-pill)",
              backgroundColor: "var(--fill-2)",
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-md)",
              color: "var(--fg)",
              outline: "none",
              lineHeight: "var(--leading-normal)",
              display: "block",
            }}
          />
          <button
            type="submit"
            disabled={!canSend}
            aria-label="전송"
            style={{ ...HIT_44, margin: -5, cursor: canSend ? "pointer" : "not-allowed" }}
          >
            <span
              style={{
                ...CIRCLE_34,
                backgroundColor: canSend ? "var(--tint)" : "var(--fill-1)",
                color: canSend ? "var(--on-tint)" : "var(--fg-placeholder)",
                transition: "background-color var(--duration-fast), color var(--duration-fast)",
              }}
            >
              <ArrowUp size={16} aria-hidden strokeWidth={2.5} />
            </span>
          </button>
        </div>
      </form>

      {correcting && (
        <CaptureCorrectionSheet
          isOpen
          onClose={() => setCorrecting(null)}
          onMoved={({ dateKey, diaryId }) =>
            setMessages((prev) =>
              prev.map((m) =>
                m.id === correcting.messageId && m.captureRef
                  ? {
                      ...m,
                      captureRef: {
                        ...m.captureRef,
                        diaryId,
                        dateKey,
                        label: dateKeyLabel(dateKey),
                        entries: [
                          {
                            dateKey,
                            diaryId,
                            imageIds: correcting.entries[0]?.imageIds ?? [],
                          },
                        ],
                      },
                    }
                  : m,
              ),
            )
          }
          chatMessageId={correcting.messageId}
          entries={correcting.entries}
          dateKey={correcting.dateKey}
        />
      )}

      <PhotoConsentSheet
        isOpen={consentOpen}
        onAllow={() => void answerConsent(true)}
        onDeny={() => void answerConsent(false)}
        // 오버레이로 닫으면 결정을 기록하지 않는다 — 다음 첨부 때 다시 묻는다.
        onDismiss={() => setConsentOpen(false)}
        isLoading={consentSaving}
      />
    </div>
  );
}

// ── 빈 현재 대화 인사 — 메이 인사말 + 예시 질문 칩 (첫 사용 / 새 대화 직후 공용) ──
function Greeting({
  text,
  sending,
  capExhausted,
  onPick,
}: {
  text: string;
  sending: boolean;
  capExhausted: boolean;
  onPick: (q: string) => void;
}) {
  return (
    <>
      <Bubble role="assistant">{text}</Bubble>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-start",
          gap: "var(--space-2)",
          marginTop: "var(--space-3)",
          paddingLeft: 2,
        }}
      >
        {EXAMPLE_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => onPick(q)}
            disabled={sending || capExhausted}
            className="pressable"
            style={{
              padding: "8px var(--space-4)",
              borderRadius: "var(--radius-pill)",
              border: "1px solid var(--separator)",
              backgroundColor: "var(--surface)",
              color: "var(--tint)",
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-sm)",
              fontWeight: 500,
              cursor: sending || capExhausted ? "not-allowed" : "pointer",
              textAlign: "left",
            }}
          >
            {q}
          </button>
        ))}
      </div>
    </>
  );
}

// ── 버블 ──────────────────────────────────────────────────
function Bubble({
  role,
  children,
  muted,
  showAvatar = true,
}: {
  role: Role;
  children: React.ReactNode;
  muted?: boolean;
  showAvatar?: boolean;
}) {
  const isUser = role === "user";
  return (
    <div
      style={{
        display: "flex",
        justifyContent: isUser ? "flex-end" : "flex-start",
        alignItems: "flex-end",
        gap: 8,
      }}
    >
      {/* 메이 아바타 — "내 일기를 기억하는 친구"의 시각적 정체성.
          연속 버블에선 자리만 유지해 정렬을 지킨다. */}
      {!isUser &&
        (showAvatar ? (
          <MeiAvatar />
        ) : (
          <span aria-hidden style={{ width: 28, flexShrink: 0 }} />
        ))}
      <div
        style={{
          maxWidth: "78%",
          padding: "10px 14px",
          borderRadius: 18,
          backgroundColor: isUser ? "var(--tint)" : "var(--tint-soft)",
          color: isUser ? "var(--on-tint)" : "var(--fg)",
          fontFamily: "var(--font-sans)",
          fontSize: 16,
          lineHeight: "var(--leading-relaxed)",
          whiteSpace: "pre-wrap",
          opacity: muted ? 0.5 : 1,
        }}
      >
        {children}
      </div>
    </div>
  );
}

// 메이 아바타 — 코랄 원 + 흰 스파크 (AI 친구의 최소 캐릭터 층)
function MeiAvatar() {
  return (
    <span
      aria-hidden
      style={{
        width: 28,
        height: 28,
        borderRadius: "50%",
        backgroundColor: "var(--tint)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        boxShadow: "var(--shadow-xs)",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="#FFFFFF">
        <path d="M12 3 L13.8 9.2 L20 11 L13.8 12.8 L12 19 L10.2 12.8 L4 11 L10.2 9.2 Z" />
      </svg>
    </span>
  );
}

// ── 타이핑 인디케이터 ──────────────────────────────────────
function TypingIndicator() {
  return (
    <>
      <style>{`
        @keyframes _dot-bounce {
          0%, 60%, 100% { transform: translateY(0); opacity: 0.4; }
          30%            { transform: translateY(-5px); opacity: 1; }
        }
        ._dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--fg-placeholder); animation: _dot-bounce 1.2s ease-in-out infinite; }
        ._dot:nth-child(2) { animation-delay: 0.2s; }
        ._dot:nth-child(3) { animation-delay: 0.4s; }
      `}</style>
      <div
        style={{
          display: "flex",
          justifyContent: "flex-start",
          alignItems: "flex-end",
          gap: 8,
        }}
      >
        <MeiAvatar />
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "12px 16px",
            borderRadius: 18,
            backgroundColor: "var(--tint-soft)",
          }}
        >
          <span className="_dot" />
          <span className="_dot" />
          <span className="_dot" />
        </div>
      </div>
    </>
  );
}

// ── 날짜 구분선 ────────────────────────────────────────────
function DateDivider({ label }: { label: string }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "center",
        margin: "var(--space-4) 0 var(--space-2)",
      }}
    >
      <span
        style={{
          fontFamily: "var(--font-sans)",
          fontSize: "var(--text-xs)",
          fontWeight: 500,
          color: "var(--fg-placeholder)",
          backgroundColor: "var(--fill-1)",
          padding: "3px var(--space-3)",
          borderRadius: "var(--radius-pill)",
        }}
      >
        {label}
      </span>
    </div>
  );
}

// ── 관련 일기 칩 ───────────────────────────────────────────
function RelatedDiaryChips({
  diaries,
  onNavigate,
}: {
  diaries: RelatedDiary[];
  onNavigate: (id: string) => void;
}) {
  return (
    <div style={{ marginTop: "var(--space-2)", paddingLeft: 2 }}>
      <p
        style={{
          margin: "0 0 var(--space-1) 0",
          fontFamily: "var(--font-sans)",
          fontSize: "var(--text-xs)",
          color: "var(--fg-placeholder)",
        }}
      >
        관련된 일기
      </p>
      <div
        className="hide-scrollbar"
        style={{
          display: "flex",
          overflowX: "auto",
          gap: "var(--space-2)",
        }}
      >
        {diaries.map((d) => {
          const dateLabel = new Date(d.createdAt).toLocaleDateString("ko-KR", {
            timeZone: "Asia/Seoul",
            month: "long",
            day: "numeric",
          });
          return (
            <button
              key={d.id}
              type="button"
              onClick={() => onNavigate(d.id)}
              className="pressable"
              style={{
                backgroundColor: "var(--surface)",
                border: "none",
                borderRadius: "var(--radius-md)",
                boxShadow: "var(--shadow-xs)",
                fontFamily: "var(--font-sans)",
                padding: "var(--space-2) var(--space-3)",
                whiteSpace: "nowrap",
                cursor: "pointer",
                flexShrink: 0,
                textAlign: "left",
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              <span
                style={{
                  fontSize: "var(--text-xs)",
                  color: "var(--fg-placeholder)",
                  lineHeight: 1,
                }}
              >
                {dateLabel}
              </span>
              {d.title?.trim() && (
                <span
                  style={{
                    fontSize: "var(--text-sm)",
                    fontWeight: 600,
                    color: "var(--fg)",
                    lineHeight: 1.3,
                  }}
                >
                  {d.title.trim()}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
