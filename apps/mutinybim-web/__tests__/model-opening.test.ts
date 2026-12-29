/** @jest-environment node */
import { openHref } from "../src/model-opening";

const entries = "one:main:M-001,two:ab12:A1.1,three:main:ifc,four:main:level";

it("opens the selected drawing, including a drawing on a branch", () => {
  expect(openHref("one", entries)).toBe("/m/one?view=sheet&sheet=M-001");
  expect(openHref("two", entries)).toBe("/m/two?branch=ab12&view=sheet&sheet=A1.1");
  expect(openHref("three", entries)).toBe("/m/three?view=3d&opening=1");
  expect(openHref("four", entries)).toBe("/m/four?view=plan");
  expect(openHref("three", "three:copy:ifc")).toBe("/m/three?branch=copy&view=3d&opening=1");
  expect(openHref("four", "four:copy:level")).toBe("/m/four?branch=copy&view=plan");
});

it("keeps the normal plan for missing and malformed settings", () => {
  for (const value of [entries, "x:main:", "x:../branch:A", "x:main:E&branch=other", "x:main:A:extra"]) {
    expect(openHref("x", value)).toBe("/m/x?view=plan");
  }
});
