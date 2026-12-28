// SPDX-License-Identifier: Apache-2.0
/**
 * One two-story wood house, from its walls to its lumber list, and what
 * follows when the design changes.
 *
 * 32 ft x 24 ft: 2x6 walls on strip footings, 2x10 joists on the long walls
 * and a girder on posts, a stair hole, and a 6/12 gable roof of 2x8 rafters on
 * a ridge beam.
 *
 * 1. Codes of Record: ASCE 7-22, SDPWS 2021, NDS 2018 and IRC 2021, SAMPLE
 *    ones where the model has none.
 * 2. Frame every wall, the floor and the roof.
 * 3. Check a joist and a rafter by the NDS (structural.designFloorMember,
 *    structural.designRoofMember).
 * 4. Carry the loads to the footings (structural.gravityTransfer), then the
 *    wind and seismic forces (structural.lateralSystem, by SDPWS): one lower
 *    wall perforated, one upper wall with force transfer round its window.
 * 5. Connectors, fire blocking, and the services that cut the framing.
 * 6. The lumber list for the whole house (structural.woodCutList).
 * 7. Change the design and read again: a wider patio door; a 100 psf floor;
 *    2x12 joists, which no longer fit on the walls; 2x10s at 12 in. instead.
 *    Each answer follows the model.
 *
 * Every load, capacity, design value and product is a SAMPLE number.
 *
 * Run it: `npm run example -- residential-wood-house`.
 */
