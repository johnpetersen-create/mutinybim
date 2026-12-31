// SPDX-License-Identifier: Apache-2.0
/**
 * Supplier trusses to footings: stud packs, posts, jambs and a girder designed
 * under the load that really reaches them, wind uplift included.
 *
 * A 24 ft x 24 ft two-story wood house. Trusses at 24 in. and one two-ply
 * girder truss stand on the long upper walls. The second floor is 2x10 joists
 * on the long lower walls and a 3-2x10 girder at mid-depth, on a post in the
 * middle and on the end walls.
 *
 * 1. Codes of Record: NDS 2024 and ASCE 7-22 (SAMPLE), when the model has none.
 * 2. Build and frame it. The trusses carry their supplier's reactions, one load
 *    case at a time: dead, roof live, snow, wind down and wind up
 *    (building.woodTruss, bearings[].cases).
 * 3. Carry it down (structural.gravityTransfer), with the upper walls' own
 *    weight as added line loads. Down is positive; the wind that lifts stays
 *    negative all the way to the footings.
 * 4. The girder truss and the floor girder land on walls: propose a stud pack
 *    under each (structural.proposeStudPacks), put them in
 *    (structural.setStudPacks), and read the path again.
 * 5. Design members under their own loads (structural.designPathMember): the
 *    packs, a common stud and a king with wind on the wall, jacks, the post and
 *    the floor girder. Save them.
 * 6. The supplier revises the girder truss: every design on its path is stale.
 *
 * Every load, reaction and design value is a SAMPLE number, not a real
 * product, species or grade. Not for construction.
 *
 * Run it: `npm run example -- residential-wood-load-path`.
 */
import { building, defineScript, structural, units, type ScriptContext } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const lbf = (n: number) => units.of("force", n, "lbf");
// Away from the Showcase and the other examples.
const X0 = 1100 * 12;
const Y0 = -640 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const W = 288;
/** The lower walls' tops are the joists' underside: 10 ft less the 3/4 in. deck and the 9-1/4 in. 2x10. */
const L1_WALL = 110;
const L2_WALL = 96;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const RECORDS = [["asce7", "ASCE 7", "2022", "ASCE 7-22"], ["nds", "NDS", "2024", "NDS 2024"]] as const;
/** Not a real species or grade. */
const STUD_VALUES = {
  id: "SAMPLE stud", family: "sawn_lumber", species: "SAMPLE species", grade: "SAMPLE grade", fb_psi: 1000, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000,
  size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x10": { fb: 1.1, fc: 1 }, "4x4": { fb: 1.5, fc: 1.15 } }, source: { document: "SAMPLE numbers, not a real species or grade", edition: "none", table: "none" },
};
const NAILED = { kind: "nailed", nail_diameter_in: 0.148, nail_length_in: 3, rows: 2, spacing_in: 8, end_distance_in: 3, edge_distance_in: 1.5, row_spacing_in: 2.5, alternate_faces: true };
const PLATE = { fc_perp_psi: 500, source: "SAMPLE plate", clear_of_end: true };
/** What the engineer states for every stud, jack, king and pack in a sheathed wall. */
const WALL_COLUMN = {
  method: "ASD", values: STUD_VALUES, ke: 1, weak_axis: "braced_by_sheathing", eccentricity_in: { strong: 0, weak: 0 }, compression_edge: "continuously_braced", ft_psi: 700,
  bears_on: { top: "designed_elsewhere", bottom: PLATE }, side_deflection: { limit: 240, wind_share: 0.42, source: "SAMPLE: the wall finish" },
};

const reactions = (dead: number, live: number, snow: number, down: number, up: number) => [
  { case: "dead" as const, vertical: lbf(dead) }, { case: "roof_live" as const, vertical: lbf(live) }, { case: "snow" as const, vertical: lbf(snow) },
  { case: "wind_down" as const, vertical: lbf(down) }, { case: "wind_up" as const, vertical: lbf(up) },
];

