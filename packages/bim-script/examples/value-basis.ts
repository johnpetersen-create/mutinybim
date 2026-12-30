// SPDX-License-Identifier: Apache-2.0
/**
 * Record where each value came from, and carry it into a result.
 *
 * A renovation: a wall's thickness was measured on site and its height scaled off an old section; the stair is a
 * placeholder until it is surveyed, though its width was measured at the opening. `building.setValueBasis` records
 * each one (a rung, a source, a confidence). `building.valueBasisResult` works a value out from model inputs and
 * returns it with their bases, the weakest rung and every placeholder it depends on. A result can feed another, so
 * the placeholder stair is still named two steps later. The result is the modelled width only: no code check.
 *
 * On Showcase it reads the wall and stair sheet G-112 lists. On a fresh model it draws its own and records them.
 * Run it: `npm run example -- value-basis` (or `--showcase`).
 */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "architecture.stair"] },
  parameters: {},
  notes: { publicNote: "Record where a wall's and a stair's values came from, and say what a result using them depends on." },
  run(ctx) {
    let wall = "w-l1-s-west";
    let stair = "stair-main";
    const fresh = !ctx.model.find(wall) || !ctx.model.find(stair);
    if (fresh) {
      const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const topLevel = ctx.model.levels()[1]?.id ?? building.level(ctx, { name: "Level 2", elevation: units.mm(3600) });
      wall = building.wall(ctx, { level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(6000), y: units.mm(0) }, thickness: units.mm(250), height: units.mm(3400) });
      stair = building.stair(ctx, { level, topLevel, form: "u_shape", width: units.mm(1100), risers: 22,
        from: { x: units.mm(500), y: units.mm(2000) }, to: { x: units.mm(3500), y: units.mm(2000) } });
    }
    // Record each basis once: a second run only reads.
    const recorded = (id: string, key?: string) => {
      if (fresh) return false;
      const el = ctx.model.get(id) as { readonly valueBasis?: Readonly<Record<string, unknown>>; readonly provenance?: { readonly basis?: unknown } };
      return key === undefined ? el.provenance?.basis !== undefined : el.valueBasis?.[key] !== undefined;
    };
    if (!recorded(wall, "thickness")) building.setValueBasis(ctx, { elementId: wall, key: "thickness", basis: { maturity: "measured", source: { kind: "survey", ref: "Site visit" }, confidence: "high" } });
    if (!recorded(wall, "height")) building.setValueBasis(ctx, { elementId: wall, key: "height", basis: { maturity: "rule_of_thumb", source: { kind: "old_drawings", ref: "Old section, scaled" }, confidence: "low" } });
    if (!recorded(stair)) building.setValueBasis(ctx, { elementId: stair, basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder until surveyed" } } });
    if (!recorded(stair, "widthMm")) building.setValueBasis(ctx, { elementId: stair, key: "widthMm", basis: { maturity: "measured", source: { kind: "survey", ref: "Opening measured" } } });

    const wallHeight = building.valueBasisResult(ctx, [{ elementId: wall, key: "height" }, { elementId: wall, key: "thickness" }],
      ([height, thickness]) => ({ heightMm: height, thicknessMm: thickness }));
    ctx.report("Wall", { value: wallHeight.value, weakest: wallHeight.weakestWords, summary: wallHeight.summary });
    const width = building.valueBasisResult(ctx, [{ elementId: stair, key: "widthMm" }], ([w]) => Number(w));
    // Uses the earlier results: the placeholder stair is named here too.
    const exit = building.valueBasisResult(ctx, [width, wallHeight], ([w]) => ({ modelledWidthMm: w }));
    ctx.report("Exit width (modelled only)", { value: exit.value, weakest: exit.weakestWords, placeholders: exit.placeholders.map((p) => p.elementId), summary: exit.summary });
    ctx.report("Inputs", exit.inputs.map((i) => ({ element: i.elementId, key: i.key ?? "(record)", basis: i.words, source: i.basis?.source?.ref ?? null, readFrom: i.from })));
    ctx.label("Record where a wall's and a stair's values came from");
  },
});
