/** @jest-environment node */
import { reviewPdfGantt, type PdfGanttSource } from "@permitzip/bim-kernel/schedules";

const SOURCE: PdfGanttSource = { underlayId: "programme-01", name: "Programme.pdf", page: 2, sourceDigest: `sha256:${"ab".repeat(32)}` };
const at = (left: number, top: number, page = 2) => ({ kind: "pdf_page", page, region: { left, top, right: left + 0.1, bottom: top + 0.05 } });
const confirmed = (date: string, left = 0.2) => ({ state: "confirmed", locator: at(left, 0.2), date });
const pending = (left = 0.5) => ({ state: "pending", locator: at(left, 0.2) });
const row = (id: string, label: string, start: unknown, endExclusive: unknown) => ({ id, label, start, endExclusive });
const review = (...rows: unknown[]) => reviewPdfGantt({ rows }, SOURCE);

describe("reviewPdfGantt", () => {
  it("returns confirmed bands with the dates a person read, and pending ones with what is still missing", () => {
    const result = review(
      row("survey", "Survey", confirmed("2026-02-02"), confirmed("2026-02-09", 0.5)),
      row("delivery", "Equipment delivery", confirmed("2026-02-09"), pending()),
      row("fit-out", "Fit-out", pending(0.2), pending()),
    );
    expect(result.rows.map((r) => [r.id, r.status, r.start, r.endExclusive, r.pending])).toEqual([
      ["survey", "confirmed", "2026-02-02", "2026-02-09", undefined],
      ["delivery", "pending", undefined, undefined, ["endExclusive"]],
      ["fit-out", "pending", undefined, undefined, ["start", "endExclusive"]],
    ]);
    expect(result.rows[0]!.endExclusiveAt).toEqual(at(0.5, 0.2));
    expect([result.confirmedCount, result.pendingCount, result.invalidCount]).toEqual([1, 2, 0]);
    expect(result.source).toBe(SOURCE);
    expect(result.scope).toBe("person_confirmed_dates_only");
    expect(result.summary).toBe("1 band confirmed, 2 bands waiting for a date, 0 rows to fix, on page 2 of Programme.pdf.");
  });

  it("keeps repeated labels apart and refuses a repeated id on the later row", () => {
    const result = review(
      row("pour-1", "Pour", confirmed("2026-03-02"), confirmed("2026-03-03", 0.5)),
      row("pour-2", "Pour", confirmed("2026-03-09"), confirmed("2026-03-10", 0.5)),
      row("pour-1", "Pour", confirmed("2026-03-16"), confirmed("2026-03-17", 0.5)),
    );
    expect(result.rows.map((r) => [r.index, r.id, r.status])).toEqual([[1, "pour-1", "confirmed"], [2, "pour-2", "confirmed"], [3, "pour-1", "invalid"]]);
    expect(result.rows[2]!.reason).toContain("used by an earlier row");
  });

  it("refuses an end that is not after its start, and a date that is not a real day", () => {
    const result = review(
      row("same-day", "Same day", confirmed("2026-02-09"), confirmed("2026-02-09", 0.5)),
      row("backwards", "Backwards", confirmed("2026-02-09"), confirmed("2026-02-02", 0.5)),
      row("leap", "Leap", confirmed("2025-02-29"), pending()),
      row("format", "Format", confirmed("09/02/2026"), pending()),
    );
    expect(result.rows.map((r) => r.status)).toEqual(["invalid", "invalid", "invalid", "invalid"]);
    expect(result.rows[0]!.reason).toContain("not after the start");
    expect(result.rows[1]!.startAt).toEqual(at(0.2, 0.2));
    expect(result.rows[2]!.reason).toContain("not a real day");
    expect(result.invalidCount).toBe(4);
  });

  it("refuses a region off the page, an empty region, a region on another page and a pending end with a date", () => {
    const result = review(
      row("off", "Off the page", { state: "confirmed", locator: { kind: "pdf_page", page: 2, region: { left: 0.95, top: 0.2, right: 1.05, bottom: 0.25 } }, date: "2026-02-02" }, pending()),
      row("empty", "Empty", { state: "confirmed", locator: { kind: "pdf_page", page: 2, region: { left: 0.3, top: 0.2, right: 0.3, bottom: 0.25 } }, date: "2026-02-02" }, pending()),
      row("page", "Other page", { state: "confirmed", locator: at(0.2, 0.2, 1), date: "2026-02-02" }, pending()),
      row("dated", "Dated pending", confirmed("2026-02-02"), { ...pending(), date: "2026-02-09" }),
      row("state", "Unknown state", confirmed("2026-02-02"), { state: "guessed", locator: at(0.5, 0.2) }),
    );
    expect(result.rows.map((r) => r.reason)).toEqual([
      "The start needs a page from 1 and a region of fractions from 0 to 1.",
      "The start region is empty: left must be less than right and top less than bottom.",
      "The start is on page 1, but Programme.pdf links page 2. Cite a region on the linked page.",
      "The end is pending but has a date. Mark it confirmed, or leave the date out.",
      "The end state must be \"confirmed\" or \"pending\".",
    ]);
  });

  it("refuses rows without a usable id or label, and a layout that is not a list of rows", () => {
    const result = review("not a row", row("", "No id", pending(0.2), pending()), row("no-label", "  ", pending(0.2), pending()));
    expect(result.rows.map((r) => [r.index, r.id, r.status])).toEqual([[1, null, "invalid"], [2, null, "invalid"], [3, "no-label", "invalid"]]);
    expect(() => reviewPdfGantt({ bands: [] }, SOURCE)).toThrow("{ rows: [...] }");
    expect(() => reviewPdfGantt({ rows: [] }, SOURCE)).toThrow("between 1 and 1000 rows");
  });

  it("says when the linked PDF has no stored digest", () => {
    const result = reviewPdfGantt({ rows: [row("survey", "Survey", confirmed("2026-02-02"), confirmed("2026-02-09", 0.5))] }, { ...SOURCE, sourceDigest: null });
    expect(result.summary).toContain("no stored digest");
  });
});
