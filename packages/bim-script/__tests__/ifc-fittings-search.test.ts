/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { landImport } from "@permitzip/bim-kernel";
import { disc, duct } from "../../bim-ifc/__tests__/fitting-kinds-fixtures";
import { hostModel } from "../../bim-ifc/__tests__/i9-fixtures";
import { join, plan, start } from "../../bim-ifc/__tests__/revit-mep-fixtures";
import { defineScript, ifc, runScript, searchReference, sliceModel } from "../src";

beforeAll(() => installFirstPartyAddOns());

it.each(["G-937", "duct branches"])("finds the imported fitting example for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("ifc-fittings");
});

it("distinguishes reading an IFC end cap from adding one", () => {
  expect(searchReference("end cap", 3).map((hit) => hit.name)).toContain("routes.capEnd");
  expect(searchReference("IFC end cap", 3).map((hit) => hit.name)).toContain("ifc.fittings");
});

it.each([true, false])("requires fitting access and returns a detached cap position (access %s)", async (granted) => {
  const file = start();
  const trunk = duct(file, "Supply", [0, 0, 3000], [900, 0, 3000], 100);
  const cap = disc(file, "Cap", 900, 925, 100);
  join(file, trunk.ports[1]!, cap.ports[0]!);
  // An unrelated level keeps this a partial slice even after the run pulls in its neighbours.
  const host = hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 4000 }]);
  const { model, dropped } = landImport(host, plan(file).records);
  expect(dropped).toEqual([]);
  const run = Object.values(model.elements).find((e) => e.kind === "run_segment");
  if (!run) throw new Error("Expected the duct to land");
  let checked = false;
  const script = defineScript({
    kind: "layout",
    reads: { kinds: granted ? ["run_segment", "run_fitting"] : ["run_segment"] },
    parameters: {},
    run(ctx) {
      const read = () => ifc.fittings(ctx, run.id).fittings;
      if (granted) {
        const fittings = read();
        expect(fittings).toHaveLength(1);
        expect(fittings[0]).toMatchObject({ fittingType: "cap", on: "end", at: { x: 925 } });
        Object.assign(fittings[0]!.at, { x: 100 });
        expect(read()[0]?.at.x).toBe(925);
      } else {
        expect(read).toThrow(/include "run_fitting"/);
      }
      ctx.report("Checked duct", run.id);
      checked = true;
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:ifc-cap" });
  expect(checked).toBe(true);
  expect(run.end.x).toBe(900);
});
