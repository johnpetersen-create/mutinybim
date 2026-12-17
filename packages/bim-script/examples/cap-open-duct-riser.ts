// SPDX-License-Identifier: Apache-2.0
/**
 * Cap a duct riser's open end in place, and cap a dead leg at its tap's
 * end clearance (#1345).
 *
 * Three 8"x8" outside air risers each feed a side branch through a straight
 * 8"x3" tap 3 ft up. Each riser's foot was left open below the tap when its
 * branches were rerouted, so `checks.openEnds` lists it.
 *
 * - Riser A: `routes.capEnd` caps the open foot where it is. Nothing moves:
 *   the riser keeps its length and its tap. The system's cap fitting
 *   (duct.cap.flat) closes the end.
 * - Riser B: `routes.trimExtend` with `mode: "axis"`, `toFitting` (the tap)
 *   and `closeWith: "cap"` shortens the dead leg as far as the tap allows.
 *   That is the tap's end clearance (Model settings › tap end clearance,
 *   0'-11 13/16" by default) or just past the tap's body, whichever is
 *   further. The cap goes there.
 * - Riser C: `routes.trimExtend` with `toHeight` and `cap: true` shortens the
 *   leg to a height you choose and caps it in the same step. A height inside
 *   the tap's clearance is refused, and the refusal says how far to stop.
 *
 * After the edits `checks.openEnds` lists none of the three feet. Each edit
 * is one undo step.
 *
 * The script draws its own synthetic risers first, outside the building in
 * the Showcase demo, so it runs on any model. To cap a riser already in
 * your model, keep only the `routes.capEnd` / `routes.trimExtend` calls. Give
 * them the riser piece's id, and the tap's id for `toFitting`.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- cap-open-duct-riser`.
 */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {
    footC: { type: "quantity", kind: "length", unit: "ft", label: "Riser C: height to trim its foot to (at least 0'-11 13/16\" below the 3 ft tap)", default: ft(2) },
  },
  run(ctx, v) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // Outside the building in the Showcase demo, on its own synthetic system.
    const at = (x: number, y: number) => ({ x: units.mm(400000 + x * 304.8), y: units.mm(250000 + y * 304.8) });
    const oa = { id: ctx.id("oa-riser-demo"), kind: "outside_air" as const, name: "Outside air (riser cap demo)" };
    const base = { level, domain: "duct" as const, system: oa };

    /** An 8"x8" riser drawn top-down from 11 ft to an open foot at 1 ft, with an 8"x3" tap 3 ft up feeding a branch east. */
    const riser = (name: string, x: number) => {
      const r = routes.along(ctx, { ...base, id: `demo-oa-${name}`, size: routes.rect(inch(8), inch(8)), height: ft(11), points: [{ ...at(x, 0), height: ft(11) }, { ...at(x, 0), height: ft(1) }] });
      routes.branch(ctx, { ...base, id: `demo-oa-${name}-tap`, trunk: r.segment(1), size: routes.rect(inch(8), inch(3)), height: ft(3), points: [at(x, 0), at(x + 6, 0)], capEnd: true });
      const piece = r.segment(1);
      const tap = (Reflect.get(ctx.model.get(piece), "branches") as readonly string[])[0];
      if (!tap) throw new Error(`Riser ${name} has no tap.`);
      return { piece, tap };
    };
    const a = riser("a", 0);
    const b = riser("b", 10);
    const c = riser("c", 20);
    const pieces = [a.piece, b.piece, c.piece];
    const openFeet = () => checks.openEnds(ctx, { ids: pieces }).runEnds.filter((e) => Reflect.get(ctx.model.get(e.elementId), "kind") === "run_segment" && footPort(e.elementId) === e.port).length;
    const footPort = (id: string) => {
      const seg = ctx.model.get(id) as unknown as { start: { z: number }; end: { z: number } };
      return seg.start.z < seg.end.z ? "start" : "end";
    };
    const before = openFeet();

    // A: cap the open foot where it is.
    routes.capEnd(ctx, { at: routes.atRunEnd(a.piece, "bottom"), id: "demo-oa-a-cap" });
    // B: trim the dead leg back to the tap's end clearance and cap it there.
    routes.trimExtend(ctx, { mode: "axis", primaryId: b.piece, end: "bottom", toFitting: b.tap, closeWith: "cap", id: "demo-oa-b-trim" });
    // C: trim the dead leg to a chosen height and cap it in the same step.
    routes.trimExtend(ctx, { mode: "axis", primaryId: c.piece, end: "bottom", toHeight: v.footC, cap: true, id: "demo-oa-c-trim" });

    const after = openFeet();
    const footOf = (piece: string) => Math.round((Reflect.get(ctx.model.get(piece), footPort(piece)) as { z: number }).z);
    ctx.report("capped", { openFeetBefore: before, openFeetAfter: after, footMm: { a: footOf(a.piece), b: footOf(b.piece), c: footOf(c.piece) } });
    ctx.note({ publicNote: "Cap three open duct riser feet: one in place, one at its tap's end clearance, one at a chosen height." });
    ctx.label(`Capped ${before - after} open riser feet: A in place, B at its tap's end clearance, C at the height given`);
  },
});
