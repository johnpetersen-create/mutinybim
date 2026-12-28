// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { commandSchema, executeCommand, lengthText, type ModelState } from "@permitzip/bim-kernel";
import { roofEdgeTakeoff } from "@permitzip/bim-pack-architecture";
import { ROOF_OPENINGS, ROOF_OPENINGS_IDS } from "../src/seed/showcase-roof-openings";
import { createShowcaseDemoModel } from "../src/seed/showcase";

describe("Showcase A-1109 roof edges", () => {
  const model = createShowcaseDemoModel();

  it("measures the gable with the skylight taken out of its ridge, and prints it", () => {
    const [roof] = roofEdgeTakeoff(model.elements, [ROOF_OPENINGS_IDS.roof]).roofs;
    const ridge = roof?.edges.filter((e) => e.kind === "ridge") ?? [];
    expect(ridge).toHaveLength(1);
    // Corners are kept to the whole millimetre.
    expect(Math.abs((ridge[0]?.openingsMm ?? 0) - ROOF_OPENINGS.skylight.widthIn * 25.4)).toBeLessThanOrEqual(1);
    expect(Math.abs((roof?.totalsMm.eave ?? 0) - 80 * 304.8)).toBeLessThanOrEqual(2);
    expect(Math.abs((roof?.totalsMm.rake ?? 0) - 48 * 304.8 * Math.hypot(1, 1 / 3))).toBeLessThanOrEqual(2);
    expect(JSON.stringify(model.elements["note-a1109-roof-edges"])).toContain("RIDGE 35'-10\\\"");
  });

  it("keeps the setup note right after the model switches units, without rebuilding it", () => {
    const noteText = (m: ModelState) => JSON.stringify(m.elements["note-a1109-roof-edges"]);
    const [roof] = roofEdgeTakeoff(model.elements, [ROOF_OPENINGS_IDS.roof]).roofs;
    const ridge = roof!.totalsMm.ridge;
    const both = `${lengthText(ridge, "imperial")} / ${lengthText(ridge, "metric")}`.replace(/"/g, '\\"');
    expect(noteText(model)).toContain("IN BOTH UNITS");
    expect(noteText(model)).toContain(`RIDGE ${both}`);
    for (const [unitSystem, expected] of [["metric", "imperial"], ["imperial", "metric"]] as const) {
      const from = unitSystem === "metric" ? model : (() => {
        const r = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
        if (!r.ok) throw new Error(r.error.message);
        return r.model;
      })();
      const r = executeCommand(from, commandSchema.parse({ type: "set_model_unit_system", unitSystem, expected }));
      if (!r.ok) throw new Error(r.error.message);
      // Same element, same text: the snapshot names both units, so neither switch leaves a wrong length.
      expect(noteText(r.model)).toBe(noteText(model));
      expect(noteText(r.model)).toContain(lengthText(ridge, "metric"));
      expect(noteText(r.model)).toContain(lengthText(ridge, "imperial").replace(/"/g, '\\"'));
    }
  });
});
