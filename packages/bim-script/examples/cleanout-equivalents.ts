// SPDX-License-Identifier: Apache-2.0
// Cleanouts where the code asks for them, and none where a fixture trap already gives the way in
// (VPC/IPC 2021 708; #1301-#1306).
//
// A water closet drains to the sewer manhole on a 4 in. PVC building drain that turns three times. A hand
// sink and a floor drain join it, and each of their drains turns 90°. `plumbing.proposeCleanouts` proposes
// exactly what the `cleanout-required-missing` check flags, from the same rule:
//
//  - the closet's integral trap and the hand sink's removable 1-1/2 in. P-trap are cleanout equivalents
//    (708.1.6). This example confirms access to each first turn. The 40 ft grouping starts there. The P-trap serves up
//    to one size larger (708.1.5 Exception 1). No cleanout goes there.
//  - the floor drain's trap is concealed, so the turn in its drain needs a cleanout (708.1.4).
//  - the building drain/sewer junction needs one too, and the closet doesn't count there (708.1.3).
//
// Each cleanout goes in line, in PVC to match the drain. It carries the 18 in. clearance in front of its
// plug (708.1.10), which the clash check keeps clear. The base of a stack (IPC 2015 708.3.4) or a drain's
// upper end (UPC 707.4) is proposed only when `plumbing.getCodeRules(ctx).cleanouts` asks for it, which
// follows the project's `codeBasis`.
//
// Run with `bim_run_script` or `npm run example -- cleanout-equivalents`.
import { building, checks, defineScript, equipment, plumbing, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  // The proposer and the check read the drains, the fixtures, their types and the project's plumbing settings (its code rules).
  reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting", "mep_system", "service_catalog"] },
  parameters: { apply: { type: "boolean", label: "Put the proposed cleanouts in", default: true } },
  run(ctx, { apply }) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // Well clear of the Showcase building, on its own system.
    const X = 230000;
    const Y = 230000;
    const at = (xFt: number, yFt: number) => ({ x: units.mm(X + Math.round(units.in_(ft(xFt), "mm"))), y: units.mm(Y + Math.round(units.in_(ft(yFt), "mm"))) });
    const sanitary = { id: ctx.id("cleanout-equivalents-san"), kind: "sanitary" as const, name: "Cleanout equivalents sanitary" };
    const pvc = (d: number) => routes.pipe(inch(d), "pvc");

    // The sewer manhole: its inlet faces west, 2 ft from its centre, 2 ft under the floor.
    const manhole = equipment.place(ctx, { id: "cleanout-equivalents-mh", level, type: "builtin:plumbing-sanitary-manhole-existing@1", at: at(24, -14), height: ft(-2), mark: "MH-1" });
    // The water closet and its 4 in. building drain: three 90° turns, 10, 20 and 24 ft from the closet, then the manhole.
    const wc = equipment.place(ctx, { id: "cleanout-equivalents-wc", level, type: "builtin:plumbing-wc-flush-tank@1", at: at(0, 0), mark: "WC-1" });
    ctx.edit({ type: "set_element_values", elementIds: [wc.id], values: { "plumbing_gas.cleanout_access": "integral_trap", "plumbing_gas.cleanout_first_turn_mm": 10 * 304.8 } });
    const drain = routes.along(ctx, {
      id: "cleanout-equivalents-bd", level, domain: "pipe", size: pvc(4), system: sanitary, height: ft(-2),
      from: routes.atConnector(wc.id, "w"),
      points: [at(0, 0), at(0, -10), at(10, -10), at(10, -14), at(20, -14)],
      to: { kind: "part", partId: manhole.id, connectorId: "in" },
    });
    // The hand sink's 1-1/2 in. trap arm turns twice on its way to the closet's drain.
    const sink = equipment.place(ctx, { id: "cleanout-equivalents-hs", level, type: "builtin:plumbing-hand-sink@1", at: at(-8, -4), height: ft(2), mark: "HS-1" });
    ctx.edit({ type: "set_element_values", elementIds: [sink.id], values: { "plumbing_gas.cleanout_access": "removable_trap", "plumbing_gas.cleanout_first_turn_mm": 4 * 304.8 } });
    routes.along(ctx, { id: "cleanout-equivalents-hs-arm", level, domain: "pipe", size: pvc(1.5), system: sanitary, height: ft(-2), from: routes.atConnector(sink.id, "w"), points: [at(-8, -4), at(-4, -4), at(-4, -6), at(0, -6)], to: { kind: "run_branch", segmentId: drain.segment(2) } });
    // The floor drain's 2 in. drain turns once before it joins the building drain.
    const fd = equipment.place(ctx, { id: "cleanout-equivalents-fd", level, type: "builtin:plumbing-floor-drain@1", at: at(4, -2), mark: "FD-1" });
    routes.along(ctx, { id: "cleanout-equivalents-fd-arm", level, domain: "pipe", size: pvc(2), system: sanitary, height: ft(-2), from: routes.atConnector(fd.id, "w"), points: [at(4, -2), at(6, -2), at(6, -10)], to: { kind: "run_branch", segmentId: drain.segment(3) } });

    const flagged = () => checks.clashReport(ctx, { onlyRules: ["cleanout-required-missing"], scope: "touched", detail: "compact", maxFindings: 20 });
    const before = flagged();
    const proposal = plumbing.proposeCleanouts(ctx, { system: sanitary.id, apply });
    const after = flagged();
    ctx.report("Cleanouts", {
      rules: plumbing.getCodeRules(ctx).cleanouts,
      checkBefore: (before.findings ?? []).map((f) => f.message),
      proposed: proposal.spots.map((s) => `${s.spot}: ${s.reason}`),
      summary: proposal.summary,
      placed: proposal.placedIds,
      checkAfter: after.total,
    });
    ctx.note({ publicNote: "Propose cleanouts where the code asks for them, crediting fixture traps as cleanout equivalents." });
    ctx.label(`${proposal.spots.length} cleanout${proposal.spots.length === 1 ? "" : "s"} proposed; ${after.total} still flagged`);
  },
});
