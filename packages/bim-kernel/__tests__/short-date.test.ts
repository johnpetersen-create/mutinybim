// @mutinybim-bare-kernel
import { shortDate } from "../src/graph/names";

it("labels decisions by UTC day and preserves missing or unparseable input", () => {
  expect(shortDate(undefined)).toBeNull();
  expect(shortDate("")).toBeNull();
  expect(shortDate("pending")).toBe("pending");
  expect(shortDate("2024-02-29")).toBe("Feb 29");
  expect(shortDate("2025-01-01T00:15:00+01:00")).toBe("Dec 31");
  expect(shortDate("2024-12-31T23:45:00-01:00")).toBe("Jan 1");
});

it("avoids per-decision locale formatter setup", () => {
  const localize = jest.spyOn(Date.prototype, "toLocaleDateString");
  const construct = jest.spyOn(Intl, "DateTimeFormat");
  try {
    shortDate("2024-01-01");
    shortDate("2024-01-02");
    expect(localize).not.toHaveBeenCalled();
    expect(construct).not.toHaveBeenCalled();
  } finally {
    construct.mockRestore();
    localize.mockRestore();
  }
});
