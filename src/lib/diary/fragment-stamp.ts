import { dateKeyInZone, formatHmInZone } from "@/lib/tz";

/**
 * 조각 시각 라벨. 보는 기기 시간대 기준 날짜가 일기 날짜와 같으면 "21:40",
 * 다른 날이면 "12/16 09:12", 해가 다르면 "2025/12/16 09:12".
 */
export function fragmentStampLabel(
  createdAt: Date,
  diaryDateKey: string,
  timeZone: string,
): string {
  const hm = formatHmInZone(createdAt, timeZone);
  const key = dateKeyInZone(createdAt, timeZone);
  if (key === diaryDateKey) return hm;
  const [y, m, d] = key.split("-").map(Number);
  const sameYear = key.slice(0, 4) === diaryDateKey.slice(0, 4);
  return `${sameYear ? "" : `${y}/`}${m}/${d} ${hm}`;
}
