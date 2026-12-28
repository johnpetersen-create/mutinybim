/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { hasToken } from "../src/library";

describe("finding a model in a workbook's words", () => {
  it("finds a model that stands on its own, in any case", () => {
    expect(hasToken("LCN 4041 surface closer", "4041")).toBe(true);
    expect(hasToken("lcn 4041lp", "4041LP")).toBe(true);
    expect(hasToken("4041", "4041")).toBe(true);
  });

  it("does not find a model inside a longer one", () => {
    expect(hasToken("LCN 14041", "4041")).toBe(false);
    expect(hasToken("LCN 4041LP", "4041")).toBe(false);
  });

  it("finds a model after a letter whose capital is longer", () => {
    // Text pasted from a PDF often joins "fi" into one character. Its capital is two, so every later position moves.
    expect(hasToken("ﬁre-rated 4041 closer", "4041")).toBe(true);
    expect(hasToken("Schließer 4041", "4041")).toBe(true);
    expect(hasToken("ﬁre-rated 14041 closer", "4041")).toBe(false);
    expect(hasToken("ﬁ4041", "4041")).toBe(false);
    // The same letter right after the model still makes it part of a longer word.
    expect(hasToken("4041ß", "4041")).toBe(false);
  });

  it("finds nothing for an empty model, and stops looking", () => {
    expect(hasToken("LCN 4041", "")).toBe(false);
  });
});
