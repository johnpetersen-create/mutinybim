/** @jest-environment node */
import { readOptionRecords } from "../src/blocks/option-text";

const read = (options: Record<string, unknown>) => readOptionRecords(options, "rows", "row_", 2);

it("reads complete records in order from either encoding and leaves field validation to the template", () => {
  const records = [{ id: "A" }, { id: "B" }];
  expect(read({ rows: JSON.stringify(records) })).toEqual({ records });
  expect(read({ row_2: '{"id":"B"}', row_1: '{"id":"A"}', title: "Sheet" })).toEqual({ records });
  expect(read({ rows: records })).toEqual({ records });
  expect(read({ row_2: records[1], row_1: records[0] })).toEqual({ records });
});

it("rejects missing rows, malformed objects, ambiguous data and either encoding above its limit", () => {
  expect(read({ row_2: "{}" })).toEqual({ refused: expect.stringContaining("Missing row_1") });
  expect(read({ row_1: "{bad" })).toEqual({ refused: expect.stringContaining("valid JSON object") });
  expect(read({ row_1: "null" })).toEqual({ refused: expect.stringContaining("valid JSON object") });
  expect(read({ rows: "{}", row_1: "{}" })).toEqual({ refused: expect.stringContaining("not both") });
  expect(read({ rows: "[{},{},{}]" })).toEqual({ refused: expect.stringContaining("at most 2") });
  expect(read({ row_1: "{}", row_2: "{}", row_3: "{}" })).toEqual({ refused: expect.stringContaining("at most 2") });
});
