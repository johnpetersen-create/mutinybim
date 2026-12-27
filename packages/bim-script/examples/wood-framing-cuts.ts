// SPDX-License-Identifier: Apache-2.0
/**
 * Pipes and ducts through wood framing, against the 2021 IRC's cutting,
 * boring and notching limits (structural.framingCuts).
 *
 * 1. The IRC Code of Record. A model with none gets a SAMPLE IRC 2021 record.
 * 2. A 2x6 bearing wall and a 2x10 floor on two walls.
 * 3. Four runs: a 1 in water pipe through the middle of the studs, a 4 in
 *    drain through them, a 2 in pipe through the middle of the joists, and an
 *    8 in duct across them.
 * 4. Read them back: each member cut, how much of its depth, the clause and
 *    what the trade or the engineer can do. Nothing is moved or cut.
 * 5. Move the 2 in pipe down to 1 in off the joists' bottom, and read again.
 *
 * Run it: `npm run example -- wood-framing-cuts`.
 */
import { building, defineScript, routes, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const [X0, Y0] = [1500, -420];
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "component", "part", "determination", "run_segment", "system"] },
  parameters: {},
  notes: { publicNote: "Frame a small wood wall and floor, run four pipes and ducts through them, and read what each cuts against IRC 2021 R602.6 and R502.8, on a SAMPLE code record." },
  run(ctx) {
    const isIrc = (d: unknown) => typeof d === "object" && d !== null && "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.irc";
    if (!ctx.model.ofKind("determination").some(isIrc)) {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-irc-sample", subject: { kind: "model" }, key: "code_of_record.structural.irc",
        title: "Structural Code of Record: IRC 2021 (SAMPLE)", value: "IRC 2021",
        inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "SAMPLE record for the framing cuts example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no IRC Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "low",
      });
    }
    const l1 = building.level(ctx, { name: "FC Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "FC Level 2", elevation: ft(9) });
    const wall = (y: number) => building.wall(ctx, { level: l1, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) });
    const [south, north] = [wall(0), wall(12)];
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] });
    structural.frameWall(ctx, { wall: south, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing" });
    structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [south, north] });

    const pipe = (name: string, size: number, y: number, up: number, kind: "domestic_cold_water" | "sanitary" = "domestic_cold_water") => {
      const height = inch(up);
      return routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(size), "copper"), system: { id: ctx.id(`system-${name}`), kind, name }, height, points: [{ ...at(2, y), height }, { ...at(9, y), height }] });
    };
    // Joists run from 98 to 107.25 in above Level 1; their middle is 102.625 in up.
    pipe("DCW-1", 1, 0, 40);
    pipe("SAN-1", 4, 0, 60, "sanitary");
    pipe("DCW-2", 2, 6, 102.625);
    routes.along(ctx, { level: l1, domain: "duct", size: routes.round(inch(8)), system: { id: ctx.id("system-SA-1"), kind: "supply_air", name: "SA-1" }, height: inch(102.625), points: [{ ...at(2, 4), height: inch(102.625) }, { ...at(9, 4), height: inch(102.625) }] });

    const inches = (m: { readonly value: number }) => `${(m.value / 0.0254).toFixed(2)} in`;
    const show = () => structural.framingCuts(ctx).map((g) => ({
      system: g.system, status: g.status, members: g.cuts.length,
      worst: g.cuts[0] ? `${g.cuts[0].role} ${g.cuts[0].size}: ${g.cuts[0].shape}, ${inches(g.cuts[0].cut)} of ${inches(g.cuts[0].depth)}. ${g.cuts[0].why} (IRC ${g.cuts[0].clause})` : "",
      shieldPlates: g.cuts.filter((c) => c.shieldPlate).length, options: g.options.map((o) => `${o.owner}: ${o.text}`),
    }));
    ctx.report("4. What each run cuts", show());
    pipe("DCW-3", 2, 8, 100.2);
    ctx.report("5. A 2 in pipe 1 in off the joists' bottom", show().filter((g) => g.system.includes("DCW-3")));
    ctx.label("Runs through wood framing against IRC 2021 R602.6 and R502.8. SAMPLE layout, not for construction.");
  },
});
