/** @jest-environment node */
import { baseModelOf, branchModelId } from "../src/branches/types";

test("only recognized branches join their model family", () => {
  expect(baseModelOf(branchModelId("hall", "draft-1"))).toBe("hall");
  for (const id of ["hall", "hall2", "", "~draft", "hall~", "hall~bad~id", "hall~bad/id"]) {
    expect(baseModelOf(id)).toBe(id);
  }
});
