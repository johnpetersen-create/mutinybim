/**
 * @jest-environment node
 *
 * #2320: the strict CSV reader behind filling schedule cells from pasted text.
 * Quoting follows RFC 4180; anything loose, oversized or with control
 * characters is refused as a whole, with the line it was on.
 */
import { parseScheduleCsv, SCHEDULE_CSV_MAX_COLUMNS, SCHEDULE_CSV_MAX_LINES } from "../src/schedules/engine";

const fields = (text: string) => parseScheduleCsv(text).map((r) => [r.line, ...r.fields]);

describe("parseScheduleCsv", () => {
  it("reads quoted commas, doubled quotes and line breaks, and keeps the file's line numbers", () => {
    expect(fields('a,b\r\n"x, y","say ""hi"""\n"two\nlines",z\n\nlast,\n')).toEqual([
      [1, "a", "b"],
      [2, "x, y", 'say "hi"'],
      [3, "two\nlines", "z"],
      [6, "last", ""],
    ]);
  });

  it("keeps a leading = as plain text: the reader never evaluates anything", () => {
    expect(fields('Mark,Note\nA,=1+2\nB,"=SUM(A1:A9)"')).toEqual([[1, "Mark", "Note"], [2, "A", "=1+2"], [3, "B", "=SUM(A1:A9)"]]);
  });

  it("drops a byte order mark and reads an empty last value", () => {
    expect(fields("\ufeffMark,Note\nA,")).toEqual([[1, "Mark", "Note"], [2, "A", ""]]);
  });

  it("refuses loose quoting with the line it is on", () => {
    expect(() => parseScheduleCsv('a,b\nx,"open')).toThrow(/starts on line 2 never closes/);
    expect(() => parseScheduleCsv('a,b\nx,ab"c')).toThrow(/Line 2 has a quote inside an unquoted value/);
    expect(() => parseScheduleCsv('a,b\nx,"ab"c')).toThrow(/Line 2 has text after a closing quote/);
  });

  it("refuses control characters", () => {
    expect(() => parseScheduleCsv("a,b\nx,\u0000")).toThrow(/control character/);
    expect(() => parseScheduleCsv("a,b\nx,\u001b[31m")).toThrow(/control character/);
    expect(() => parseScheduleCsv("a,b\nx,\u0085")).toThrow(/control character/);
  });

  it("refuses text over 256 KB, too many lines, too many values or a very long value", () => {
    expect(() => parseScheduleCsv("a\n" + "é".repeat(130 * 1024))).toThrow(/larger than 256 KB/);
    expect(() => parseScheduleCsv(["a", ...Array.from({ length: SCHEDULE_CSV_MAX_LINES + 1 }, (_, i) => String(i))].join("\n"))).toThrow(/more than 2000 data lines/);
    expect(parseScheduleCsv(["a", ...Array.from({ length: SCHEDULE_CSV_MAX_LINES }, (_, i) => String(i))].join("\n"))).toHaveLength(SCHEDULE_CSV_MAX_LINES + 1);
    expect(() => parseScheduleCsv(Array.from({ length: SCHEDULE_CSV_MAX_COLUMNS + 1 }, () => "x").join(","))).toThrow(/more than 200 values/);
    expect(() => parseScheduleCsv(`a\n${"x".repeat(4001)}`)).toThrow(/longer than 4000 characters/);
  });
});

it("enforces the UTF-8 cap even when an unpaired surrogate precedes a multibyte character", () => {
  const oversized = ["a", ...Array.from({ length: 24 }, () => "\ud800界".repeat(1900))].join("\n");
  expect(() => parseScheduleCsv(oversized)).toThrow(/larger than 256 KB/);
});
