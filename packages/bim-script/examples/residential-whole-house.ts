// SPDX-License-Identifier: Apache-2.0
/**
 * One wood house taken through every stage there is, then changed.
 *
 * A two-story 40 ft x 24 ft house with a two-story wing, a stair, I-joists on
 * a built-up girder, a cross gable on valley rafters, and a garage under a
 * supplier's trusses with a girder truss in the middle.
 *
 * 1. Codes of Record, SAMPLE ones where the model has none.
 * 2. The house and its framing.
 * 3. Loads down to the footings, and stud packs under the concentrated ones.
 * 4. Wind and seismic by SDPWS.
 * 5. Connectors and fire blocking.
 * 6. Water, a drain and a duct through the framing, and another
 *    way for the ones that cut it. Services in a linked IFC file near the
 *    framing are read too, where the model links one.
 * 7. Lumber, panels, one purchase list, and the pieces to cut, issued as
 *    revision A.
 * 8. How far the house has got, stage by stage (structural.woodHouseStatus).
 * 9. Change it: a wider window, a heavier girder truss, and rafters at 24 in.
 *    Ask again. What was issued or saved says it is out of date.
 *
 * Every load, capacity, product and price is a SAMPLE number. A stage that
 * isn't finished says so: read the reasons. Not for construction.
 *
 * Run it: `npm run example -- residential-whole-house`.
 */
import { building, defineScript, routes, structural, units, type ScriptContext } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const lbf = (n: number) => units.of("force", n, "lbf");
// Away from anything else, so it also runs on a model that already has a building.
const [X0, Y0] = [2900 * 12, -420 * 12];
const at = (x: number, y: number) => ({ x: inch(X0 + x), y: inch(Y0 + y) });
const [L, W, E] = [480, 288, 2.75];
/** The wing: 24 ft wide, running 10 ft south. */
const [WX0, WX1, WY] = [120, 408, -120];
const RIDGE_X = (WX0 + WX1) / 2;
const JOIST = "SAMPLE 9-1/2 I-JOIST";
/** Level 2 (10 ft) less the 3/4 in. deck and a 9-1/2 in. I-joist. */
const LOWER = 120 - 0.75 - 9.5;
const UPPER = 96;
const ROOF_BASE = UPPER + 7.25 * Math.sqrt(1.25) - 2 - 6;
/** The garage, 10 ft east of the house. */
const [GX, GW] = [L + 120, 288];
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const RECORDS = [["asce7", "ASCE 7", "2022", "ASCE 7-22"], ["sdpws", "SDPWS", "2021", "SDPWS 2021"], ["nds", "NDS", "2024", "NDS 2024"], ["irc", "IRC", "2021", "IRC 2021"]] as const;

/** Not a real species or grade. */
const STUD_VALUES = {
  id: "SAMPLE stud", family: "sawn_lumber", species: "SAMPLE species", grade: "SAMPLE grade", fb_psi: 1000, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000,
  size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x10": { fb: 1.1, fc: 1 }, "4x4": { fb: 1.5, fc: 1.15 } }, source: { document: "SAMPLE numbers, not a real species or grade", edition: "none", table: "none" },
};

type At = [number, number];
const reactions = (dead: number, snow: number, up: number) => [{ case: "dead" as const, vertical: lbf(dead) }, { case: "snow" as const, vertical: lbf(snow) }, { case: "wind_up" as const, vertical: lbf(-up) }];
const truss = (ctx: ScriptContext, mark: string, plies: number, r: ReturnType<typeof reactions>) => building.woodTruss(ctx, {
  mark, plies, configuration: "fink", span: inch(W), pitch: 6, heel: inch(9), overhang: inch(12), ...(plies === 1 ? { spacing: inch(24) } : {}),
  lumber: { topChord: { size: "2x6", grade: "SAMPLE" }, bottomChord: { size: "2x6", grade: "SAMPLE" }, webs: { size: "2x4", grade: "SAMPLE" } },
  bearings: [{ from: inch(0), width: inch(5.5), cases: r }, { from: inch(W - 5.5), width: inch(5.5), cases: r }],
  supplier: { name: "SAMPLE Truss Co.", job: "WHOLE-1", drawing: mark, revision: "A" }, source: `SAMPLE Truss Co. drawing ${mark}, revision A`,
});

