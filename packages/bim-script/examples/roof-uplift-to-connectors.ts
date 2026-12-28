// SPDX-License-Identifier: Apache-2.0
/**
 * Wind uplift on a small house, from the rafters to the footings, and the
 * connectors that hold it down.
 *
 * A 24 ft x 24 ft one-story house: 2x6 walls on continuous footings, a window
 * in the south wall, 2x8 rafters at 16 in. on the two long walls and a ridge
 * beam on three posts.
 *
 * 1. The gravity load transfer gives the path (structural.gravityTransfer).
 * 2. The engineer states the uplift: two wind cases, one with more on the
 *    first rafters (an edge zone), and the dead load they allow against it
 *    (structural.roofUplift). A third case states the site and a coefficient
 *    instead, and ASCE 7's pressure is worked out from them.
 * 3. Read the net force at each rafter end, stud line, jamb and post
 *    (structural.roofUpliftOf).
 * 4. A connector set that names the uplift is checked for it: rafter ties,
 *    straps at the window's jambs, and ties from the studs to the footing
 *    (structural.connectors). The tie is short in the edge zone, and
 *    the joints with nothing on them are counted.
 * 5. The main system's cases say which way they blow, so each is paired with
 *    the shear walls' wind in that direction and each hold-down gets both,
 *    with the dead load counted once. The rafters, the window's header, the
 *    studs and the chord posts are checked bent and pulled up, and the
 *    footings for staying down and for their own bending.
 * 6. The long walls' panels carry the rafters' uplift down while they carry
 *    shear (SDPWS 2021 4.4): the engineer states the nominal value and the
 *    nailing, and the section's construction rules are checked. The bottom
 *    plate has no strength across its grain, so its bolts and plate washers
 *    are checked as a detail, and the wood under the washers for bearing.
 * 7. The load path lists every link from the roof to the ground, and says
 *    which are not resolved.
 *
 * Every load, source, product and capacity is a made-up SAMPLE. Not for
 * construction.
 *
 * Run it: `npm run example -- roof-uplift-to-connectors`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const at = (xIn: number, yIn: number) => ({ x: inch(1300 * 12 + xIn), y: inch(-520 * 12 + yIn) });
const W = 288;
const WALL = 96;
// 2x8 at 6/12: the roof's underside at the eave edge puts the rafter's bottom 2 in. below the wall's top at its outer face, 12 in. in.
const ROOF_BASE = WALL + 7.25 * Math.sqrt(1.25) - 2 - 6;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Carry SAMPLE wind uplift from the rafters of a small wood house to its footings, and check SAMPLE connectors for it." },
  run(ctx) {
    if (!ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.asce7")) ctx.edit({
      type: "record_determination", determinationId: "det-code-structural-asce7-sample", subject: { kind: "model" }, key: "code_of_record.structural.asce7", title: "Structural Code of Record: ASCE 7-22 (SAMPLE)", value: "ASCE 7-22",
      inputs: [{ key: "instrument", value: "ASCE 7" }, { key: "edition", value: "2022" }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
      reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2022", confidence: "low",
    });
    const level = building.level(ctx, { name: "RU Level 1", elevation: ft(0) });
    const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(WALL) });
    const south = wall([0, 2.75], [W, 2.75]);
    const north = wall([0, W - 2.75], [W, W - 2.75]);
    const west = wall([2.75, 5.5], [2.75, W - 5.5]);
    const east = wall([W - 2.75, 5.5], [W - 2.75, W - 5.5]);
    building.window(ctx, { wall: south, along: ft(12), width: inch(72), height: inch(48), sill: inch(36) });
    const strip = (x: number, y: number, w: number, d: number, mark: string) => building.footing(ctx, { level, at: at(x, y), width: inch(w), depth: inch(d), thickness: inch(10), mark });
    strip(W / 2, 2.75, W + 24, 24, "F1");
    strip(W / 2, W - 2.75, W + 24, 24, "F2");
    strip(2.75, W / 2, 24, W - 24, "F3");
    strip(W - 2.75, W / 2, 24, W - 24, "F4");
    building.footing(ctx, { level, at: at(W / 2, W / 2), width: inch(30), thickness: inch(12), mark: "P1" });
    const roof = building.roof(ctx, { level, points: [at(0, -12), at(W, -12), at(W, W + 12), at(0, W + 12)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(ROOF_BASE) });
    const framing = structural.frameRoof(ctx, {
      roof, rafterSize: "2x8", spacing: inch(16), supports: [south, north],
      ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(12), inch(W - 2.75)], postSize: "6x6", postBase: ft(0) },
    });

    // 1. The path. Its dead load is the gravity design's, not what holds the roof down.
    const transfer = structural.gravityTransfer(ctx, { framing: [framing], roofLoads: { dead: { psf: 15, source: "SAMPLE dead load takeoff" }, roofLive: { psf: 20, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } } });

    // 2. The uplift, as an engineer states it.
    const wind = "SAMPLE wind calculation W-1, not a real pressure";
    const stated = {
      gravityTransfer: transfer, basis: "asd" as const,
      site: { speedMph: 115, riskCategory: "II" as const, exposure: "C" as const, meanRoofHeightFt: 15, leastWidthFt: 24, enclosure: "enclosed" as const, kzt: 1, source: "SAMPLE site: speed as if read from the ASCE hazard tool" },
      cases: [
        { name: "W1", method: "directional" as const, direction: "x" as const, roofs: [{ framing, psf: 24, source: wind }] },
        { name: "W2 edge", method: "components" as const, roofs: [{ framing, psf: 18, source: wind }, { framing, psf: 60, source: `${wind}, edge zone`, members: ["R1-f0", "R2-f0", "R3-f0"] }] },
        { name: "W3 site", method: "directional" as const, direction: "y" as const, roofs: [{ framing, coefficient: { value: -0.7, zone: "SAMPLE G x Cp" }, source: "SAMPLE coefficient, not read from a figure" }] },
      ],
      resistingDead: [{ framing, psf: 8, source: "SAMPLE: least dead load, sheathing and one layer of shingles" }],
      wallWeight: [south, north, west, east].map((w) => ({ wall: w, plf: 64, source: "SAMPLE: 8 psf by 8 ft" })),
    };
    const uplift = structural.roofUplift(ctx, stated);

    // 3. What each joint has to hold.
    const read = structural.roofUpliftOf(ctx, uplift);
    const most = (kind: string, jamb: boolean) => read.joints.filter((j) => j.kind === kind && j.jamb === jamb).sort((a, b) => b.worst.netLb - a.worst.netLb)[0];
    ctx.report("1. Uplift", {
      complete: read.complete, combination: `${read.combination}, ${read.standard}`,
      worst: ([["member_end", false], ["wall_top", false], ["wall_top", true], ["wall_base", false], ["wall_base", true], ["post_base", false]] as const).flatMap(([kind, jamb]) => { const j = most(kind, jamb); return j ? [`${kind}${jamb ? " at a jamb" : ""}: ${j.worst.netLb} lb (${j.worst.case}: wind ${j.worst.windLb}, dead ${j.worst.deadLb})`] : []; }),
      foundations: read.foundations.map((f) => `${f.id}: ${f.worst.netLb} lb`),
      balance: read.balance.map((b) => `${b.case}: ${b.rows.map((r) => `${r.what} ${r.windLb}`).join(", ")}`),
      findings: read.findings.map((f) => `${f.severity}: ${f.message}`),
    });

    // 4. Connectors for it. The rafters bear on the walls, so a tie there is for uplift alone.
    const product = (model: string, use: "roof_to_wall" | "strap" | "tie", lb: number, count: number) => ({
      origin: "engineer" as const, model, source: "SAMPLE connector note CN-2", use: [use], basis: "asd" as const, capacities: [{ direction: "up" as const, lb, duration: 1.6 }],
      fasteners: [{ into: "each member", type: "8d x 1-1/2 in", count }], limits: { slopeDeg: 45 },
    });
    const seats = read.joints.filter((j) => j.kind === "member_end" && (j.to === `wall ${south}` || j.to === `wall ${north}`));
    const members = [...new Set(seats.map((j) => j.id.split("/")[1] ?? ""))];
    const set = structural.connectors(ctx, {
      scope: { gravityTransfer: transfer, roofUplift: uplift, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } },
      library: { TIE: product("SAMPLE-T200", "roof_to_wall", 200, 5), TIE2: product("SAMPLE-T500", "roof_to_wall", 500, 10), STRAP: product("SAMPLE-S900", "strap", 900, 12), SOLE: product("SAMPLE-P600", "tie", 600, 8) },
      connections: [
        { id: "UP1", at: { framing, members, end: seats[0]?.id.endsWith("/a") ? "a" : "b" }, product: "TIE" },
        { id: "UP2", at: { uplift, walls: [south, north], end: "top", where: "field" }, product: "STRAP" },
        { id: "UP3", at: { uplift, walls: [south], end: "top", where: "jambs" }, product: "STRAP" },
        { id: "UP4", at: { uplift, walls: [south, north], end: "base" }, product: "SOLE", anchorage: { basis: "asd", up: 700, source: "SAMPLE anchor calculation A-1" } },
      ],
    });
    const status = () => { const c = structural.connectorsOf(ctx, set); return { connections: c.connections.map((x) => `${x.id}: ${x.model} at ${x.places.length} places, ${x.status} at ${x.worst}`), findings: c.findings.map((f) => `${f.severity}: ${f.message}`) }; };
    ctx.report("2. Connectors: the rafter tie is short in the edge zone", { ...status(), options: structural.connectorOptions(ctx, set, "UP1").map((o) => `${o.productId}: ${o.fits ? "passes" : "no"} at ${o.worst?.toFixed(2) ?? "-"}`) });
    // The engineer's own pick.
    structural.chooseConnector(ctx, set, { connection: "UP1", product: "TIE2" });
    for (const [connection, chosen] of [["UP2", "STRAP"], ["UP3", "STRAP"], ["UP4", "SOLE"]] as const) structural.chooseConnector(ctx, set, { connection, product: chosen });
    ctx.report("3. Chosen", status());

    // 5. The shear walls in the same wind: W1 blows along x and W3 along y, so each goes with its own overturning.
    const sample = (v: number) => ({ lb: v, source: "SAMPLE base shear calculation W-1, not a real demand" });
    const line = (id: string, direction: "x" | "y", w: string) => ({ id, direction, supports: roof, walls: [{ wall: w, type: "SW1" }] });
    const lateral = structural.lateralSystem(ctx, {
      basis: { basis: "asd", source: "SAMPLE: ASD level forces (0.6W, 0.7E) as stated by the engineer" },
      diaphragms: [{ id: roof, distribution: "flexible", forces: { x: { wind: sample(5400), seismic: sample(2000) }, y: { wind: sample(5400), seismic: sample(2000) } }, allowable: { wind: { plf: 420, source: "SAMPLE" }, seismic: { plf: 300, source: "SAMPLE" } } }],
      lines: [line("A", "x", south), line("B", "x", north), line("1", "y", west), line("2", "y", east)],
      wallTypes: { SW1: { unitShear: { wind: { plf: 490, source: "SAMPLE panel value" }, seismic: { plf: 350, source: "SAMPLE panel value" } }, maxAspect: { ratio: 3.5, source: "SAMPLE" }, holdDown: { lb: 1800, source: "SAMPLE hold-down report" }, sillAnchorage: { plf: 600, source: "SAMPLE" }, wallDead: { psf: 8, source: "SAMPLE" } } },
      options: { deadFactor: { factor: 0.6, source: "SAMPLE: 0.6D" }, holdDownOffsetIn: { in: 3, source: "SAMPLE" } },
    });
    for (const [key, instrument, edition] of [["nds", "NDS", "2018"], ["sdpws", "SDPWS", "2021"]] as const) if (!ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`)) ctx.edit({
      type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${instrument} ${edition} (SAMPLE)`, value: `${instrument} ${edition}`,
      inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
      reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
    });
    const wood = { fb: 900, fv: 180, ft: 575, e: 1_600_000, emin: 580_000, cd: 1.6, source: "SAMPLE design values, not a real grade" };
    structural.roofUplift(ctx, {
      ...stated, id: uplift,
      lateral: { system: lateral, upliftBy: "hold_downs", source: "SAMPLE detail: panels lap the plate and the sole" },
      members: [
        { id: "rafters", on: { framing, members: "all", role: "rafter" }, ...wood, cf: 1.2, cr: 1.15, bottomBraceFt: 0, deflection: 180 },
        { id: "ridge", on: { framing, members: ["RB1"] }, ...wood, cf: 1, bottomBraceFt: 12, deflection: 240, pliesLb: 900 },
        { id: "posts", on: { framing, posts: "all" }, section: { thicknessIn: 5.5, depthIn: 5.5 }, ...wood, holeIn: 0.8125 },
        { id: "header", on: { walls: [south], part: "headers" }, section: { thicknessIn: 1.5, depthIn: 9.25, plies: 2 }, ...wood, cf: 1.1, bottomBraceFt: 6, deflection: 240, pliesLb: 900 },
        { id: "studs", on: { walls: [south, north], part: "studs" }, section: { thicknessIn: 1.5, depthIn: 5.5 }, ...wood, cft: 1.3, cf: 1.3, cr: 1.15, studSpacingIn: 16, facePsf: 26 },
        { id: "jambs", on: { walls: [south], part: "jambs" }, section: { thicknessIn: 1.5, depthIn: 5.5, plies: 2 }, ...wood, cft: 1.3, cf: 1.3, studSpacingIn: 45, facePsf: 26 },
        { id: "plates", on: { walls: [south, north], part: "top_plate" }, section: { thicknessIn: 1.5, depthIn: 5.5, plies: 2 }, ...wood, cfu: 1.15, studSpacingIn: 16 },
        { id: "chords", on: { walls: [south, north, west, east], part: "chords" }, section: { thicknessIn: 1.5, depthIn: 5.5, plies: 2 }, ...wood, cft: 1.3, holeIn: 0.6875 },
      ],
      footings: { concretePcf: 145, soilPcf: 100, soilDepthFt: 0, allowablePsf: 1500, friction: 0.35, slidingFactor: 1, source: "SAMPLE soil report" },
      footingStrength: [{ footings: read.foundations.map((f) => f.id), hogLbFt: 3000, sagLbFt: 5000, shearLb: 4000, basis: "asd", source: "SAMPLE footing design F-1" }],
      // 6. Uplift and shear in the same panels. The nominal value is the engineer's, from SDPWS 2021 Table 4.4.1; this one is made up.
      sheathing: [{
        walls: [south, north], panel: "osb", thicknessIn: 0.4375, g: { value: 0.5, source: "SAMPLE framing" }, nominal: { plf: 600, source: "SAMPLE, not Table 4.4.1's value" },
        rows: 1, rowSpacingIn: 3, edgeIn: 0.75, joints: "none", top: { upperPlate: true, sameSide: true }, base: { to: "foundation", maxSpacingIn: 24, endMinIn: 6, endMaxIn: 9, source: "SAMPLE, not Table 4.4.1.6's value" }, source: "SAMPLE wall detail S-4",
      }],
      solePlates: [{
        walls: [south, north], load: "through_plate", washer: { thicknessIn: 0.25, widthIn: 3, lengthIn: 3, edgeIn: 0.5 }, bolt: { diaIn: 0.625, spacingIn: 24, upLb: 1400, basis: "asd", source: "SAMPLE anchor calculation A-1" },
        fcPerp: { psi: 425, source: "SAMPLE" }, source: "SAMPLE sill detail S-5",
      }],
      bearing: [{ id: "ridge straps", on: { framing, posts: "top" }, kind: "strap", lengthIn: 1.25, widthIn: 4.5, endIn: 0, fcPerp: 425, source: "SAMPLE strap over the ridge" }],
    });
    const all = structural.roofUpliftOf(ctx, uplift);
    const ratio = (c: { readonly check: string; readonly ratio: number | null; readonly status: string }) => `${c.check} ${c.ratio?.toFixed(2) ?? "-"} ${c.status}`;
    ctx.report("4. With the shear walls, panels, members and footings", {
      pressures: all.pressures.map((p) => `${p.case}: ${p.psf} psf${p.how ? ` (${p.how})` : ""}`),
      holdDowns: all.chords.filter((c) => c.netLb > 0).map((c) => `${c.chord}: overturning ${c.overturningLb} + roof less dead ${c.upliftLb} = ${c.netLb} of ${c.holdDownLb ?? "-"} lb, ${c.status} (${c.case})`),
      walls: all.walls.map((w) => `${w.label}: ${w.checks.map(ratio).join("; ")}`),
      seats: all.seats.map((x) => `${x.id}: ${x.checks.map(ratio).join("; ")}`),
      tornado: all.tornado?.why ?? "",
      members: all.members.map((m) => `${m.id}: ${m.turned} of ${m.count} turned: ${m.checks.map(ratio).join("; ")}`),
      footings: all.footings.map((f) => `${f.label}: ${f.checks.map(ratio).join("; ")}`),
      path: all.loadPath.links.filter((l) => l.step !== "load").map((l) => `${l.step}: ${l.what}, ${l.on}: ${l.demandLb ?? "-"} / ${l.capacityLb ?? "-"} lb, ${l.ratio?.toFixed(2) ?? "-"} ${l.status}`),
      resolved: all.loadPath.resolved, unresolved: all.loadPath.unresolved, notes: all.loadPath.notes,
      findings: all.findings.map((f) => `${f.severity}: ${f.message}`),
    });
    ctx.label(`Roof uplift: ${read.joints.filter((j) => j.worst.netLb > 0).length} joints pulled up, ${read.combination}. SAMPLE loads, not for construction.`);
  },
});
