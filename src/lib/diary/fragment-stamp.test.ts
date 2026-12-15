import { describe, expect, it } from "vitest";
import { fragmentStampLabel } from "@/lib/diary/fragment-stamp";

const Z = "Asia/Seoul";

describe("fragmentStampLabel", () => {
  it("같은 날이면 시각만", () =>
    expect(fragmentStampLabel(new Date("2026-12-15T12:40:00Z"), "2026-12-15", Z)).toBe("21:40"));
  it("다른 날이면 월/일 + 시각", () =>
    expect(fragmentStampLabel(new Date("2026-12-16T00:12:00Z"), "2026-12-15", Z)).toBe("12/16 09:12"));
  it("한 자리 월·일은 0을 채우지 않는다", () =>
    expect(fragmentStampLabel(new Date("2027-01-04T23:05:00Z"), "2027-01-02", Z)).toBe("1/5 08:05"));
  it("해가 다르면 연도까지", () =>
    expect(fragmentStampLabel(new Date("2025-12-16T00:12:00Z"), "2026-12-15", Z)).toBe("2025/12/16 09:12"));
  it("보는 기기 시간대 기준", () =>
    expect(
      fragmentStampLabel(new Date("2026-12-16T00:12:00Z"), "2026-12-15", "America/Los_Angeles"),
    ).toBe("16:12"));
});
