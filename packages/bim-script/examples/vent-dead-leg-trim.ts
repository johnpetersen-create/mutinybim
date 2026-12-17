// SPDX-License-Identifier: Apache-2.0
/**
 * Trim a capped dead leg below a vent's header tee, and raise the vent
 * through the roof, along the riser's own axis.
 *
 * A 3 in. PVC vent-through-roof (VTR) riser has a header tee partway up it.
 * Below the tee the riser runs on as a capped dead leg with no drain stack
 * beneath it. A vent has to drain back by gravity (IPC 905.2), so the leg
 * comes out: `routes.trimExtend` with `mode: "axis"` and `toFitting` trims
 * the riser back to the tee, removes the leg's cap, and turns the tee into
 * the elbow the header and the riser now need, in one undo step. Then the
 * same call with `toHeight` extends the top so the terminal stands 12 in.
 * above the roof.
 *
 * When no elbow fits (a smaller header, say), the tee stays and the riser
 * is capped just below it; `closeWith: "cap"` asks for that outright and
 * `closeWith: "elbow"` refuses with the reason instead.
 *
 * The script draws its own synthetic riser first (outside the building in
 * the Showcase demo), so it runs on any model. To trim a riser already in
 * your model, keep only the `routes.trimExtend` calls and give `primaryId`
 * the riser piece's id and `toFitting` the tee's.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- vent-dead-leg-trim`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {
    terminal: { type: "quantity", kind: "length", unit: "ft", label: "VTR terminal height above the demo base (12 in. over a 16 ft reference roof)", default: units.ft(17) },
  },
  run(ctx, v) {
    // Use the highest datum as the base of this standalone exercise. An
    // intervening floor would split the run above or below the header tee.
    const highest = ctx.model.levels().at(-1);
    const level = highest?.id ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    // Outside the building in the Showcase demo, on its own synthetic system.
    const at = (x: number, y: number) => ({ x: units.mm(240000 + x * 304.8), y: units.mm(200000 + y * 304.8) });
    const vent = { id: ctx.id("vtr-vent"), kind: "vent" as const, name: "VTR dead leg exercise" };
    const base = { level, domain: "pipe" as const, system: vent, size: routes.pipe(units.in(3), "pvc") };

    // The riser as found: from 16 ft down to a capped foot at 6 ft, with the header tee at 10 ft.
    const riser = routes.along(ctx, { ...base, id: "demo-vtr-riser", height: units.ft(16), points: [{ ...at(0, 0), height: units.ft(16) }, { ...at(0, 0), height: units.ft(6) }], capEnd: true });
    routes.branch(ctx, { ...base, id: "demo-vtr-header", trunk: riser.segment(1), height: units.ft(10), points: [at(0, 0), at(12, 0)] });
    const piece = riser.segment(1);
    const tee = (Reflect.get(ctx.model.get(piece), "branches") as readonly string[])[0];
    if (!tee) throw new Error("The header tee is missing.");

    // Trim the dead leg back to the tee: the leg and its cap go, the tee becomes an elbow.
    routes.trimExtend(ctx, { mode: "axis", primaryId: piece, toFitting: tee, id: "demo-vtr-trim" });
    // Raise the terminal to 12 in. above the 16 ft reference roof (the top is the riser's open end).
    routes.trimExtend(ctx, { mode: "axis", primaryId: piece, end: "top", toHeight: v.terminal, id: "demo-vtr-raise" });

    ctx.note({ publicNote: "Trim a capped vent dead leg back to its header tee and raise the VTR above the roof." });
    ctx.label("Trim the VTR's dead leg back to its header tee (now an elbow) and raise the terminal 12 in. above the roof");
  },
});
