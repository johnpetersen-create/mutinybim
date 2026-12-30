/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

beforeAll(() => installFirstPartyAddOns());

it("leaves the target untouched for ambiguous numbers and renders the requested sheet ID", async () => {
  const model = withUpgradePolicy(() => true, () => {
    const b = new Building();
    for (const color of ["Blue", "Red"]) {
      b.ok({ type: "create_sheet", sheetId: color + "-sheet", number: "X1", name: color + " plan", numberingScope: color });
    }
    b.ok({ type: "create_sheet", sheetId: "RED-sheet", number: "X2", name: "Alternate plan", numberingScope: "Blue" });
    b.ok({ type: "create_sheet", sheetId: "number-shadow", number: "BLUE-SHEET", name: "Shadow plan", numberingScope: "Red" });
    return new TextEncoder().encode(modelFileText(b.head));
  });
  const errors: string[] = [];
  let target = "original";
  const render = (ref: string) => runMutiny(["render", "sheet", ref, "--model", "sample.json", "--out", "plan.svg"], {
    repoRoot: path.resolve(__dirname, "../../.."),
    readFile: async () => model,
    readFileIfExists: async name => name.endsWith("sample.json") ? model : null,
    writeFile: async (_name, bytes) => { target = new TextDecoder().decode(bytes); },
    stdout: () => undefined,
    stderr: line => errors.push(line),
  });
  expect(await render("x1")).toBe(1);
  expect(errors.join("\n")).toMatch(/ambiguous.*sheet ID.*Blue-sheet.*Red-sheet/);
  expect(await render("red-sheet")).toBe(1);
  expect(errors.at(-1)).toMatch(/ambiguous.*RED-sheet.*Red-sheet/);
  expect(await render("blue-sheet")).toBe(1);
  expect(errors.at(-1)).toMatch(/ambiguous.*Blue-sheet.*number-shadow/);
  expect(target).toBe("original");
  expect(await render("Red-sheet")).toBe(0);
  expect(target).toMatch(/red plan/i);
  expect(target).not.toMatch(/blue plan/i);
  expect(await render("NUMBER-SHADOW")).toBe(0);
  expect(target).toMatch(/shadow plan/i);
});
