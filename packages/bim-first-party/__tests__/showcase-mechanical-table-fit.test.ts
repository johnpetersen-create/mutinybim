/** @jest-environment node */
import { buildSheetSceneFor } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed";

describe("Showcase mechanical schedules fit on the printed sheets", () => {
  const showcase = createShowcaseDemoModel("showcase-mechanical-table-fit");

  for (const units of ["imperial", "metric"] as const) {
    const model = showcaseInUnits(showcase, units);

    it(`M-301 keeps the full loads summary above the coil schedule and both clear of ventilation in ${units}`, () => {
      // Use the expanded tables on the PDF scene, including wrapped rows and footnotes.
      const scene = buildSheetSceneFor(model, "sheet-m301", { projectName: "Showcase" });
      if (units === "metric") {
        const printed = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []).join(" ");
        for (const symbol of ["(kW)", "(m²)", "(L/s)", "(g/kg)", "(kJ/kg)"]) expect(printed).toContain(symbol);
        expect(printed).not.toMatch(/\((?:KW|M²|L\/S|G\/KG|KJ\/KG)\)/);
      }
      const loads = scene.itemBounds?.["blk-m301-loads"];
      const coil = scene.itemBounds?.["blk-m301-psych"];
      const vent = scene.itemBounds?.["blk-m301-vent"];
      if (!loads || !coil || !vent) throw new Error("Missing M-301 schedule bounds");
      expect(loads.y + loads.h).toBeLessThan(coil.y);
      expect(loads.x + loads.w).toBeLessThan(vent.x);
      expect(coil.x + coil.w).toBeLessThan(vent.x);
      expect(Math.max(coil.y + coil.h, vent.y + vent.h)).toBeLessThan(scene.paper.y);
    });

    it(`M-303 keeps the envelope schedule above the load assumptions in ${units}`, () => {
      const scene = buildSheetSceneFor(model, "sheet-m303", { projectName: "Showcase" });
      const envelope = scene.itemBounds?.["blk-m303-envelope"];
      const assumptions = scene.itemBounds?.["blk-m303-assumptions"];
      if (!envelope || !assumptions) throw new Error("Missing M-303 schedule bounds");
      expect(envelope.y + envelope.h).toBeLessThan(assumptions.y);
      expect(assumptions.y + assumptions.h).toBeLessThan(scene.paper.y);
    });
  }
});
