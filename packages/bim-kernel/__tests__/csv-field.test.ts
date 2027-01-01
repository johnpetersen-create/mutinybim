// SPDX-License-Identifier: Apache-2.0
import { csvField, csvRunsAsFormula } from "@permitzip/bim-kernel/csv-field";
import { csvField as scheduleField, parseScheduleCsv } from "../src/schedules/engine";

it("uses one writer for the standalone grid and the schedule engine", () => {
  expect(scheduleField).toBe(csvField);
  const cells = ["", "A,B", '3" trim', "East\rWing", "A\nB", "-12.50", "-1,000.50", "=1+1", "  +hint", "@mark"];
  const row = cells.map((cell) => csvField(cell)).join(",");
  expect(parseScheduleCsv(row)[0]?.fields).toEqual([...cells.slice(0, 7), "'=1+1", "'  +hint", "'@mark"]);
  expect(csvRunsAsFormula("-12.50")).toBe(false);
  expect(csvField("=label, v2", false)).toBe('"=label, v2"');
});