import { building, defineScript, routes, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const [X0, Y0] = [1700 * 12, -420 * 12];
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const [W, D, T] = [384, 288, 2.75];
/** Level 2 (10 ft) less the 3/4 in. deck and a 2x10. */
const L1_WALL = 110;
const L2_WALL = 96;
/** 2x8 at 6/12: the rafters' bottom is 2 in. below the walls' top at their outer face, 12 in. in from the eave. */
const ROOF_BASE = L2_WALL + 7.25 * Math.sqrt(1.25) - 2 - 6;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const RECORDS = [["asce7", "ASCE 7", "2022", "ASCE 7-22"], ["sdpws", "SDPWS", "2021", "SDPWS 2021"], ["nds", "NDS", "2018", "NDS 2018"], ["irc", "IRC", "2021", "IRC 2021"]] as const;
/** Not a real species or grade. */
const VALUES = {
  material: "sawn_lumber", fb_psi: 900, fv_psi: 180, fc_perp_psi: 625, e_psi: 1_600_000, emin_psi: 580_000, design_value_source: "SAMPLE numbers, not a real species or grade",
  repetitive_member: true, compression_edge: "continuously_braced", live_deflection_limit: 360, total_deflection_limit: 240,
} as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "ceiling", "architecture.roof", "architecture.stair", "beam", "column", "component", "part", "determination", "struct.wood_design_record", "run_segment", "system"] },
  parameters: {},
  notes: { publicNote: "Build a two-story 32 ft x 24 ft wood house and take it from framing through member checks, gravity and lateral loads, connectors, fire blocking and services to one lumber list, on SAMPLE values; then change it and read again." },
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

    // 2. The house and its framing.
    const l1 = building.level(ctx, { name: "WH Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "WH Level 2", elevation: ft(10) });
    const story = (level: string, height: number) => {
      const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(height) });
      return { south: wall([T, T], [W - T, T]), north: wall([T, D - T], [W - T, D - T]), west: wall([T, T], [T, D - T]), east: wall([W - T, T], [W - T, D - T]) };
    };
    const lower = story(l1, L1_WALL);
    const upper = story(l2, L2_WALL);
    building.door(ctx, { wall: lower.south, along: ft(14), width: inch(36), height: inch(80) });
    building.window(ctx, { wall: lower.south, along: ft(24), width: inch(48), height: inch(48), sill: inch(36) });
    const patio = building.wallOpening(ctx, { wall: lower.north, along: ft(16), width: ft(6), height: inch(80), sill: ft(0) });
    for (const x of [8, 24]) building.window(ctx, { wall: upper.south, along: ft(x), width: inch(48), height: inch(48), sill: inch(30) });
    building.window(ctx, { wall: upper.north, along: ft(8), width: inch(48), height: inch(48), sill: inch(30) });
    const footing = (cx: number, cy: number, w: number, d: number, thick: number, mark: string) => building.footing(ctx, { level: l1, at: at(cx, cy), width: inch(w), depth: inch(d), thickness: inch(thick), mark });
    footing(W / 2, T, W + 24, 24, 10, "F1");
    footing(W / 2, D - T, W + 24, 24, 10, "F2");
    footing(T, D / 2, 24, D - 24, 10, "F3");
    footing(W - T, D / 2, 24, D - 24, 10, "F4");
    [96, 192, 288].forEach((x, i) => footing(x, D / 2, 30, 30, 12, `P${i + 1}`));
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(W, 0), at(W, D), at(0, D)], holes: [[at(192, 36), at(240, 36), at(240, 120), at(192, 120)]] });
    const roof = building.roof(ctx, { level: l2, points: [at(0, -12), at(W, -12), at(W, D + 12), at(0, D + 12)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(ROOF_BASE) });

    const wallSets = [...Object.values(lower), ...Object.values(upper)].map((wall) => structural.frameWall(ctx, { wall, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 }));
    let spacingIn = 16;
    const floorSpec = (joistSize: string) => ({
      floor: deck, joistSize, spacing: inch(spacingIn), direction: 90, supports: [lower.south, lower.north], headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true,
      girders: [{ id: "G1", through: at(W / 2, D / 2), size: joistSize === "2x12" ? "3-2x12" : "3-2x10", posts: [ft(0), ft(8), ft(16), ft(24), ft(32)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }],
    });
    const floorSet = structural.frameFloor(ctx, floorSpec("2x10"));
    const roofSet = structural.frameRoof(ctx, {
      roof, rafterSize: "2x8", spacing: inch(16), supports: [upper.south, upper.north],
      ridge: { kind: "beam", size: "3-2x12", posts: [inch(T), ft(8), ft(16), ft(24), inch(W - T)], postSize: "6x6", postBase: ft(10) },
    });
    const framing = () => ({
      walls: wallSets.map((id) => structural.wallFraming(ctx, id)).map((w) => `${w.members.length} members${w.complete ? "" : " INCOMPLETE"}`),
      floor: structural.floorFraming(ctx, floorSet).findings.map((f) => `${f.severity}: ${f.message}`), roof: structural.roofFraming(ctx, roofSet).findings.map((f) => `${f.severity}: ${f.message}`),
    });
    ctx.report("2. Framing", framing());

    // 3. A joist and a rafter by the NDS.
    const joist = (livePsf = 40) => {
      const key = structural.floorFraming(ctx, floorSet).members.find((m) => m.role === "joist")?.key ?? "";
      const size = structural.floorFraming(ctx, floorSet).members.find((m) => m.key === key)?.size;
      const tributary = spacingIn / 12;
      const r = structural.designFloorMember(ctx, { framing: floorSet, member: key, ...VALUES, size_factor: size === "2x12" ? 1 : 1.1, dead_plf: 10 * tributary, live_plf: livePsf * tributary, load_source: `SAMPLE: 10 psf dead and ${livePsf} psf live on ${spacingIn} in.` });
      return `${key} ${size}: ${r.status}, ${r.maxUtilisation === null ? "no ratio" : `${Math.round(r.maxUtilisation * 100)}%`} (${r.governing})`;
    };
    ctx.report("3. Joist check", joist());

    // 4. Loads down, then sideways.
    const loads = (live: number) => ({
      framing: [floorSet, roofSet], floorLoads: { dead: { psf: 10, source: "SAMPLE dead load takeoff" }, live: { psf: live, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } },
      roofLoads: { dead: { psf: 15, source: "SAMPLE dead load takeoff" }, roofLive: { psf: 20, source: "SAMPLE: ASCE 7-22 Table 4.3-1" }, snow: { psf: 25, source: "SAMPLE snow load" } },
    });
    const transfer = structural.gravityTransfer(ctx, loads(40));
    const lbf = (m: { readonly value: number }) => Math.round(m.value / 4.4482216);
    const down = () => {
      const p = structural.gravityTransferOf(ctx, transfer);
      return { complete: p.complete, footings: p.foundations.map((f) => `${f.id}: D ${lbf(f.reaction.dead)}, L ${lbf(f.reaction.floorLive)}, S ${lbf(f.reaction.snow)} lb`), residual: lbf(p.equilibrium.residual.dead), findings: p.findings.map((f) => `${f.severity}: ${f.message}`) };
    };
    ctx.report("4a. Gravity", down());

    const chord = { areaIn2: 16.5, ePsi: 1_400_000, source: "SAMPLE: two 2x6 end studs" };
    const g = { value: 0.42, source: "SAMPLE: SPF, G as stated" };
    const vn = { plf: 600, ga: 9, source: "SAMPLE vn and Ga, to be read from SDPWS-2021 Table 4.2C" };
    const force = (lb: number) => ({ lb, source: "SAMPLE story force" });
    const diaphragm = (id: string, wx: number, wy: number, thicknessIn: number, size: "8d common" | "10d common") => ({
      id, distribution: "flexible" as const, forces: { x: { wind: force(wx), seismic: force(1200) }, y: { wind: force(wy), seismic: force(1200) } }, chordCapacity: { lb: 3000, source: SAMPLE }, collectorCapacity: { lb: 3000, source: SAMPLE },
      sdpws: { panel: "WSP sheathing" as const, thicknessIn, nail: { size, edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 16, g, nominal: { x: vn, y: vn }, chord, splices: [] },
    });
    const line = (id: string, direction: "x" | "y", supports: string, wall: string, method?: "perforated" | "ftao") => ({ id, direction, supports, walls: [{ wall, type: "SW1", ...(method ? { method } : {}) }] });
    const system = structural.lateralSystem(ctx, {
      basis: { basis: "asd", source: "SAMPLE: ASD level forces (0.6W, 0.7E)" },
      diaphragms: [diaphragm(roof, 2000, 2600, 15 / 32, "8d common"), { ...diaphragm(deck, 2200, 2800, 23 / 32, "10d common"), openingTie: { lb: 1200, source: "SAMPLE strap along the stair hole" } }],
      lines: [
        line("RA", "x", roof, upper.south), line("RB", "x", roof, upper.north, "ftao"), line("R1", "y", roof, upper.west), line("R2", "y", roof, upper.east),
        line("FA", "x", deck, lower.south), line("FB", "x", deck, lower.north, "perforated"), line("F1", "y", deck, lower.west), line("F2", "y", deck, lower.east),
      ],
      wallTypes: { SW1: {
        sdpws: {
          panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g,
          nominal: { plf: 700, source: "SAMPLE vn, to be read from SDPWS-2021 Table 4.3A" }, ga: { kipsPerIn: 12, source: "SAMPLE Ga, to be read from SDPWS-2021 Table 4.3A" }, chord, anchorSlip: { in: 0.1, source: SAMPLE },
        },
        holdDown: { lb: 4500, source: "SAMPLE: the HD5 of the connector library" }, sillAnchorage: { plf: 500, source: SAMPLE }, plateUplift: { plf: 500, source: SAMPLE }, openingStrap: { lb: 2500, source: SAMPLE }, wallDead: { psf: 12, source: SAMPLE },
      } },
      options: { deadFactor: { factor: 0.6, source: "SAMPLE: 0.6D" }, holdDownOffsetIn: { in: 3, source: SAMPLE }, seismicDesignCategory: { sdc: "B", source: SAMPLE }, drift: { wind: { maxRatio: 0.0025, source: "SAMPLE: H/400" } } },
    });
    const sideways = () => {
      const r = structural.lateralSystemOf(ctx, system);
      const count = (s: string) => r.capacity.filter((c) => c.status === s).length;
      return {
        record: r.sdpws?.text, checks: `${count("ok")} pass, ${count("over")} over, ${count("refused")} refused`,
        patioWall: r.capacity.filter((c) => c.at.startsWith("FB-") && c.check === "unit_shear").map((c) => `${c.kind}: ${c.demand} / ${c.capacity} ${c.unit}, ${c.how ?? ""}`),
        notDone: r.findings.filter((f) => f.severity !== "info").map((f) => `${f.severity}: ${f.message}`),
      };
    };
    ctx.report("4b. Lateral, by SDPWS", sideways());

    // 5. Connectors, fire blocking and services.
    const engineers = { origin: "engineer", basis: "asd", source: "SAMPLE generic connector, values not from any product" } as const;
    const hanger = (model: string, lb: number, width: [number, number]) => ({ ...engineers, model, use: ["joist_hanger" as const], capacities: [{ direction: "down" as const, lb, duration: 1 }], fasteners: [{ into: "header", type: "10d common", count: 10 }], fits: { width, depth: [7.25, 11.25] as [number, number] }, limits: { slopeDeg: 30 } });
    const library = {
      "HU-2": hanger("SAMPLE 2-ply hanger", 1800, [3, 3.13]), "HU-1": hanger("SAMPLE 1-ply hanger", 900, [1.5, 1.6]),
      HD5: { ...engineers, model: "SAMPLE hold-down", use: ["hold_down" as const], capacities: [{ direction: "up" as const, lb: 4500, duration: 1.6 }], fasteners: [{ into: "post", type: "1/4 x 2-1/2 screw", count: 14 }] },
    };
    const scope = { gravityTransfer: transfer, lateralSystem: system, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } };
    const connectors = structural.connectors(ctx, { scope, library, connections: [] });
    const hung = structural.connectorPoints(ctx, connectors, { hung: true });
    const groups = [...new Set(hung.map((p) => `${p.in}|${p.widthIn}|${p.end}`))].map((k) => hung.filter((p) => `${p.in}|${p.widthIn}|${p.end}` === k));
    structural.connectors(ctx, { id: connectors, scope, library, connections: [
      ...groups.flatMap((ps, i) => { const [first] = ps; return first ? [{ id: `H${i + 1}`, at: { framing: first.in, members: ps.map((p) => p.key), end: first.end === "a" ? "a" as const : "b" as const } }] : []; }),
      { id: "HD1", at: { lateral: system, chords: structural.connectorPoints(ctx, connectors, { kind: "chord" }).filter((p) => p.demands.length).map((p) => p.key) }, anchorage: { basis: "asd", up: 5000, source: "SAMPLE anchorage calculation" } },
    ] });
    for (const c of structural.connectorsOf(ctx, connectors).connections) {
      const first = structural.connectorOptions(ctx, connectors, c.id).find((o) => o.fits);
      if (first) structural.chooseConnector(ctx, connectors, { connection: c.id, product: first.productId });
    }
    const hardware = () => structural.connectorsOf(ctx, connectors).connections.map((c) => `${c.id}: ${c.model ?? "none"}, ${c.places.length} places, ${c.status}, ${c.choice}`);
    ctx.report("5a. Connectors", hardware());

    const fire = structural.fireBlocking(ctx, { framing: [...wallSets, floorSet, roofSet], dwelling: { kind: "one_family", source: SAMPLE }, material: { kind: "lumber_2x", source: "SAMPLE: IRC R302.11.1 item 1" }, amendments: { text: "none", source: "SAMPLE: local ordinance" } });
    const blocking = structural.fireBlockingOf(ctx, fire);
    ctx.report("5b. Fire blocking", { complete: blocking.complete, places: blocking.places.length, open: blocking.places.filter((p) => p.status !== "met").map((p) => p.text) });

    const joistMiddle = inch(120 - 0.75 - 9.25 / 2);
    const run = (name: string, size: Parameters<typeof routes.along>[1]["size"], domain: "pipe" | "duct", kind: string, height: ReturnType<typeof inch>, a: [number, number], b: [number, number]) =>
      routes.along(ctx, { level: l1, domain, size, system: { id: ctx.id(`system-${name}`), kind, name }, height, points: [{ ...at(...a), height }, { ...at(...b), height }] } as Parameters<typeof routes.along>[1]);
    run("WH-DCW", routes.pipe(inch(1), "copper"), "pipe", "domestic_cold_water", inch(40), [50, D - T], [130, D - T]);
    run("WH-SAN", routes.pipe(inch(4), "pvc"), "pipe", "sanitary", inch(20), [260, D - T], [340, D - T]);
    run("WH-SA", routes.round(inch(8)), "duct", "supply_air", joistMiddle, [204, 230], [330, 230]);
    const cuts = () => [...wallSets, floorSet, roofSet].flatMap((set) => structural.framingCuts(ctx, set)).map((c) => `${c.system}: ${c.status}, ${c.cuts.length} members. ${c.cuts[0]?.why ?? ""} (IRC ${c.cuts[0]?.clause ?? ""}). ${c.options.map((o) => `${o.owner}: ${o.text}`).join("; ")}`);
    ctx.report("5c. Services through the framing", cuts());

    // 6. The lumber list.
    const lumber = () => {
      const l = structural.woodCutList(ctx, { framing: [fire] });
      return { pieces: l.pieces, boardFeet: l.boardFeet, leftOver: `${Math.round(l.leftOver * 100)}%`, stock: l.stock.map((s) => `${s.count} x ${s.size} x ${Math.round(s.length.value / 0.3048)} ft`), spliceOrOrder: l.tooLong.map((c) => `${c.count} x ${c.size} at ${Math.round((c.length.value / 0.3048) * 100) / 100} ft`), notes: l.notes };
    };
    ctx.report("6. Lumber list", lumber());

    // 7. Change the design; read the same things again.
    ctx.edit({ type: "set_opening_size", elementIds: [patio], widthMm: 9 * 304.8 });
    ctx.report("7a. A 9 ft patio door", { lateral: sideways().patioWall, lumber: lumber().boardFeet });
    structural.gravityTransfer(ctx, { ...loads(100), id: transfer });
    ctx.report("7b. A 100 psf floor", { joist: joist(100), connectors: hardware(), footings: down().footings });
    structural.frameFloor(ctx, { ...floorSpec("2x12"), id: floorSet });
    ctx.report("7c. 2x12 joists on walls cut for 2x10s", { floor: framing().floor, lumber: lumber().notes });
    spacingIn = 12;
    structural.frameFloor(ctx, { ...floorSpec("2x10"), id: floorSet });
    ctx.report("7d. 2x10 joists at 12 in. instead", { joist: joist(100), floor: framing().floor, connectors: hardware(), lumber: lumber() });
    ctx.label("A two-story wood house from framing to lumber list. SAMPLE values, not for construction.");
  },
});
