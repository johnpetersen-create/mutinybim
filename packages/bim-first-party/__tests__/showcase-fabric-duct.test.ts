// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * M-406: the fabric duct's airflow is on its duct run, the static pressure it
 * needs is in the fan's external static pressure, and its schedule
 * prints the calculation's own numbers.
 */
import { drawingCaps, buildSheetSceneFor, scheduleV2Paper, sceneToSvg, sheetProof, type RunSegment } from "@permitzip/bim-kernel";
import { systemPressure } from "@permitzip/bim-pack-mechanical";
import { createShowcaseDemoModel } from "../src/seed";
import { FABRIC_DUCT_CFM, FABRIC_DUCT_NOTE, FABRIC_DUCT_PART, FABRIC_DUCT_SCHEDULE_VIEW, FABRIC_DUCT_SHEET, FABRIC_DUCT_SYSTEM, fabricDuctResult } from "../src/seed/showcase-fabric-duct";

describe("Showcase M-406 fabric duct", () => {
  const model = createShowcaseDemoModel("showcase-fabric-duct");
  const result = fabricDuctResult(model);

  it("carries the outlets' total up the duct run", () => {
    const sum = result.rows.flatMap((r) => r.outlets).reduce((n, o) => n + o.cfm, 0);
    expect(sum).toBeCloseTo(FABRIC_DUCT_CFM, 0);
    const flows = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.systemId === FABRIC_DUCT_SYSTEM).map((s) => s.flow);
    expect(flows.length).toBeGreaterThan(0);
    expect(flows).toEqual(flows.map(() => FABRIC_DUCT_CFM));
  });

  it("counts what it needs in the fan's external static pressure", () => {
    const report = systemPressure(model, FABRIC_DUCT_SYSTEM);
    expect(report?.partsWithoutDrop).toEqual([]);
    expect((report?.elements[FABRIC_DUCT_PART]?.lossPa ?? 0) / 249.0889).toBeCloseTo(result.inletStaticInWc, 3);
    expect(report?.requiredEspInWc ?? 0).toBeGreaterThan(result.inletStaticInWc);
  });

  it("lists it on its schedule with its assumed coefficients", () => {
    const view = model.elements[FABRIC_DUCT_SCHEDULE_VIEW];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("no M-406 schedule");
    const text = JSON.stringify(scheduleV2Paper(model, view.props.scheduleV2));
    for (const words of ["FD-1", "1,600", "40 x 2 in. orifices at 4, 6 and 8 o'clock", `${result.assumed.length} assumed, not confirmed`]) expect(text).toContain(words);
  });

  it("draws the sheet clear of overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, FABRIC_DUCT_SHEET, { projectName: "Showcase" }));
    for (const words of ["FABRIC DUCT SCHEDULE", `${result.inletStaticInWc.toFixed(2)} in. w.c.`, "FD-1", "SF-6"]) expect(svg).toContain(drawingCaps(words));
    expect(sheetProof(model, FABRIC_DUCT_SHEET, { projectName: "Showcase" }).counts.viewport_overhang).toBe(0);
  });

  it("shows results only through the plan, the live schedule and the note, never as drafted lines", () => {
    const owned = Object.values(model.elements).filter((e) => "ownerId" in e && e.ownerId === FABRIC_DUCT_SHEET);
    expect(owned.map((e) => e.id)).toEqual([FABRIC_DUCT_NOTE]);
  });

  it("keeps the demo out of both building schematics", () => {
    for (const id of ["view-diag-air", "view-diag-hvac-system"]) {
      const view = model.elements[id];
      expect(view?.kind === "view" && view.props?.diagram?.hints?.hidden).toContain(FABRIC_DUCT_SYSTEM);
    }
  });
});
