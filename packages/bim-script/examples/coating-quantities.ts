// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- coating-quantities
 * Coverage, waste and container size below are example inputs. Take the real ones from the product's data sheet.
 * Give measured net areas, before waste: this adds the waste, so an area that already has it would count it twice.
 */
import { cost, defineScript, units } from "@permitzip/bim-script";

const m2 = (value: number) => units.of("area", value, "m2");
const litres = (value: number) => units.of("volume", value, "L");
const percent = (value: number) => units.of("ratio", value, "%");

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const quantities = cost.coatingQuantities([
      {
        product: "Wall paint, eggshell",
        areas: [{ label: "101", area: m2(62) }, { label: "102", area: m2(38) }],
        coats: 2,
        coverage: { area: m2(10), volume: litres(1) },
        waste: percent(10),
        containerVolume: litres(5),
      },
      {
        // US units: one coat, 350 sq ft a gallon, and no container size, so none are counted.
        product: "Primer",
        areas: [{ label: "102", area: units.of("area", 409, "ft2") }],
        coats: 1,
        coverage: { area: units.of("area", 350, "ft2"), volume: units.of("volume", 1, "gal") },
        waste: percent(5),
      },
    ]);
    for (const q of quantities) {
      const unit = q.input.product === "Primer" ? "gal" : "L";
      const volume = (m: typeof q.requiredVolume) => Number(units.in_(m, unit).toFixed(3));
      ctx.report(`${q.input.product}, ${unit}`, {
        applied: volume(q.appliedVolume), waste: volume(q.wasteVolume), required: volume(q.requiredVolume),
        byArea: q.areas.map((a) => ({ where: a.label, required: volume(a.requiredVolume) })),
        ...(q.containers ? { containers: q.containers.count, purchase: volume(q.containers.purchaseVolume), leftover: volume(q.containers.leftoverVolume) } : {}),
      });
    }
  },
});