export default defineScript({
  kind: "layout",
  reads: { all: true, linked: true },
  parameters: {},
  notes: { publicNote: "Build a two-story SAMPLE house with a wing and a garage, and take it from framing through loads, connectors, fire blocking, services, purchasing and pieces to cut; then change it and see what is out of date." },
  run(ctx) {
    // 1. Codes of Record.
    for (const [key, instrument, edition, name] of RECORDS) {
      const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`);
      if (!has) ctx.edit({
        type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
      });
    }

    // 2. The house.
    const l1 = building.level(ctx, { name: "RW Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "RW Level 2", elevation: ft(10) });
    const wall = (level: string, from: At, to: At, height: number) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(height) });
    const story = (level: string, h: number) => ({
      north: wall(level, [E, W - E], [L - E, W - E], h),
      wingWest: wall(level, [WX0 + E, WY + E], [WX0 + E, E], h), wingEast: wall(level, [WX1 - E, WY + E], [WX1 - E, E], h),
      west: wall(level, [E, E], [E, W - E], h), east: wall(level, [L - E, E], [L - E, W - E], h), wingSouth: wall(level, [WX0 + E, WY + E], [WX1 - E, WY + E], h),
    });
    // Downstairs the south wall runs through behind the wing. Upstairs the wing is open to the house.
    const lower = { ...story(l1, LOWER), south: wall(l1, [E, E], [L - E, E], LOWER) };
    const upper = { ...story(l2, UPPER), southWest: wall(l2, [E, E], [WX0 + E, E], UPPER), southEast: wall(l2, [WX1 - E, E], [L - E, E], UPPER) };
    building.wallOpening(ctx, { wall: lower.south, along: inch(RIDGE_X), width: ft(4), height: inch(84), sill: ft(0) });
    building.door(ctx, { wall: lower.wingSouth, along: ft(6), width: inch(36), height: inch(80) });
    const window = building.window(ctx, { wall: lower.north, along: ft(12), width: inch(48), height: inch(48), sill: inch(36) });
    building.window(ctx, { wall: upper.north, along: ft(28), width: inch(48), height: inch(48), sill: inch(30) });
    const footing = (x: number, y: number, w: number, d: number, mark: string, thick = 10) => building.footing(ctx, { level: l1, at: at(x, y), width: inch(w), depth: inch(d), thickness: inch(thick), mark });
    footing(L / 2, W - E, L + 24, 24, "F1");
    footing(L / 2, E, L + 24, 24, "F2");
    footing(WX0 + E, WY / 2, 24, -WY + 24, "F3");
    footing(WX1 - E, WY / 2, 24, -WY + 24, "F4");
    footing(E, W / 2, 24, W - 24, "F5");
    footing(L - E, W / 2, 24, W - 24, "F6");
    footing(RIDGE_X, WY + E, WX1 - WX0 - 24, 24, "F7");
    const posts = [E, 120, RIDGE_X, 372, L - E];
    posts.slice(1, -1).forEach((x, i) => footing(x, W / 2, 36, 36, `P${i + 1}`, 12));

    const stair: At[] = [[24, 180], [156, 180], [156, 222], [24, 222]];
    const stairs = building.stair(ctx, { level: l1, from: at(24, 201), to: at(156, 201), width: ft(3) });
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(L, 0), at(L, W), at(0, W)], holes: [stair.map((p) => at(...p))] });
    const wingDeck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(WX0, WY), at(WX1, WY), at(WX1, 0), at(WX0, 0)] });
    const gable = { level: l2, form: "gable" as const, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(ROOF_BASE) };
    const main = building.roof(ctx, { ...gable, points: [at(0, -12), at(L, -12), at(L, W + 12), at(0, W + 12)], slopeDirectionDeg: 90 });
    const wing = building.roof(ctx, { ...gable, points: [at(WX0 - 12, WY), at(WX1 + 12, WY), at(WX1 + 12, W / 2), at(WX0 - 12, W / 2)], slopeDirectionDeg: 0 });

    const frame = (w: string) => structural.frameWall(ctx, { wall: w, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1, kingsPerSide: 1 });
    const walls = [...Object.values(lower), ...Object.values(upper)].map(frame);
    const joists = { joistProduct: { kind: "i_joist" as const, label: JOIST, manufacturer: "SAMPLE Wood Co.", series: "SAMPLE", width: inch(2.5), depth: inch(9.5) }, spacing: inch(16), direction: 90, headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true };
    const floor = structural.frameFloor(ctx, {
      ...joists, floor: deck, supports: [lower.south, lower.north],
      // Post distances run from the right end, looking the way the joists run: here the east one.
      girders: [{ id: "G1", through: at(L / 2, W / 2), size: "3-2x10", posts: posts.map((x) => inch(L - x)), postSize: "4x4", postBaseBelowJoists: inch(119.25) }],
    });
    // The wing's joists stop at the face of the south wall and don't reach onto it. A girder beside the wall carries them, on the same footing.
    const wingFloor = structural.frameFloor(ctx, {
      ...joists, floor: wingDeck, supports: [lower.wingSouth],
      girders: [{ id: "G2", through: at(RIDGE_X, -3.75), size: "3-2x10", posts: [E, 78, 188, WX1 - WX0 - E].map(inch), postSize: "4x4", postBaseBelowJoists: inch(119.25) }],
    });
    const roofSpec = (spacing: number) => ({
      roof: main, joined: { roofs: [wing], valley: "rafters" as const, valleySize: "2-2x10" }, rafterSize: "2x8", spacing: inch(spacing),
      supports: [upper.north, upper.southWest, upper.southEast, upper.wingWest, upper.wingEast],
      ridge: { kind: "beam" as const, size: "3-2x12", posts: [inch(E), inch(RIDGE_X), inch(L - E)], postsByRidge: { RB2: [inch(E)] }, postSize: "6x6", postBase: ft(10) },
    });
    const roof = structural.frameRoof(ctx, roofSpec(16));

    // The garage, under a supplier's trusses.
    const g = (x: number, y: number): At => [GX + x, y];
    const garage = [wall(l1, g(E, E), g(GW - E, E), UPPER), wall(l1, g(E, W - E), g(GW - E, W - E), UPPER), wall(l1, g(E, E), g(E, W - E), UPPER), wall(l1, g(GW - E, E), g(GW - E, W - E), UPPER)];
    footing(GX + GW / 2, E, GW + 24, 24, "G1");
    footing(GX + GW / 2, W - E, GW + 24, 24, "G2");
    footing(GX + E, W / 2, 24, W - 24, "G3");
    footing(GX + GW - E, W / 2, 24, W - 24, "G4");
    const [t1, gt] = [truss(ctx, "T1", 1, reactions(380, 640, 480)), truss(ctx, "GT1", 2, reactions(1500, 2500, 1700))];
    const place = (type: string, x: number, count: number) => building.placeWoodTrusses(ctx, { truss: type, level: l1, at: at(...g(x, 0)), rotationDeg: 90, side: "right", height: inch(UPPER), count, ...(count > 1 ? { spacing: inch(24) } : {}) });
    // The location is a truss centreline. Keep both end trusses 1 1/2 in. inside the outside faces for full bearing.
    const trusses = [...place(t1.type, 1.5, 6), ...place(gt.type, 142.5, 1), ...place(t1.type, 166.5, 6)];
    const garageRoof = building.roof(ctx, { level: l1, points: [at(...g(0, -12)), at(...g(GW, -12)), at(...g(GW, W + 12)), at(...g(0, W + 12))], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(UPPER + 3) });
    const garageWalls = garage.map(frame);
    const garageTrusses = structural.frameRoof(ctx, { roof: garageRoof, system: "trusses", trusses, supports: garage.slice(0, 2) });
    const framing = [...walls, ...garageWalls, floor, wingFloor, roof, garageTrusses];
    const said = (list: readonly { readonly severity: string; readonly message: string }[]) => list.map((f) => `${f.severity}: ${f.message}`);
    ctx.report("2. Framing", {
      walls: [...walls, ...garageWalls].filter((id) => !structural.wallFraming(ctx, id).complete).length === 0 ? "all complete" : "some incomplete",
      open: [...walls, ...garageWalls].flatMap((id) => said(structural.wallFraming(ctx, id).findings)),
      floors: [floor, wingFloor].flatMap((id) => said(structural.floorFraming(ctx, id).findings)), roofs: [roof, garageTrusses].flatMap((id) => said(structural.roofFraming(ctx, id).findings)),
    });

    // 3. Down to the footings.
    const transfer = structural.gravityTransfer(ctx, {
      framing: [floor, wingFloor, roof, garageTrusses], floorLoads: { dead: { psf: 12, source: SAMPLE }, live: { psf: 40, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } },
      roofLoads: { dead: { psf: 15, source: SAMPLE }, snow: { psf: 25, source: "SAMPLE snow load" } },
    });
    const lb = (m: { readonly value: number }) => Math.round(m.value / 4.4482216);
    const down = () => {
      const p = structural.gravityTransferOf(ctx, transfer);
      return { complete: p.complete, footings: p.foundations.map((f) => `${f.id}: D ${lb(f.reaction.dead)}, L ${lb(f.reaction.floorLive)}, S ${lb(f.reaction.snow)} lb`), residual: lb(p.equilibrium.residual.dead), findings: said(p.findings) };
    };
    ctx.report("3. Gravity", { ...down(), findings: down().findings.length });

    // Stud packs under the concentrated loads, the upper walls first.
    const nailed = { kind: "nailed", nail_diameter_in: 0.148, nail_length_in: 3, rows: 2, spacing_in: 8, end_distance_in: 3, edge_distance_in: 1.5, row_spacing_in: 2.5, alternate_faces: true };
    const column = {
      method: "ASD", values: STUD_VALUES, ke: 1, weak_axis: "braced_by_sheathing", eccentricity_in: { strong: 0, weak: 0 }, compression_edge: "continuously_braced", ft_psi: 700,
      bears_on: { top: "designed_elsewhere", bottom: { fc_perp_psi: 500, source: "SAMPLE plate", clear_of_end: true } }, side_deflection: { limit: 240, wind_share: 0.42, source: "SAMPLE: the wall finish" }, fastening: nailed,
    };
    // A valley lands on a wall's corner, where the corner studs already are: a pack that doesn't fit is left out, and its load stays open for the engineer.
    const packs = (sets: readonly string[]) => {
      const proposed = structural.proposeStudPacks(ctx, transfer, column);
      return sets.flatMap((set) => {
        let kept: { id: string; at: (typeof proposed)[number]["at"]; plies: number }[] = [];
        return proposed.filter((p) => p.framing === set).map((p) => {
          if (p.plies === null) return `${p.id}: ${p.problems.join("; ")}`;
          const tried = [...kept, { id: p.id, at: p.at, plies: p.plies }];
          structural.setStudPacks(ctx, set, tried);
          if (structural.wallFraming(ctx, set).complete) { kept = tried; return `${p.id}: ${p.plies}-2x6`; }
          structural.setStudPacks(ctx, set, kept);
          return `${p.id}: on the corner studs, left for the engineer`;
        });
      });
    };
    const above = walls.slice(Object.keys(lower).length);
    ctx.report("3b. Stud packs", { above: packs([...above, ...garageWalls]), below: packs(walls.slice(0, Object.keys(lower).length)), open: down().findings.length });
    // The packs under them, designed and saved. The other members are left undesigned, and the status counts them.
    const packKeys = structural.pathMembers(ctx, transfer).filter((k) => k.startsWith("pack:"));
    const designed = packKeys.map((member) => structural.designPathMember(ctx, { transfer, member, ...column }));
    for (const d of designed) if (d.maxUtilisation !== null) structural.saveWoodDesign(ctx, d, { revision: "A", savedAt: "2026-12-26" });
    const packDesigns = () => { const all = structural.woodDesigns(ctx, transfer); return `${all.length} saved, ${all.filter((d) => d.stale).length} out of date`; };
    ctx.report("3c. Pack designs", { statuses: designed.map((d) => `${d.memberKey.split("/").at(-1) ?? ""} ${d.status}, ${d.maxUtilisation ?? "no ratio"}`), records: packDesigns() });

    // 4. Sideways, for the main house. The wing's and the garage's own lines are left open, and the status says so.
    const g42 = { value: 0.42, source: "SAMPLE: SPF, G as stated" };
    const chord = { areaIn2: 16.5, ePsi: 1_400_000, source: "SAMPLE: two 2x6 end studs" };
    const vn = { plf: 600, ga: 9, source: "SAMPLE vn and Ga, to be read from SDPWS-2021 Table 4.2C" };
    const diaphragm = (id: string, thicknessIn: number, size: "8d common" | "10d common") => ({
      id, distribution: "flexible" as const, forces: {}, chordCapacity: { lb: 3000, source: SAMPLE }, collectorCapacity: { lb: 3000, source: SAMPLE },
      sdpws: { panel: "WSP sheathing" as const, thicknessIn, nail: { size, edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 16, g: g42, nominal: { x: vn, y: vn }, chord, splices: [] },
    });
    const line = (id: string, direction: "x" | "y", supports: string, ...on: string[]) => ({ id, direction, supports, walls: on.map((w) => ({ wall: w, type: "SW1" })) });
    const lateral = structural.lateralSystem(ctx, {
      basis: { basis: "asd", source: "SAMPLE: ASD level forces (0.6W, 0.7E)" },
      diaphragms: [diaphragm(main, 15 / 32, "8d common"), diaphragm(deck, 23 / 32, "10d common")],
      lines: [
        line("RA", "x", main, upper.southWest, upper.southEast), line("RB", "x", main, upper.north), line("R1", "y", main, upper.west), line("R2", "y", main, upper.east),
        line("FA", "x", deck, lower.south), line("FB", "x", deck, lower.north), line("F1", "y", deck, lower.west), line("F2", "y", deck, lower.east),
      ],
      wallTypes: { SW1: {
        sdpws: {
          panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g: g42,
          nominal: { plf: 700, source: "SAMPLE vn, to be read from SDPWS-2021 Table 4.3A" }, ga: { kipsPerIn: 12, source: "SAMPLE Ga, to be read from SDPWS-2021 Table 4.3A" }, chord, anchorSlip: { in: 0.1, source: SAMPLE },
        },
        holdDown: { lb: 4500, source: "SAMPLE: the HD5 of the connector library" }, sillAnchorage: { plf: 500, source: SAMPLE }, plateUplift: { plf: 500, source: SAMPLE }, wallDead: { psf: 12, source: SAMPLE },
      } },
      // Story forces from the house itself, so a change to it changes them.
      options: { loads: {
        wind: { x: { wallPsf: 10, roofPsf: 6 }, y: { wallPsf: 10, roofPsf: 6 }, source: "SAMPLE net pressures at ASD level" },
        seismic: { cs: 0.05, k: 1, floorPsf: 15, roofPsf: 18, wallPsf: 10, source: "SAMPLE coefficient and weights at ASD level" },
      }, deadFactor: { factor: 0.6, source: "SAMPLE: 0.6D" }, holdDownOffsetIn: { in: 3, source: SAMPLE }, seismicDesignCategory: { sdc: "B", source: SAMPLE }, drift: { wind: { maxRatio: 0.0025, source: "SAMPLE: H/400" } } },
    });
    const sideways = structural.lateralSystemOf(ctx, lateral);
    const count = (state: string) => sideways.capacity.filter((c) => c.status === state).length;
    ctx.report("4. Lateral", { forces: sideways.storyForces.filter((f) => f.kind === "wind" || f.direction === "x").map((f) => `${f.diaphragm === deck ? "floor" : "roof"} ${f.kind} ${f.direction}: ${f.source}`), checks: `${count("ok")} pass, ${count("over")} over, ${count("refused")} refused`, notes: sideways.findings.filter((f) => f.severity !== "info").map((f) => f.code) });

    // 5. Connectors where something hangs, hold-downs at the chords, and fire blocking.
    const engineers = { origin: "engineer", basis: "asd", source: "SAMPLE generic connector, values not from any product" } as const;
    const hanger = (model: string, pounds: number, width: At, slopeDeg = 0) => ({ ...engineers, model, use: ["joist_hanger" as const], capacities: [{ direction: "down" as const, lb: pounds, duration: 1 }], fasteners: [{ into: "header", type: "10d common", count: 10 }], fits: { width, depth: [7.25, 11.25] as At }, ...(slopeDeg ? { limits: { slopeDeg } } : {}) });
    const library = {
      "HU-2": hanger("SAMPLE 2-ply hanger", 2400, [3, 3.13], 30), "HU-1": hanger("SAMPLE 1-ply hanger", 1200, [1.5, 1.6], 30), "HU-3": hanger("SAMPLE 3-ply hanger", 3600, [4.5, 4.63]), "HI-1": hanger("SAMPLE I-joist hanger", 1200, [2.45, 2.55]), "HI-2": hanger("SAMPLE double I-joist hanger", 2400, [4.9, 5.1]),
      HD5: { ...engineers, model: "SAMPLE hold-down", use: ["hold_down" as const], capacities: [{ direction: "up" as const, lb: 4500, duration: 1.6 }], fasteners: [{ into: "post", type: "1/4 x 2-1/2 screw", count: 14 }] },
    };
    const scope = { gravityTransfer: transfer, lateralSystem: lateral, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } };
    const connectors = structural.connectors(ctx, { scope, library, connections: [] });
    const hung = structural.connectorPoints(ctx, connectors, { hung: true });
    const groups = [...new Set(hung.map((p) => `${p.in}|${p.widthIn}|${p.end}`))].map((k) => hung.filter((p) => `${p.in}|${p.widthIn}|${p.end}` === k));
    structural.connectors(ctx, { id: connectors, scope, library, connections: [
      ...groups.flatMap((ps, i) => { const [first] = ps; return first ? [{ id: `H${i + 1}`, at: { framing: first.in, members: ps.map((p) => p.key), end: first.end === "a" ? "a" as const : "b" as const } }] : []; }),
      { id: "HD1", at: { lateral, chords: structural.connectorPoints(ctx, connectors, { kind: "chord" }).filter((p) => p.demands.length).map((p) => p.key) }, anchorage: { basis: "asd", up: 5000, source: "SAMPLE anchorage calculation" } },
    ] });
    for (const c of structural.connectorsOf(ctx, connectors).connections) {
      const first = structural.connectorOptions(ctx, connectors, c.id).find((o) => o.fits);
      if (first) structural.chooseConnector(ctx, connectors, { connection: c.id, product: first.productId });
    }
    ctx.report("5a. Connectors", structural.connectorsOf(ctx, connectors).connections.map((c) => `${c.id}: ${c.model ?? "none"}, ${c.places.length} places, ${c.status}, ${c.choice}`));
    const concealed = { framing, dwelling: { kind: "one_family" as const, source: SAMPLE }, material: { kind: "lumber_2x" as const, source: "SAMPLE: IRC R302.11.1 item 1" }, amendments: { text: "none", source: "SAMPLE: local ordinance" }, spaces: [{ kind: "stringers" as const, stair: stairs, count: 3, size: "2x12" as const, underside: "closed" as const, source: SAMPLE }] };
    const fire = structural.fireBlocking(ctx, concealed);
    // The house and wing floors meet, and together pass 1,000 sq ft. The ceiling and the joists decide whether that asks for draftstops.
    const large = structural.fireBlockingOf(ctx, fire).places.filter((p) => p.kind === "draftstop" && p.status === "input");
    if (large.length) structural.fireBlocking(ctx, { ...concealed, id: fire, decisions: large.map((p) => ({ at: p.at, do: "noted" as const, note: "Solid-web I-joists with the ceiling board fixed to them: no suspended ceiling, no open-web or perforated members, so R302.12 asks for no draftstop", source: SAMPLE })) });
    const blocking = structural.fireBlockingOf(ctx, fire);
    ctx.report("5b. Fire blocking", { complete: blocking.complete, places: blocking.places.length, open: [...new Set(blocking.places.filter((p) => p.status !== "met").map((p) => `${p.status}: ${p.text}`))], findings: said(blocking.findings) });

    // 6. Services. The water main and the drain nick the wing floor's joists, and the duct crosses the floor's.
    const under = LOWER - 0.75;
    const pipe = (name: string, kind: "domestic_cold_water" | "sanitary", sizeIn: number, material: "copper" | "pvc", up: number, points: At[]) => {
      const height = inch(up);
      return routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(sizeIn), material), system: { id: ctx.id(`system-${name}`), kind, name }, height, points: points.map((p) => ({ ...at(...p), height })) });
    };
    pipe("RW-DCW", "domestic_cold_water", 1, "copper", LOWER + 0.5, [[WX0 + 24, -60], [WX1 - 24, -60]]);
    pipe("RW-SAN", "sanitary", 2, "pvc", under, [[WX0 + 24, -90], [WX1 - 24, -90]]);
    routes.along(ctx, { level: l1, domain: "duct", size: routes.round(inch(6)), system: { id: ctx.id("system-sa"), kind: "supply_air", name: "RW-SA" }, height: inch(LOWER + 4.75), points: [{ ...at(200, 60), height: inch(LOWER + 4.75) }, { ...at(420, 60), height: inch(LOWER + 4.75) }] });
    structural.holeRules(ctx, floor, [{ members: [JOIST], shape: "round", max: inch(6.25), fromSupport: inch(24), spacing: inch(12), flange: inch(1.5), source: "SAMPLE hole chart; copy your maker's", revision: "A" }]);
    const clearance = inch(0.5);
    const contacts = () => { const all = structural.serviceContacts(ctx, { hosts: framing, clearance }).contacts; return [...new Set(all.map((c) => `${c.class}: ${c.role} ${c.size}. ${c.why}`))]; };
    ctx.report("6a. Services through the framing", contacts());
    const ways = structural.suggestNetworkRoutes(ctx, { of: ["RW-DCW", "RW-SAN"], clearance });
    ctx.report("6b. Another way for the pipes", { status: ways.status, message: ways.message, ways: ways.suggestions.map((w) => ({ rank: w.rank, steps: w.changes, because: w.because })) });
    const way = ways.suggestions[0];
    if (way) {
      structural.useNetworkRoute(ctx, ways, way);
      ctx.report("6c. After the first way, which a person would pick", contacts());
    }
    if (ctx.model.linkedModels().length) ctx.report("6d. Services in linked files", structural.linkedServiceContacts(ctx, { hosts: framing, clearance }).contacts.map((c) => `${c.class}: ${c.name}. ${c.why}`));

    // 7. What to buy, and what to cut.
    const stockIn = [96, 120, 144, 168, 192, 240];
    const lumber = structural.lumberOrder(ctx, {
      sets: [...framing, fire], kerfIn: 0.125,
      materials: [{ id: "framing", sizes: ["2x4", "2x6", "2x8", "2x10", "2x12", "4x4", "6x6"], species: "SAMPLE species", grade: "SAMPLE grade", stockIn, source: SAMPLE }],
      joined: { roles: ["bottom_plate", "top_plate", "rim_joist", "band_joist", "ridge_beam", "girder"], minPieceIn: 48, source: "SAMPLE note: joints as detailed" },
    });
    const nails = (fastener: string) => ({ fastener, edgeIn: 6, fieldIn: 12, edgeDistanceIn: 0.375, source: SAMPLE });
    const sheet = (name: string, thicknessIn: number) => ({ name, thicknessIn, lengthIn: 96, widthIn: 48, source: SAMPLE });
    const spare = { percent: 5, source: "SAMPLE: the builder's allowance" };
    const panels = structural.woodPanels(ctx, { applications: [
      { id: "wall sheathing", sets: [...walls, ...garageWalls], face: "outside", panel: sheet("SAMPLE wall panel", 0.46875), strength: "along", start: "framing", edges: "blocked", nailing: nails("8d SAMPLE"), kerfIn: 0.125, gapIn: 0.125, spare },
      { id: "floor deck", sets: [floor, wingFloor], face: "top", panel: sheet("SAMPLE floor panel", 0.75), strength: "across", staggerIn: 48, start: "framing", edges: "tongue_and_groove", nailing: nails("10d SAMPLE"), kerfIn: 0.125, gapIn: 0.125, spare },
      { id: "roof deck", sets: [roof], face: "top", panel: sheet("SAMPLE roof panel", 0.46875), strength: "across", staggerIn: 48, start: "framing", edges: "clips", nailing: nails("8d SAMPLE"), kerfIn: 0.125, gapIn: 0.125, spare },
    ] });
    const list = structural.woodPurchase(ctx, { framing, lumberOrders: [lumber], panels: [panels], fastening: [
      { id: "ends", joint: "Studs, blocks and rims, at their ends", roles: ["stud", "king_stud", "cripple", "tee_backing", "end_stud", "corner_stud", "pack_stud", "sill", "header", "rim_joist", "band_joist", "blocking", "tail_joist", "trimmer"], fastener: "16d SAMPLE", per: "end", count: 3, source: SAMPLE },
      { id: "jacks", joint: "Jack to king", roles: ["jack_stud"], fastener: "10d SAMPLE", per: "length", everyIn: 12, source: SAMPLE },
      { id: "plates", joint: "Plate to plate and floor", roles: ["top_plate", "bottom_plate"], fastener: "16d SAMPLE", per: "length", everyIn: 16, source: SAMPLE },
      { id: "seats", joint: "Joist or rafter to plate", roles: ["joist", "rafter", "jack_rafter"], fastener: "8d common SAMPLE", per: "seat", count: 3, source: SAMPLE },
      { id: "plies", joint: "Built-up plies", roles: ["ridge_beam", "girder", "valley_rafter"], fastener: "16d SAMPLE", per: "seam", everyIn: 12, rows: 2, source: SAMPLE },
    ], fastenedElsewhere: [{ roles: ["post"], source: "SAMPLE detail 5/S-501" }], fastenerAllowance: spare });
    const priced = { supplier: "SAMPLE Lumber Co.", currency: "USD", source: "SAMPLE price sheet", date: "2026-12-20", kind: "estimate" as const };
    structural.woodPrices(ctx, list, { asOf: "2026-12-26", rows: structural.woodPurchaseOf(ctx, list).lines.filter((l) => l.group === "panels").map((l) => ({ ...priced, item: l.key, unit: "ea" as const, price: 20 })) });
    const buying = () => { const p = structural.woodPurchaseOf(ctx, list); return { complete: p.complete, totals: p.totals, lines: p.lines.length, panels: p.lines.filter((l) => l.group === "panels").map((l) => `${l.key}: buy ${l.buy}`), open: said(p.findings) }; };
    ctx.report("7a. To buy", buying());
    const pieces = structural.woodPieces(ctx, { framing: [...walls, ...garageWalls, floor, wingFloor, roof], draw: { roles: ["rafter", "valley_rafter", "jack_rafter"] } });
    const cutting = () => { const p = structural.woodPiecesOf(ctx, pieces); return { marks: p.pieces.length, pieces: p.pieces.reduce((n, x) => n + x.count, 0), stale: p.stale, open: said(p.findings) }; };
    if (structural.woodPiecesOf(ctx, pieces).complete) structural.issueWoodPieces(ctx, pieces, { revision: "A", date: "2026-12-26", note: "SAMPLE issue" });
    ctx.report("7b. To cut", cutting());

    // 8. How far it has got.
    const house = () => {
      const rows = structural.woodHouseStatus(ctx, { framing }).rows;
      const say = (r: (typeof rows)[number]) => `${r.stage}: ${r.state}${r.state !== "pass" && r.reasons[0] ? `. ${r.reasons[0]}${r.reasons.length > 1 ? ` (and ${r.reasons.length - 1} more)` : ""}` : ""}`;
      return [`framing: ${rows.filter((r) => r.stage === "framing" && r.state === "pass").length} of ${framing.length} sets pass`, ...rows.filter((r) => r.stage !== "framing" || r.state !== "pass").map(say)];
    };
    ctx.report("8. The house", house());

    // 9. Change it, and ask again.
    ctx.edit({ type: "set_opening_size", elementIds: [window], widthMm: 8 * 304.8 });
    const { data } = building.woodTrussData(ctx, gt.type);
    building.setWoodTrussData(ctx, gt.type, {
      ...data, supplier: { ...data.supplier, revision: "B" }, source: "SAMPLE Truss Co. drawing GT1, revision B",
      bearings: data.bearings.map((b) => ({ ...b, ...(b.cases ? { cases: b.cases.map((c) => (c.case === "snow" ? { ...c, verticalN: c.verticalN * 1.2 } : c)) } : {}) })),
    });
    structural.frameRoof(ctx, { ...roofSpec(24), id: roof });
    ctx.report("9. After the change", { footings: down().footings, packDesigns: packDesigns(), toBuy: buying(), toCut: cutting(), house: house() });
    ctx.label(`A whole SAMPLE house, ${framing.length} framing sets. Not for construction.`);
  },
});
