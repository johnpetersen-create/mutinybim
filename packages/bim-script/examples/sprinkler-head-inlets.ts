// SPDX-License-Identifier: Apache-2.0
/**
 * Joins a wet branch to generic sprinkler heads. A pendent hangs below its
 * pipe, an upright stands on it and a sidewall's pipe comes from behind it.
 * The fourth head is an older type with no port: it gets its inlet where it
 * stands, then its branch. Generic shapes, with no rating, spacing or listing.
 */
import { building, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const { ft, in: inch, mm } = units;
const at = (x: number, y: number) => ({ x: mm(330_000 + x * 304.8), y: mm(262_000 + y * 304.8) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Joins generic sprinkler heads to a wet main at their inlets, including one older head that had none." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wet = { system: { id: "ex-heads-wet", kind: "fire_protection_wet", name: "Wet sample heads" }, domain: "pipe", level, height: ft(10) } as const;
    const main = routes.along(ctx, { ...wet, id: "ex-heads-main", size: routes.pipe(inch(2), "black_steel"), points: [at(0, 0), at(24, 0)] }).segment(1);

    const heads = [
      { mark: "SP-1", type: "builtin:fp-sprinkler-pendent@1", height: ft(9), x: 4 },
      { mark: "SP-2", type: "builtin:fp-sprinkler-upright@1", height: ft(11), x: 10 },
      { mark: "SP-3", type: "builtin:fp-sprinkler-sidewall@1", height: ft(10), x: 16 },
    ];
    // An older head, drawn before the library had one: a body and no port.
    const old = parts.part("Older sprinkler head", { category: "pipe_accessory", type: "Pendent, no port" });
    old.cylinder({ diameter: inch(1.1), height: mm(56) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "ex.older-head", definition: old.build() }] });
    heads.push({ mark: "SP-4", type: "ex.older-head", height: ft(9), x: 22 });

    const placed = heads.map((h) => ({ ...h, id: equipment.place(ctx, { level, type: h.type, mark: h.mark, at: at(h.x, 5), height: h.height, discipline: "fire_protection" }).id }));
    // Its pipe reaches the top of its body, 56 mm above its origin.
    parts.addFpInlet(ctx, "SP-4", { kind: "sprinkler", at: [mm(0), mm(0), mm(56)], facing: "top", size: inch(0.5) });
    for (const h of placed) {
      routes.branch(ctx, { ...wet, id: `ex-heads-${h.mark}`, size: routes.pipe(inch(1), "black_steel"), trunk: main, points: h.mark === "SP-3" ? [at(h.x, 0)] : [at(h.x, 0), at(h.x, 5)], to: routes.atConnector(h.id, "inlet") });
    }
    ctx.report("Heads joined to the wet main", placed.map((h) => h.mark));
  },
});
