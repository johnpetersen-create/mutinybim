/**
 * @jest-environment node
 *
 * The README's counts block: numbers that `npm run docs` fills in from the
 * code, rounded so the line does not change with every pull request.
 */
import { COUNTS_END, COUNTS_START, countsBlock, shownCount, withCounts } from "../readme-counts";

describe("README counts", () => {
  it("states a small count exactly and rounds a large one down to its leading digit", () => {
    expect(shownCount(0)).toBe("0");
    expect(shownCount(9)).toBe("9");
    expect(shownCount(19)).toBe("19");
    expect(shownCount(20)).toBe("20+");
    expect(shownCount(53)).toBe("50+");
    expect(shownCount(672)).toBe("600+");
    expect(shownCount(699)).toBe("600+");
    expect(shownCount(700)).toBe("700+");
    expect(shownCount(2345)).toBe("2,000+");
  });

  it("never states more than the real count", () => {
    for (let n = 0; n < 5000; n += 7) {
      const shown = Number(shownCount(n).replace(/[+,]/g, ""));
      expect(shown).toBeLessThanOrEqual(n);
    }
  });

  it("refuses a count that is not a whole number", () => {
    expect(() => shownCount(-1)).toThrow(/whole number/);
    expect(() => shownCount(2.5)).toThrow(/whole number/);
  });

  it("writes a table row per count, linked to the page that lists them", () => {
    const block = countsBlock([{ what: "Example scripts", count: 672, link: "docs/reference/examples.md" }]);
    expect(block).toContain("Do not edit by hand");
    expect(block).toContain("| [Example scripts](docs/reference/examples.md) | 600+ |");
  });

  it("replaces only the text between the markers, and twice gives the same README", () => {
    const readme = `# Title\n\nBefore.\n\n${COUNTS_START}\nold numbers\n${COUNTS_END}\n\nAfter.\n`;
    const once = withCounts(readme, "new numbers");
    expect(once).toBe(`# Title\n\nBefore.\n\n${COUNTS_START}\nnew numbers\n${COUNTS_END}\n\nAfter.\n`);
    expect(withCounts(once, "new numbers")).toBe(once);
  });

  it("reads a README checked out with CRLF line endings", () => {
    const readme = `Before.\r\n${COUNTS_START}\r\n${COUNTS_END}\r\nAfter.\r\n`;
    expect(withCounts(readme, "n")).toBe(`Before.\n${COUNTS_START}\nn\n${COUNTS_END}\nAfter.\n`);
  });

  it("refuses a README whose markers are missing, doubled or out of order", () => {
    expect(() => withCounts("no markers", "n")).toThrow(/counts:start/);
    expect(() => withCounts(`${COUNTS_END}\n${COUNTS_START}`, "n")).toThrow(/counts:start/);
    expect(() => withCounts(`${COUNTS_START}\n${COUNTS_END}\n${COUNTS_START}\n${COUNTS_END}`, "n")).toThrow(/counts:start/);
  });
});
