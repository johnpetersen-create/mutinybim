// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checkScriptOutput, defineScript, documents, kitDeclarations, runScript, sliceModel, units } from "../src";
import { typeCheck } from "./support/type-check";

it("accepts exactly one value per cell in the embedded editor", () => {
  const check = (cell: string) => typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/script.ts", `
    import { defineScript, documents, units } from "@permitzip/bim-script";
    export default defineScript({
      kind: "layout", reads: { levels: true }, parameters: {},
      run(ctx) {
        documents.profileView(ctx, {
          name: "Profile", horizontalScale: 100, verticalScale: 10,
          startStation: units.mm(0), endStation: units.mm(9000), minElevation: units.mm(-4000), maxElevation: units.mm(4000),
          bands: [{ label: "GROUND", values: [{ station: units.mm(0), ${cell} }] }],
        });
      },
    });
  `]]));
  expect(check("elevation: units.mm(-3048)")).toEqual([]);
  expect(check('text: "NO GROUND"')).toEqual([]);
  expect(check("")).not.toEqual([]);
  expect(check('text: "ambiguous", elevation: units.mm(0)')).not.toEqual([]);
});

it("keeps profile elevations numeric and gap labels literal through the script boundary", async () => {
  const model: ModelState = { modelId: "profile-band", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const features = Object.values(PROTOCOL_FEATURES);
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      documents.profileView(ctx, {
        name: "Grade", horizontalScale: 100, verticalScale: 10,
        startStation: units.mm(0), endStation: units.mm(9000), minElevation: units.mm(-4000), maxElevation: units.mm(4000),
        bands: [{ label: "GROUND", values: [{ station: units.mm(0), elevation: units.mm(-3048) }, { station: units.mm(5000), text: "NO GROUND" }] }],
      });
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:profile-band" });
  expect(result.kind).toBe("edits");
  if (result.kind !== "edits") return;
  expect(checkScriptOutput(model, result, { features, pictures: false }).ok).toBe(true);
  expect(result.batches.flatMap((b) => b.commands)).toMatchObject([{
    type: "create_view", props: { profile: { bands: [{ label: "GROUND", values: [
      { stationMm: 0, elevationMm: -3048 }, { stationMm: 5000, text: "NO GROUND" },
    ] }] } },
  }]);
});
