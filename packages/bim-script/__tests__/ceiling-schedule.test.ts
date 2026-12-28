/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { CEILINGS_FEATURE, DEFAULT_SETTINGS, asRevision } from "@permitzip/bim-kernel";
import { building, defineScript, documents, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const rect = (x: number, y: number, w: number, h: number) => [at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)];

it.each(["metric", "imperial"] as const)("schedules a ceiling's net plan area and stated height in a %s model", async unitSystem => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.label("Ceiling schedule");
      const level = building.level(ctx, { name: "Upper", elevation: mm(5200) });
      const flat = building.ceiling(ctx, { level, outline: rect(0, 0, 4000, 2500), height: mm(2900) });
      const sloped = building.ceiling(ctx, {
        level, form: "sloped", outline: rect(5000, 0, 4000, 3000), holes: [rect(5700, 400, 1000, 2000)],
        reference: at(7000, 1500), height: mm(3400), slope: { directionDeg: 0, pitch: 0.75 },
      });
      const schedule = documents.schedule(ctx, {
        name: "Ceilings", classes: ["arch.ceiling"], columns: ["mark", "area", "height", "qto.area", "qto.area_surface"], itemize: true,
      });
      const rows = documents.scheduleRows(ctx, schedule).rows;
      // 12 m² minus a 2 m² opening. At 3:4 pitch the actual surface is 25% larger.
      const slopeRow = rows.find(row => row.element === sloped);
      expect(slopeRow?.cells).toMatchObject({ area: 10, height: 3.4, qto_area: 10, qto_area_surface: 12.5 });
      expect(slopeRow?.display.area).toBe(slopeRow?.display.qto_area);
      const shown = documents.scheduleRows(ctx, schedule, { units: "display" }).rows.find(row => row.element === sloped);
      expect(shown?.cells.height).toBeCloseTo(units.in_(mm(3400), unitSystem === "metric" ? "mm" : "ft"), 8);
      expect(slopeRow?.display.height).toMatch(unitSystem === "metric" ? /^3\s400 mm$/ : /11'/);
      expect(rows.find(row => row.element === flat)?.cells).toMatchObject({ area: 10, height: 2.9, qto_area_surface: 10 });
      const fields = documents.scheduleFields(ctx, "arch.ceiling")[0]?.fields;
      expect(fields?.find(f => f.path === "area")).toMatchObject({ kind: "area", unit: "m2" });
      expect(fields?.find(f => f.path === "height")).toMatchObject({ kind: "length", unit: "mm" });

      ctx.edit({ type: "edit_ceiling", ceilingId: sloped, heightMm: 3600, holes: null });
      const edited = documents.scheduleRows(ctx, schedule).rows.find(row => row.element === sloped);
      expect(edited?.cells).toMatchObject({ area: 12, height: 3.6, qto_area_surface: 15 });
    },
  });
  const model = { modelId: "ceiling-fields", revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem } };
  await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [CEILINGS_FEATURE]), values: {}, scriptHash: "ceiling-fields" });
});
