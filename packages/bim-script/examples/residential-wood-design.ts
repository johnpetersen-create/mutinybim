// SPDX-License-Identifier: Apache-2.0
/**
 * Shear walls by SDPWS 2021, wood connectors and fire blocking in one small
 * house, each under its own Code of Record.
 *
 * A 24 ft x 16 ft house: 2x6 walls on strip footings, a framed second floor
 * (2x10 joists on the long walls, a stair hole with hung headers) and, beside
 * the hole, a stair hall wall framed in one height past the floor.
 *
 * 1. Records: ASCE 7-22, SDPWS 2021, IRC 2021, NDS 2018 and
 *    ACI 318-19, SAMPLE ones where the model
 *    has none. Without them nothing below is worked out.
 * 2. Shear walls and the floor diaphragm (structural.lateralSystem with
 *    sdpws): the engineer states each assembly and its nominal unit shear
 *    with the table it is read from; the capacity, aspect ratio, deflection
 *    and drift follow from SDPWS.
 * 3. Connectors (structural.connectors): a library of the engineer's own
 *    SAMPLE products, the places that need one (structural.connectorPoints),
 *    the products that pass (structural.connectorOptions), and an explicit
 *    choice (structural.chooseConnector). The wood at the hold-downs is
 *    checked beside the product (structural.connectionMember), and the anchors
 *    in the footing under them (structural.connectorAnchorage). Then a heavier
 *    floor load makes the choices stale.
 * 4. Fire blocking (structural.fireBlocking): the stair hall wall needs
 *    blocks at the ceiling and floor levels; the other walls' plates close
 *    theirs. The blocks are saved as parts.
 *
 * Every load, capacity and product is a SAMPLE number, not anyone's rating.
 *
 * Run it: `npm run example -- residential-wood-design`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1500 * 12;
const Y0 = -420 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const W = 288;
const D = 192;
const T = 2.75;
/** Level 2 less the 3/4 in. deck and a 2x10. */
const L1_WALL = 108 - 10;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const HF = {
  family: "sawn_lumber", id: "sample-post", species: "SAMPLE species", grade: "SAMPLE grade", fb_psi: 850, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 405, e_psi: 1_300_000, emin_psi: 470_000,
  size_factors: { "2x6": { fb: 1.3, fc: 1.1 } }, source: { document: SAMPLE, edition: "sample", table: "sample" },
} as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "ceiling", "architecture.roof", "architecture.stair", "beam", "column", "component", "part", "determination"] },
  parameters: {},
  notes: { publicNote: "Build a small two-level wood house and design its shear walls by SDPWS 2021, choose SAMPLE connectors for its hung headers and hold-downs, and fire block its stair hall wall by IRC 2021." },
  run(ctx) {
    // 1. Codes of Record. Only a model without one gets a SAMPLE.
    for (const [key, instrument, edition, name] of [["asce7", "ASCE 7", "2022", "ASCE 7-22"], ["sdpws", "SDPWS", "2021", "SDPWS 2021"], ["irc", "IRC", "2021", "IRC 2021"], ["nds", "NDS", "2018", "NDS 2018"], ["aci318", "ACI 318", "2019", "ACI 318-19"]] as const) {
      const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === `code_of_record.structural.${key}`);
      if (!has) ctx.edit({
        type: "record_determination", determinationId: `det-code-structural-${key}-sample`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record: ${name} (SAMPLE)`, value: name,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-25T00:00:00Z", edition, confidence: "low",
      });
    }

    const l1 = building.level(ctx, { name: "WD Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "WD Level 2", elevation: ft(9) });
    const wall = (from: [number, number], to: [number, number], heightIn: number) => building.wall(ctx, { level: l1, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(heightIn) });
    const south = wall([T, T], [W - T, T], L1_WALL);
    const north = wall([T, D - T], [W - T, D - T], L1_WALL);
    const west = wall([T, T], [T, D - T], L1_WALL);
    const east = wall([W - T, T], [W - T, D - T], L1_WALL);
    building.door(ctx, { wall: south, along: ft(10), width: inch(36), height: inch(80) });
    // The stair hall wall stands in the stair hole, on its west edge, and runs on up to the storey above.
    const hall = wall([192 + T, 30], [192 + T, 84], 204);
    const strip = (cx: number, cy: number, w: number, d: number, mark: string) => building.footing(ctx, { level: l1, at: at(cx, cy), width: inch(w), depth: inch(d), thickness: inch(10), mark });
    strip(W / 2, T, W + 24, 24, "F1");
    strip(W / 2, D - T, W + 24, 24, "F2");
    strip(T, D / 2, 24, D - 24, "F3");
    strip(W - T, D / 2, 24, D - 24, "F4");
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(W, 0), at(W, D), at(0, D)], holes: [[at(192, 30), at(240, 30), at(240, 84), at(192, 84)]] });

    const wood = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, headerSize: "2-2x10", jacksPerSide: 1 } as const;
    const wallSets = [south, north, west, east].map((w) => structural.frameWall(ctx, { wall: w, ...wood, bearing: "bearing" }));
    const hallSet = structural.frameWall(ctx, { wall: hall, ...wood, bearing: "non_bearing" });
    const floorSet = structural.frameFloor(ctx, {
      floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [south, north], headerPlies: 2, trimmerPlies: 2,
    });

    // 2. Shear walls and the diaphragm by SDPWS 2021. ASD forces, SAMPLE.
    const chord = { areaIn2: 16.5, ePsi: 1_400_000, source: "SAMPLE: two 2x6 end studs" };
    const force = (lb: number) => ({ lb, source: "SAMPLE story force" });
    const line = (id: string, direction: "x" | "y", w: string) => ({ id, direction, supports: deck, walls: [{ wall: w, type: "SW1" }] });
    const system = structural.lateralSystem(ctx, {
      basis: { basis: "asd", source: "SAMPLE: ASD level forces (0.6W, 0.7E)" },
      diaphragms: [{
        id: deck, distribution: "flexible", forces: { x: { wind: force(4200), seismic: force(2600) }, y: { wind: force(5200), seismic: force(2600) } },
        chordCapacity: { lb: 3000, source: SAMPLE },
        sdpws: {
          panel: "WSP sheathing", thicknessIn: 23 / 32, nail: { size: "10d common", edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 16, g: { value: 0.42, source: "SAMPLE: SPF, NDS Table 12.3.3A" },
          nominal: { x: { plf: 600, ga: 9, source: "SAMPLE vn and Ga, to be read from SDPWS-2021 Table 4.2C" }, y: { plf: 600, ga: 9, source: "SAMPLE vn and Ga, to be read from SDPWS-2021 Table 4.2C" } }, chord, splices: [],
        },
      }],
      lines: [line("A", "x", south), line("B", "x", north), line("1", "y", west), line("2", "y", east)],
      wallTypes: { SW1: {
        sdpws: {
          panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g: { value: 0.42, source: "SAMPLE: SPF, NDS Table 12.3.3A" },
          nominal: { plf: 700, source: "SAMPLE vn, to be read from SDPWS-2021 Table 4.3A" }, ga: { kipsPerIn: 12, source: "SAMPLE Ga, to be read from SDPWS-2021 Table 4.3A" }, chord, anchorSlip: { in: 0.1, source: SAMPLE },
        },
        holdDown: { lb: 4000, source: "SAMPLE: the HD5 of the connector library below" },
        wallDead: { psf: 12, source: SAMPLE },
      } },
      options: { deadFactor: { factor: 0.6, source: "SAMPLE: 0.6D" }, holdDownOffsetIn: { in: 3, source: SAMPLE }, seismicDesignCategory: { sdc: "B", source: SAMPLE }, drift: { wind: { maxRatio: 0.0025, source: "SAMPLE: H/400" } } },
    });
    const lateral = structural.lateralSystemOf(ctx, system);
    ctx.report("2. Shear walls and diaphragm by SDPWS", {
      record: lateral.sdpws?.text,
      checks: lateral.capacity.filter((c) => c.capacity !== null).map((c) => `${c.check} ${c.at} ${c.kind}: ${c.demand} / ${c.capacity} ${c.unit} = ${c.ratio} ${c.status}`),
      how: [...new Set(lateral.capacity.flatMap((c) => (c.how ? [c.how] : [])))],
      findings: lateral.findings.filter((f) => f.severity !== "info").map((f) => `${f.severity}: ${f.message}`),
    });

    // 3. Connectors. The demands are the gravity path's reactions and the chords' uplift.
    const loads = (live: number) => ({ dead: { psf: 10, source: "SAMPLE dead load takeoff" }, live: { psf: live, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } });
    const transfer = structural.gravityTransfer(ctx, { framing: [floorSet], floorLoads: loads(40) });
    const scope = { gravityTransfer: transfer, lateralSystem: system, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } };
    const engineers = { origin: "engineer", basis: "asd", source: "SAMPLE generic connector, values not from any product" } as const;
    const library = {
      "HU210-2": { ...engineers, model: "SAMPLE 2-ply hanger", use: ["joist_hanger" as const], capacities: [{ direction: "down" as const, lb: 1200, duration: 1 }], fasteners: [{ into: "header", type: "16d common", count: 14 }, { into: "joist", type: "16d common", count: 6 }], fits: { width: [3, 3.13] as [number, number], depth: [9.25, 11.25] as [number, number] }, drawn: [2.5, 3.13, 8.5] as [number, number, number] },
      "HU210": { ...engineers, model: "SAMPLE 1-ply hanger", use: ["joist_hanger" as const], capacities: [{ direction: "down" as const, lb: 700, duration: 1 }], fasteners: [{ into: "header", type: "10d common", count: 8 }, { into: "joist", type: "10d x 1-1/2", count: 4 }], fits: { width: [1.5, 1.6] as [number, number], depth: [7.25, 9.25] as [number, number] }, drawn: [2, 1.6, 7] as [number, number, number] },
      "HD5": { ...engineers, model: "SAMPLE hold-down", use: ["hold_down" as const], capacities: [{ direction: "up" as const, lb: 4000, duration: 1.6 }], fasteners: [{ into: "post", type: "1/4 x 2-1/2 screw", count: 14 }], drawn: [3, 2.5, 14] as [number, number, number] },
    };
    const set = structural.connectors(ctx, { scope, library, connections: [] });
    const hung = structural.connectorPoints(ctx, set, { hung: true });
    const headers = [...new Set(hung.filter((p) => p.widthIn === 3).map((p) => p.key))];
    const tails = hung.filter((p) => p.widthIn === 1.5);
    const lifting = structural.connectorPoints(ctx, set, { kind: "chord" }).filter((p) => p.demands.length);
    structural.connectors(ctx, { id: set, scope, library, connections: [
      { id: "H1", at: { framing: floorSet, members: headers, end: "both" } },
      ...(["a", "b"] as const).flatMap((end) => { const members = tails.filter((p) => p.end === end).map((p) => p.key); return members.length ? [{ id: `H2${end}`, at: { framing: floorSet, members, end } }] : []; }),
      { id: "HD1", at: { lateral: system, chords: lifting.map((p) => p.key) } },
    ] });
    // The anchors under them. The lateral forces are ASD and ACI 318 wants strength level, so those loads are stated.
    const concrete = { fc_psi: 3000, lambda: 1, cracked: true, thickness_in: 24, cover_in: 1.5, aggregate_in: 0.75, source: "SAMPLE: concrete notes" };
    const rod = { type: "cast_in_headed", diameter_in: 0.625, stress_area_in2: 0.226, bearing_area_in2: 0.671, fya_psi: 36_000, futa_psi: 58_000, ductile: true, torqued: false, source: "SAMPLE rod" } as const;
    const seismic = { sdc: "B", source: SAMPLE } as const;
    const up = Math.max(...lifting.flatMap((p) => p.demands.map((d) => d.lb)));
    const anchors = [
      structural.connectorAnchorage(ctx, set, {
        id: "AB1", at: { connection: "HD1" }, demands: [{ name: "0.9D + 1.0W", kind: "wind", tension_lb: Math.ceil(up / 0.6), source: "SAMPLE: wind uplift at strength level, stated" }],
        anchorage: { concrete: { ...concrete, edges_in: { along: [12, 120], across: [12, 12] } }, anchors: { ...rod, embedment_in: 10, in_shear: 1 }, seismic, concentric: true },
      }),
      structural.connectorAnchorage(ctx, set, {
        id: "AB2", at: { sill: lateral.segments.filter((x) => x.counted).slice(0, 1).map((x) => x.id) }, demands: [{ name: "1.0W", kind: "wind", along_lb: 3600, source: "SAMPLE: wall shear at strength level, stated" }],
        anchorage: { concrete: { ...concrete, edges_in: { along: [12, 12], across: [12, 12] } }, anchors: { ...rod, embedment_in: 7, along: { count: 3, spacing_in: 32 }, in_shear: 3 }, seismic, concentric: true },
      }),
    ];
    const tried = structural.connectorsOf(ctx, set).connections.map((c) => {
      const options = structural.connectorOptions(ctx, set, c.id);
      const first = options.find((o) => o.fits);
      if (first) structural.chooseConnector(ctx, set, { connection: c.id, product: first.productId });
      return `${c.id}, ${c.places.length} places: ${options.map((o) => (o.fits ? `${o.productId} passes at ${Math.round((o.worst ?? 0) * 100) / 100}` : `${o.productId} no: ${o.why[0] ?? ""}`)).join("; ")}`;
    });
    // The wood at the hold-down: two 2x6 with three 5/8 in. bolts. The loads and the hold-down's own capacity are the set's.
    const post = structural.connectionMember(ctx, set, { connection: "HD1", direction: "up", member: {
      values: HF, nominal: "2x6", plies: 2, across_grain: "none",
      tension: { ft_psi: 680, ft_source: SAMPLE, hole_in: 0.6875, rows: [3], spacing_in_row_in: 3, end_distance_in: 7, goes_through: true, off_center: { checked_in: "SAMPLE: end post design" } },
    } });
    const chosen = structural.connectorsOf(ctx, set);
    // What a choice was made for is remembered: a heavier floor makes it stale, and putting the load back makes it current.
    structural.gravityTransfer(ctx, { id: transfer, framing: [floorSet], floorLoads: loads(100) });
    const heavier = structural.connectorsOf(ctx, set).connections.map((c) => `${c.id}: ${c.choice}, ${c.status}`);
    structural.gravityTransfer(ctx, { id: transfer, framing: [floorSet], floorLoads: loads(40) });
    ctx.report("3. Connectors", { tried, anchors: anchors.map((a) => a && `${a.id}: ${a.status}, ${a.governing} at ${a.worst}${a.open.length ? `; ${a.open.join(" ")}` : ""}`), holdDownPost: post && { product: post.fastenerRatio, wood: post.memberRatio, worse: post.governs, connection: chosen.connections.find((c) => c.id === "HD1")?.overall }, complete: chosen.complete, chosen: chosen.connections.map((c) => `${c.id}: ${c.model}, ${c.status} at ${c.worst}, ${c.choice}`), atA100PsfFloor: heavier, findings: chosen.findings.map((f) => `${f.severity}: ${f.message}`) });

    // 4. Fire blocking.
    const fire = structural.fireBlocking(ctx, {
      framing: [...wallSets, hallSet, floorSet], dwelling: { kind: "one_family", source: SAMPLE }, material: { kind: "lumber_2x", source: "SAMPLE: IRC R302.11.1 item 1" },
      amendments: { text: "none", source: "SAMPLE: local ordinance" },
    });
    const blocking = structural.fireBlockingOf(ctx, fire);
    const parts = blocking.blocks.length ? structural.saveFireBlocking(ctx, fire) : [];
    ctx.report("4. Fire blocking", { record: blocking.codeOfRecord.text, places: blocking.places.map((p) => `${p.status} (${p.section}): ${p.text}`), cutList: blocking.cutList.map((c) => `${c.count} x ${c.size} at ${Math.round(units.in_(c.length, "in") * 100) / 100} in.`), saved: parts.length, findings: blocking.findings.map((f) => `${f.severity}: ${f.message}`) });
    ctx.label(`Wood design: ${chosen.connections.length} connections, ${parts.length} fire blocks. SAMPLE values, not for construction.`);
  },
});
