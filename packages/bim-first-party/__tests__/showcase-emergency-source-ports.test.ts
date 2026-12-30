// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { EMERGENCY_SOURCE_PORTS as E162 } from "../src/seed/showcase-emergency-source-ports";

it("E-162 joins the generator, the transfer switch and the transformer", () => {
  const model = createShowcaseDemoModel();
  const joined = (id: string) => { const part = model.elements[id]; return part?.kind === "part" ? Object.keys(part.links ?? {}).sort() : null; };
  expect([joined(E162.gen), joined(E162.ats), joined(E162.xfmr)]).toEqual([["output"], ["emergency", "load"], ["primary"]]);
  const svg = sceneToSvg(buildSheetSceneFor(model, E162.sheetId, { projectName: "Showcase" }));
  if (process.env.WRITE_SHEET) require("node:fs").writeFileSync(process.env.WRITE_SHEET, svg);
  expect(svg).toMatch(/Joined/i);
  for (const units of ["imperial", "metric"] as const) expect(sheetProof(showcaseInUnits(model, units), E162.sheetId).findings.filter((f) => f.kind !== "unit_leak" || f.source !== "nominal")).toEqual([]);
});

it("E-162 keeps the sample equipment and its conduits out of the campus quantities", () => {
  const model = createShowcaseDemoModel();
  for (const id of [E162.gen, E162.ats, E162.xfmr, "e162-gen-ats-s1", "e162-ats-xfmr-s1"]) {
    expect(model.elements[id]).toMatchObject({ groupId: E162.groupId });
  }
  for (const viewId of ["view-sched-campus-takeoff", "view-quantity-handoff"]) {
    const view = model.elements[viewId];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`Missing schedule ${viewId}`);
    const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId, revision: model.revision }).rows();
    const ids = (rows.rowElementIds ?? rows.elementIds).flat();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => id.startsWith("e162-"))).toEqual([]);
  }
});
