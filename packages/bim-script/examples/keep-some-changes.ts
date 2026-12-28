/** Keep some of a proposal's changes: a door can't be kept without its new partition; three independent changes can. */
import { checks, defineScript } from "@permitzip/bim-script";

const FT = 304.8;
const IN = 25.4;
const at = (x: number, y: number) => ({ x: Math.round(x), y: Math.round(y) });

// The Showcase review queue's "Studio phone room and glazing pass" (sheet G-731), staged here in memory.
const PROPOSAL = [
  {
    type: "create_element", elementId: "w-phone-room", levelId: "L1", kind: "wall", typeId: "type-wall-interior",
    placement: { kind: "line", start: at(40 * FT, 20.5 * FT), end: at(47 * FT, 20.5 * FT) },
    size: { thicknessMm: Math.round(5 * IN), heightMm: Math.round(12 * FT) },
  },
  {
    type: "add_architecture", levelId: "L1", walls: [], rooms: [], casework: [],
    openings: [{ openingId: "d-phone-room", wallId: "w-phone-room", kind: "door", offsetMm: Math.round(3.5 * FT), widthMm: Math.round(3 * FT), heightMm: Math.round(7 * FT), mark: "D108" }],
  },
  { type: "set_element_values", elementIds: ["d-104"], values: { "architecture.door_operation": "SINGLE_SWING_LEFT" } },
  { type: "set_element_values", elementIds: ["win-101"], values: { "architecture.shgc": 0.28 } },
  { type: "set_element_values", elementIds: ["win-102"], values: { "architecture.shgc": 0.28 } },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  run(ctx) {
    // The reviewer keeps the door but drops its partition: refused, naming what the door needs.
    const doorAlone = checks.partialApplyPlan(ctx, { commands: PROPOSAL, keep: ["d-phone-room", "d-104"] });
    ctx.report("Changes", doorAlone.changes.map((c) => `${c.status} ${c.kind} ${c.label}`));
    ctx.report("Door without its partition", { ok: doorAlone.ok, missing: doorAlone.missingDependencies, problem: doorAlone.problem });

    // Drop both, keep the three independent changes: they pass the model checks on their own.
    const independent = checks.partialApplyPlan(ctx, { commands: PROPOSAL, keep: ["d-104", "win-101", "win-102"] });
    ctx.report("Three independent changes", { ok: independent.ok, kept: `${independent.kept.length} of ${independent.changes.length}`, dropped: independent.dropped, writes: independent.writes });

    // Keeping every change is the same as applying the whole proposal.
    const all = checks.partialApplyPlan(ctx, { commands: PROPOSAL, keep: doorAlone.changes.map((c) => c.id) });
    ctx.report("Everything kept", { ok: all.ok, same: all.same });
  },
});
