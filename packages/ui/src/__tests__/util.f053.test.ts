// F053 section 0.12: formatDateTime. ASCII only.
import { describe, expect, it } from "vitest";
import { formatDateTime } from "../util";

describe("formatDateTime", () => {
  it("a valid date: the locale date and time with the spec's options", () => {
    const iso = "2026-12-18T15:04:00.000Z";
    const want = new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    expect(formatDateTime(iso)).toBe(want);
    expect(formatDateTime(iso)).toContain("2026");
  });

  it("en-US shape: Dec 18, 2026, 3:04 PM (local time)", () => {
    const d = new Date(2026, 11, 18, 15, 4);
    const out = formatDateTime(d.toISOString());
    // Only assert the shape when the runtime's default locale is en-US.
    if (new Intl.DateTimeFormat().resolvedOptions().locale === "en-US") {
      expect(out.replace(/\s/g, " ")).toBe("Dec 18, 2026, 3:04 PM");
    } else {
      expect(out.length).toBeGreaterThan(0);
    }
  });

  it("an invalid date is empty", () => {
    expect(formatDateTime("not a date")).toBe("");
    expect(formatDateTime("")).toBe("");
  });
});
