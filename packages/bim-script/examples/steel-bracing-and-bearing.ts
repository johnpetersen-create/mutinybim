// SPDX-License-Identifier: Apache-2.0
/**
 * A steel floor girder and the things that decide whether it works besides its
 * own bending: the braces, the webs where loads land, and the joints.
 *
 * 1. The girder over two spans with joists sitting on it (structural.steelSpans).
 *    Each joist says how long it bears, so the web under it is checked. One
 *    lands close to a support, where the two press on the same web.
 * 2. That bearing alone, bare and with a piece of stud fastened to the web
 *    (structural.steelBearing), then a joist's end with a clip angle to its rim.
 * 3. The blocking that braces the girder (structural.steelBracing): the force at
 *    each brace, its connection and its anchorage. Then the same blocking only
 *    drawn, which stays open.
 * 4. A flat strap screwed to the girder with screws close together
 *    (structural.steelScrews), told apart as screw, sheet and strap.
 * 5. A hold-down to concrete by its document's limits, with the result of the
 *    anchorage calculation behind it (structural.steelConnector).
 *
 * Every load and every stated strength is a SAMPLE number.
 *
 * Run it: `npm run example -- steel-bracing-and-bearing`.
 */
import { defineScript, structural } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  notes: { publicNote: "Check a steel girder's braces, bearings and joints from stated SAMPLE loads. It places nothing." },
  run(ctx) {
    const said = { fyKsi: 50, fuKsi: 65, materialSource: "SAMPLE: ASTM A1003 Grade 50", method: "ASD" as const, combination: "D + L", loadSource: "SAMPLE: floor take-down" };
    const girder = { ...said, designation: "1200S250-97" };
    const short = (r: { checks: readonly { label: string; status: string; ratio: number | null }[] }) => r.checks.map((c) => `${c.label}: ${c.ratio === null ? c.status : c.ratio.toFixed(2)}`);

    // 1. Joists 16 in apart, their 1-5/8 in flanges on the girder's.
    const joists = Array.from({ length: 14 }, (_, i) => ({ atFt: 1 + (i * 16) / 12, loadLb: 260, bearingIn: 1.625 }));
    const span = structural.steelSpans({
      ...girder, spansFt: [10, 9], bearingIn: [3.5, 5.5, 3.5], steadyPlf: 8, points: joists,
      braces: { topIn: 48, bottomIn: 48, source: "SAMPLE: blocking at 4 ft, detail 7/S-900" }, service: { steadyPlf: 8, points: joists.map(({ atFt }) => ({ atFt, loadLb: 180 })), spanOver: 360, source: "SAMPLE" },
    });
    ctx.report("1. Girder", { passes: span.passes, complete: span.complete, worst: span.worst, checks: short(span).slice(0, 12) });

    // 2. The middle support, with a joist straight over it.
    const middle = { ...girder, loadLb: span.reactions[1]?.mostLb ?? 0, bearingIn: 5.5, endIn: 100, oppositeIn: 0 };
    const stiffener = { designation: "362S162-54", fyKsi: 50, lengthIn: 11.75, fasteners: 4, firstFastenerIn: 1.5, fullBearing: true, source: "SAMPLE: detail 8/S-900" };
    const [bare, stiff] = [structural.steelBearing(middle), structural.steelBearing({ ...middle, stiffener })];
    const rim = structural.steelBearing({
      ...said, designation: "1000S162-54", loadLb: 1500, bearingIn: 1.5, endIn: 0, oppositeIn: 0,
      clipAngle: { legIn: 1.5, thicknessIn: 0.0566, fyKsi: 33, lengthIn: 9.75, screwNo: 8, screwsPerLeg: 3, rim: { designation: "1000T125-54", fyKsi: 50, source: "SAMPLE" }, source: "SAMPLE: detail 9/S-900" },
    });
    ctx.report("2. Bearings", { case: bare.at, bare: short(bare), stiffened: short(stiff), joistAtRim: short(rim) });

    // 3. A line of blocking between two girders, anchored to the wall beside them.
    const bracing = {
      designation: girder.designation, method: said.method, combination: said.combination, loadSource: said.loadSource, rule: "both_flanges" as const, lengthFt: 10, bracesFt: [4, 8],
      uniformPlf: 8, points: joists.filter((p) => p.atFt < 10).map(({ atFt, loadLb }) => ({ atFt, loadLb })),
    };
    const built = { kind: "1000S162-54 blocking, clipped at both ends", strengthLb: 1200, connectionLb: 800, membersPerAnchor: 2, anchorLb: 900, holds: true, source: "SAMPLE: detail 7/S-900" };
    const held = structural.steelBracing({ ...bracing, brace: built });
    const drawn = structural.steelBracing({ ...bracing, brace: { kind: "blocking, drawn only", source: "SAMPLE: plan S-201" } });
    ctx.report("3. Bracing", { atEachFlangeLb: Math.round(held.forceLb), gatheredLb: Math.round(held.gatheredLb ?? 0), passes: held.passes, checks: short(held), drawnOnly: { complete: drawn.complete, open: drawn.checks.filter((c) => c.status === "not_checked").map((c) => c.label) } });

    // 4. Six screws two by two, closer than three diameters.
    const joint = structural.steelScrews({
      head: { thicknessIn: 0.0451, fyKsi: 50, fuKsi: 65 }, far: { thicknessIn: 0.1017, fyKsi: 50, fuKsi: 65 }, screw: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, source: "SAMPLE, from no maker" },
      count: 6, shearLb: 1100, spacingIn: 0.5, edgeIn: 0.6, endIn: 0.75, spacingRule: "framing", strap: { of: "head", widthIn: 2, across: 2 }, loadSource: said.loadSource, method: said.method,
    });
    ctx.report("4. Strap and screws", { passes: joint.passes, checks: short({ checks: joint.joint }) });

    // 5. The product covers its own steel and screws, and the anchorage calculation covers the concrete.
    const holdDown = structural.steelConnector({
      method: said.method, combination: "0.6D + 0.6W", loadSource: said.loadSource, demand: { upLb: 2100 },
      product: { kind: "hold_down", name: "SAMPLE hold-down, from no maker", document: "SAMPLE: project calculation H-2", evidence: "calculated", method: said.method, strengths: { upLb: 3000 }, limits: { substrate: "concrete", memberMils: 54, supportPsi: 2500, embedmentIn: 6, edgeIn: 2.5 } },
      installed: { substrate: "concrete", memberMils: 97, supportPsi: 3000, embedmentIn: 7, edgeIn: 2.75, source: "SAMPLE: detail 10/S-900" },
      substrateCheck: { calc: "struct.anchorage", ratio: 0.72, source: "SAMPLE: calculation A-4" },
    });
    ctx.report("5. Hold-down", { passes: holdDown.passes, checks: short(holdDown), stillToSettle: holdDown.external });
    ctx.label(`Steel girder: ${span.passes && stiff.passes && held.passes ? "its members, bearings and braces pass" : "see the report"}. SAMPLE values, not for construction.`);
  },
});
