/** @jest-environment node */
import { schedule } from "../src/kit-schedule";

it("rejects missing or non-string stage ids before packing a sheet block", () => {
  const sparse = new Array<string>(2);
  sparse[1] = "present";
  expect(() => schedule.stageBlock(sparse)).toThrow(/list of element ids/);
  expect(() => schedule.stageBlock(["present", 123 as never])).toThrow(/list of element ids/);
  expect(schedule.stageBlock(["present"]).template).toBeTruthy();
});
