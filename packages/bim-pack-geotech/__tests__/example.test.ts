/** @jest-environment node */
import { runGradeChange } from "../examples/grade-change";

it("raises grade a metre: 3 m of cover becomes 4 m and the contact stays at 97 m", () => {
  const { before, after } = runGradeChange();
  expect(before.readout.contacts).toMatchObject([{ elevationMm: 97_000, coverMm: 3000 }]);
  expect(after.readout.contacts).toMatchObject([{ elevationMm: 97_000, coverMm: 4000 }]);
  expect(before.svg).toContain("COVER 3.00 m");
  expect(after.svg).toContain("COVER 4.00 m");
});
