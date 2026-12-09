/** @jest-environment node */
import { modelSetupOf } from "@permitzip/bim-kernel";
import { PACK_READ_POINT, contribute, definePack } from "@permitzip/bim-kernel/packs";
import { addOnPack } from "../../bim-script-runner/__tests__/fixtures/opt-in-showcase";
import { addOnPack as readOnly } from "../../bim-script-runner/__tests__/fixtures/opt-in-addon";
import { createShowcaseDemoModel } from "../src/seed";

it("pins each selected add-on and runs only its own optional Showcase read", () => {
  const other = definePack({ ...readOnly.manifest, id: "quiet", requires: [{ id: "optintest", range: "^0.1.0" }] }, []);
  const model = createShowcaseDemoModel("selected", { optIn: [other, addOnPack] });
  expect(modelSetupOf(model).pins).toEqual(expect.arrayContaining([{ id: "quiet", version: "0.1.0" }, { id: "optintest", version: "0.1.0" }]));
  expect(model.elements["optintest-sheet"]).toMatchObject({ kind: "sheet", number: "OPT-101" });
  const plain = createShowcaseDemoModel("selected");
  expect(modelSetupOf(plain).pins).toEqual([]);
  expect(plain.elements["optintest-sheet"]).toBeUndefined();
});

it.each([
  [{ refused: "Pick a level with a plan." }, /optintest.showcase_commands.*Pick a level with a plan/],
  [{ commands: "wrong" }, /optintest.showcase_commands.*commands.*array/i],
  [{ commands: [{ type: "unknown-step" }] }, /optintest.showcase_commands.*command 1/i],
])("reports a refused or malformed Showcase answer", (answer, words) => {
  const pack = definePack(readOnly.manifest, [contribute(PACK_READ_POINT, [{
    id: "optintest.showcase_commands", label: "Broken fixture", run: () => answer,
  }])]);
  expect(() => createShowcaseDemoModel("broken", { optIn: [pack] })).toThrow(words as RegExp);
});