function trussType(ctx: ScriptContext, mark: string, plies: number, r: ReturnType<typeof reactions>, revision: string) {
  return building.woodTruss(ctx, {
    mark, plies, configuration: "fink", span: inch(W), pitch: 6, heel: inch(9), overhang: inch(12), ...(plies === 1 ? { spacing: inch(24) } : {}),
    lumber: { topChord: { size: "2x6", grade: "SAMPLE" }, bottomChord: { size: "2x6", grade: "SAMPLE" }, webs: { size: "2x4", grade: "SAMPLE" } },
    bearings: [{ from: inch(0), width: inch(5.5), cases: r }, { from: inch(W - 5.5), width: inch(5.5), cases: r }],
    supplier: { name: "SAMPLE Truss Co.", job: "LP-1", drawing: mark, revision }, source: `SAMPLE Truss Co. drawing ${mark}, revision ${revision}`,
  });
}

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "architecture.roof", "beam", "column", "component", "part", "part_type", "determination", "struct.wood_design_record"] },
  parameters: {},
  notes: { publicNote: "Build a two-story wood house under SAMPLE supplier trusses, carry their reactions and the floor to the footings, put stud packs under the concentrated loads, design members from the path to SAMPLE values, then revise a truss." },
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
    const l1 = building.level(ctx, { name: "LP Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "LP Level 2", elevation: ft(10) });
    const story = (level: string, height: number) => {
      const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(height) });
      return { south: wall([2.75, 2.75], [W - 2.75, 2.75]), north: wall([2.75, W - 2.75], [W - 2.75, W - 2.75]), west: wall([2.75, 2.75], [2.75, W - 2.75]), east: wall([W - 2.75, 2.75], [W - 2.75, W - 2.75]) };
    };
    const lower = story(l1, L1_WALL);
    const upper = story(l2, L2_WALL);
    const door = building.door(ctx, { wall: lower.south, along: ft(5), width: inch(36), height: inch(80) });
    building.window(ctx, { wall: upper.south, along: ft(6), width: inch(48), height: inch(48), sill: inch(36) });
    const strip = (cx: number, cy: number, wIn: number, dIn: number, mark: string) => building.footing(ctx, { level: l1, at: at(cx, cy), width: inch(wIn), depth: inch(dIn), thickness: inch(10), mark });
    strip(W / 2, 2.75, W + 24, 24, "F1");
    strip(W / 2, W - 2.75, W + 24, 24, "F2");
    strip(2.75, W / 2, 24, W - 24, "F3");
    strip(W - 2.75, W / 2, 24, W - 24, "F4");
    building.footing(ctx, { level: l1, at: at(W / 2, W / 2), width: inch(36), thickness: inch(12), mark: "P1" });

    const framed = Object.fromEntries([...Object.entries(lower), ...Object.entries(upper).map(([k, v]) => [`${k}2`, v])].map(([k, wall]) => [k, structural.frameWall(ctx, { wall: String(wall), studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 2 })]));
    const floor = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(W, 0), at(W, W), at(0, W)] });
    const floorFraming = structural.frameFloor(ctx, {
      floor, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [lower.south, lower.north, lower.west, lower.east],
      girders: [{ id: "G1", through: at(W / 2, W / 2), size: "3-2x10", posts: [ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }], blockingAtSupports: true,
    });
    // SAMPLE reactions, as a supplier's drawing states them at each bearing.
    const t1 = trussType(ctx, "T1", 1, reactions(380, 520, 640, 150, -480), "A");
    const gt = trussType(ctx, "GT1", 2, reactions(1500, 2000, 2500, 600, -1700), "A");
    const place = (truss: string, x: number, count: number) => building.placeWoodTrusses(ctx, { truss, level: l2, at: at(x, 0), rotationDeg: 90, side: "right", height: inch(L2_WALL), count, ...(count > 1 ? { spacing: inch(24) } : {}) });
    // The location is a truss centreline. Keep both end trusses 1 1/2 in. inside the outside faces for full bearing.
    const trusses = [...place(t1.type, 1.5, 6), ...place(gt.type, 142.5, 1), ...place(t1.type, 166.5, 6)];
    const roof = building.roof(ctx, { level: l2, points: [at(0, -12), at(W, -12), at(W, W + 12), at(0, W + 12)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(L2_WALL + 3) });
    const roofFraming = structural.frameRoof(ctx, { roof, system: "trusses", trusses, supports: [upper.south, upper.north] });
    ctx.report("2. Framing", { floor: structural.floorFraming(ctx, floorFraming).findings.map((f) => `${f.severity}: ${f.message}`), roof: structural.roofFraming(ctx, roofFraming).findings.map((f) => `${f.severity}: ${f.message}`) });

    // 3. The path, with the long upper walls' own weight on the walls below them.
    const transfer = structural.gravityTransfer(ctx, {
      framing: [floorFraming, roofFraming],
      floorLoads: { dead: { psf: 12, source: SAMPLE }, live: { psf: 40, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } },
      addedLoads: [lower.south, lower.north].map((on, i) => ({ id: `WT${i + 1}`, on, case: "dead" as const, plf: 80, source: "SAMPLE: 10 psf of upper wall, 8 ft high" })),
    });
    const before = structural.gravityTransferOf(ctx, transfer);
    const lb = (m: { readonly value: number }) => Math.round(m.value / 4.4482216);
    type Forces = (typeof before)["equilibrium"]["applied"];
    const cases = (f: Forces) => `D ${lb(f.dead)}  L ${lb(f.floorLive)}  Lr ${lb(f.roofLive)}  S ${lb(f.snow)}  W ${lb(f.windDown)} / ${lb(f.windUp)} lb`;
    ctx.report("3. Load path", { complete: before.complete, foundations: before.foundations.map((f) => `${f.id}: ${cases(f.reaction)}`), residual: cases(before.equilibrium.residual), findings: before.findings.map((f) => `${f.severity}: ${f.message}`) });

    // 4. Packs under the concentrated loads. Upper walls first: what they carry comes down on the lower ones.
    const wind = { side_pressure: [{ case: "W" as const, psf: 25 }] };
    const packsFor = (which: readonly string[]) => {
      const proposals = structural.proposeStudPacks(ctx, transfer, { ...WALL_COLUMN, ...wind, fastening: NAILED });
      for (const framing of which) {
        const mine = proposals.filter((p) => p.framing === framing && p.plies !== null);
        if (mine.length) structural.setStudPacks(ctx, framing, mine.map((p) => ({ id: p.id, at: p.at, plies: p.plies ?? 1 })));
      }
      return proposals.filter((p) => p.framing !== null && which.includes(p.framing)).map((p) => `${p.wall} ${p.id}: ${p.plies === null ? `no count passes: ${p.problems.join("; ")}` : `${p.plies}-2x6`} (${p.load.map((l) => `${l.case} ${Math.round(l.lb)}`).join(", ")} lb)`);
    };
    const above = packsFor([framed.south2, framed.north2, framed.east2, framed.west2].filter((x) => x !== undefined));
    const below = packsFor([framed.south, framed.north, framed.east, framed.west].filter((x) => x !== undefined));
    const path = structural.gravityTransferOf(ctx, transfer);
    ctx.report("4. Stud packs", { above, below, carried: path.walls.flatMap((w) => w.packs.map((k) => `${w.id} ${k.label}: ${cases(k.carries)}`)), findings: path.findings.map((f) => `${f.severity}: ${f.message}`) });

    // 5. Members, each under what the path gives it.
    const keys = structural.pathMembers(ctx, transfer);
    const pick = (prefix: string) => keys.filter((k) => k.startsWith(prefix));
    const girder = pick("beam:").filter((k) => k.includes("~G1-p"));
    const designs = [
      ...pick("pack:").map((member) => structural.designPathMember(ctx, { transfer, member, ...WALL_COLUMN, ...wind, fastening: NAILED })),
      ...pick("stud:").map((member) => structural.designPathMember(ctx, { transfer, member, ...WALL_COLUMN, ...wind })),
      ...pick(`jack:${lower.south}`).map((member) => structural.designPathMember(ctx, { transfer, member, ...WALL_COLUMN, fastening: NAILED })),
      ...pick(`king:${lower.south}`).map((member) => structural.designPathMember(ctx, { transfer, member, ...WALL_COLUMN, ...wind })),
      ...pick("post:").map((member) => structural.designPathMember(ctx, { transfer, member, method: "ASD", values: STUD_VALUES, ke: 1, weak_axis: { unbraced_length_in: 119.25, ke: 1 }, eccentricity_in: { strong: 0, weak: 0 }, compression_edge: { unbraced_length_in: 119.25 }, bears_on: { top: "designed_elsewhere", bottom: "designed_elsewhere" } })),
      ...girder.map((member) => structural.designPathMember(ctx, { transfer, member, method: "ASD", values: STUD_VALUES, bearing_length_in: 5.5, self_weight: "in_loads", top_edge: "continuously_braced", bottom_edge: "at_supports", live_deflection_limit: 360, total_deflection_limit: 240 })),
    ];
    for (const d of designs) if (d.maxUtilisation !== null) structural.saveWoodDesign(ctx, d, { revision: "A", savedAt: "2026-12-26" });
    ctx.report("5. Designs", designs.map((d) => `${d.memberKey}: ${d.size ?? "not designed"}, ${d.status}${d.maxUtilisation === null ? "" : `, ${d.governing} ${d.maxUtilisation}`}${d.problems.length ? ` (${d.problems.join("; ")})` : ""}`));

    // 6. The supplier's revision B: the girder truss brings more snow.
    reviseTruss(ctx, gt.type);
    const stale = structural.woodDesigns(ctx, transfer).filter((d) => d.stale);
    ctx.report("6. After the truss revision", { stale: stale.map((d) => `${d.memberKey}: ${d.staleReasons.join(" ")}`) });
    ctx.label(`Load path from ${trusses.length} supplier trusses: ${path.foundations.length} foundations, ${designs.length} members designed, ${stale.length} stale after a truss revision. ${door ? "SAMPLE" : ""} values, not for construction.`);
  },
});

/** The same truss with more snow on it, from the supplier's next drawing. */
function reviseTruss(ctx: ScriptContext, type: string): void {
  const { data } = building.woodTrussData(ctx, type);
  building.setWoodTrussData(ctx, type, {
    ...data, supplier: { ...data.supplier, revision: "B" }, source: "SAMPLE Truss Co. drawing GT1, revision B",
    bearings: data.bearings.map((b) => ({ ...b, ...(b.cases ? { cases: b.cases.map((c) => (c.case === "snow" ? { ...c, verticalN: c.verticalN * 1.2 } : c)) } : {}) })),
  });
}
