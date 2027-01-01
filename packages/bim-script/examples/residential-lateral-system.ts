// SPDX-License-Identifier: Apache-2.0
/**
 * The lateral load path of a small two-story wood house: shear walls,
 * diaphragms, chords, hold-downs and footing reactions, under story forces
 * an engineer states.
 *
 * A 30 ft x 24 ft house: 2x6 walls on continuous footings, a door and a
 * window in the lower south wall, a window in the upper south wall, which
 * stops 3 ft short of the east corner (a porch). The second floor and the
 * roof are the diaphragms; four shear wall lines a storey.
 *
 * 0. The loading standard: the shear wall checks run only under a confirmed
 *    ASCE 7 Code of Record. A model with none gets a SAMPLE ASCE 7-22 record.
 * 1. Lay out the lateral system (structural.lateralSystem): the force basis,
 *    each diaphragm's story forces in x and y for wind and seismic with their
 *    sources, the engineer's lines and their walls, and one shear wall type
 *    with its stated allowables. Nothing is computed or looked up.
 * 2. Read it (structural.lateralSystemOf): the segments between the openings,
 *    line forces by case, collector and chord forces, unit shears, hold-down
 *    tensions stacked down through the floor, the footing reactions, the
 *    equilibrium check, the capacity checks and the findings. Two upper chords
 *    land mid-wall on the lower south wall: each needs a post and a tie,
 *    which the engineer details. The script changes nothing to fix them.
 * 3. Make the roof rigid with a 5% accidental eccentricity: the read gives
 *    the centre of rigidity and the torsion, both ways.
 *
 * Every force and capacity is a SAMPLE number. A layout of lateral demands,
 * not a design.
 *
 * Run it: `npm run example -- residential-lateral-system`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1300 * 12;
const Y0 = -420 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const W = 360;
const D = 288;
const T = 2.75;
const L1_WALL = 114;
const L2_WALL = 96;
const SAMPLE = "SAMPLE: stated by the engineer for this example";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "architecture.roof", "component", "part", "determination"] },
  parameters: {},
  notes: { publicNote: "Build a two-story 30 ft x 24 ft wood house and lay out its shear walls and diaphragms under SAMPLE stated story forces and capacities; read the segments, hold-downs, chords, footing reactions, equilibrium and findings." },
  run(ctx) {
    // 0. The loading standard. Only a model with no ASCE 7 record gets the SAMPLE one.
    const isAsce7 = (d: unknown) => typeof d === "object" && d !== null && "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.asce7";
    const asce = ctx.model.ofKind("determination").find(isAsce7);
    if (!asce) {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-asce7-sample", subject: { kind: "model" }, key: "code_of_record.structural.asce7",
        title: "Structural Code of Record — ASCE 7-22 (SAMPLE)", value: "ASCE 7-22",
        inputs: [{ key: "instrument", value: "ASCE 7" }, { key: "edition", value: "2022" }, { key: "source_reference", value: "SAMPLE record for the lateral example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no ASCE 7 Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-23T00:00:00Z", edition: "2022", confidence: "low",
      });
    }

    const l1 = building.level(ctx, { name: "LAT Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "LAT Level 2", elevation: ft(10) });
    const wall = (level: string, from: [number, number], to: [number, number], heightIn: number) =>
      building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(heightIn) });
    const s1 = wall(l1, [0, T], [W, T], L1_WALL);
    const n1 = wall(l1, [0, D - T], [W, D - T], L1_WALL);
    const w1 = wall(l1, [T, 2 * T], [T, D - 2 * T], L1_WALL);
    const e1 = wall(l1, [W - T, 2 * T], [W - T, D - 2 * T], L1_WALL);
    building.door(ctx, { wall: s1, along: ft(5.5), width: inch(36), height: inch(80) });
    building.window(ctx, { wall: s1, along: ft(16), width: inch(48), height: inch(48), sill: inch(36) });
    // The upper south wall stops 3 ft short of the east corner; the east upper wall steps in with it.
    const s2 = wall(l2, [0, T], [W - 36, T], L2_WALL);
    const n2 = wall(l2, [0, D - T], [W, D - T], L2_WALL);
    const w2 = wall(l2, [T, 2 * T], [T, D - 2 * T], L2_WALL);
    const e2 = wall(l2, [W - T, 36], [W - T, D - 2 * T], L2_WALL);
    building.window(ctx, { wall: s2, along: ft(12), width: inch(48), height: inch(48), sill: inch(36) });

    const strip = (cx: number, cy: number, wIn: number, dIn: number, mark: string) => building.footing(ctx, { level: l1, at: at(cx, cy), width: inch(wIn), depth: inch(dIn), thickness: inch(10), mark });
    strip(W / 2, T, W + 24, 24, "F1");
    strip(W / 2, D - T, W + 24, 24, "F2");
    strip(T, D / 2, 24, D - 24, "F3");
    strip(W - T, D / 2, 24, D - 24, "F4");

    const floor = building.floor(ctx, { level: l2, thickness: inch(1), points: [at(0, 0), at(W, 0), at(W, D), at(0, D)] });
    const roof = building.roof(ctx, { level: l2, points: [at(0, 0), at(W, 0), at(W, D), at(0, D)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(L2_WALL) });

    // 1. The engineer's lateral system. Every number is a SAMPLE with its source.
    const forces = (wx: number, sx: number, wy: number, sy: number) => ({
      x: { wind: { lb: wx, source: "SAMPLE wind story force, MWFRS directional procedure" }, seismic: { lb: sx, source: "SAMPLE seismic story force, ELF vertical distribution" } },
      y: { wind: { lb: wy, source: "SAMPLE wind story force, MWFRS directional procedure" }, seismic: { lb: sy, source: "SAMPLE seismic story force, ELF vertical distribution" } },
    });
    const allowable = { wind: { plf: 420, source: SAMPLE }, seismic: { plf: 300, source: SAMPLE } };
    const line = (id: string, direction: "x" | "y", supports: string, walls: readonly string[]) => ({ id, direction, supports, walls: walls.map((w) => ({ wall: w, type: "SW1" })) });
    const spec = (roofDistribution: "flexible" | "rigid") => ({
      basis: { basis: "asd" as const, source: "SAMPLE: ASD level forces (0.6W, 0.7E) as stated by the engineer" },
      diaphragms: [
        { id: roof, distribution: roofDistribution, forces: forces(2400, 1500, 3000, 1500), allowable, ...(roofDistribution === "rigid" ? { eccentricity: { ratio: 0.05, source: "SAMPLE accidental torsion, ASCE 7-22 12.8.4.2" } } : {}) },
        { id: floor, distribution: "flexible" as const, forces: forces(2600, 1700, 3200, 1700), allowable },
      ],
      lines: [
        line("RA", "x", roof, [s2]), line("RB", "x", roof, [n2]), line("R1", "y", roof, [w2]), line("R2", "y", roof, [e2]),
        line("FA", "x", floor, [s1]), line("FB", "x", floor, [n1]), line("F1", "y", floor, [w1]), line("F2", "y", floor, [e1]),
      ],
      wallTypes: {
        SW1: {
          unitShear: { wind: { plf: 490, source: "SAMPLE: 7/16 in. OSB, 8d at 4 in. edges, as stated by the engineer" }, seismic: { plf: 350, source: "SAMPLE: 7/16 in. OSB, 8d at 4 in. edges, as stated by the engineer" } },
          maxAspect: { ratio: 3.5, source: SAMPLE },
          holdDown: { lb: 4500, source: "SAMPLE allowable from the hold-down maker's current report", product: "SAMPLE HD" },
          sillAnchorage: { plf: 600, source: SAMPLE },
          wallDead: { psf: 12, source: "SAMPLE wall dead load takeoff" },
        },
      },
      options: { deadFactor: { factor: 0.6, source: "SAMPLE: 0.6D on the resisting dead load" }, holdDownOffsetIn: { in: 3, source: SAMPLE } },
    });
    const system = structural.lateralSystem(ctx, spec("flexible"));

    // 2. The path.
    const r = structural.lateralSystemOf(ctx, system);
    const lbf = (m: { readonly value: number }) => Math.round(m.value / 4.4482216);
    const plf = (m: { readonly value: number }) => Math.round(m.value * 0.0685218);
    ctx.report("2. Lateral system", {
      complete: r.complete,
      codeOfRecord: r.codeOfRecord.text,
      cases: r.cases,
      lines: r.lines.map((l) => `${l.id} (${l.direction}) on ${l.standsOn}: ${Object.entries(l.forces).map(([c, f]) => `${c} ${lbf(f)}`).join(", ")} lb`),
      segments: r.segments.map((s) => `${s.id}: ${Math.round((s.length.value / 0.3048) * 10) / 10} ft, h/b ${s.aspect}${s.counted ? "" : ` NOT COUNTED (${s.why})`}`),
      unitShear: r.demands.filter((d) => d.case === "x-wind" || d.case === "y-wind").map((d) => `${d.segment} ${d.case}: v ${plf(d.unitShear)} plf, T ${lbf(d.tension)} lb`),
      holdDowns: r.holdDowns.map((h) => `${h.segment} ${h.end}: ${lbf(h.tension)} lb`),
      chords: [...new Set(r.chords.filter((c) => !c.to.startsWith("footing")).map((c) => `${c.from} -> ${c.to}`))],
      foundations: r.foundations.filter((f) => f.case.endsWith("wind")).map((f) => `${f.id} ${f.case}: Vx ${lbf(f.shearX)}, Vy ${lbf(f.shearY)}, uplift ${lbf(f.uplift)} lb`),
      diaphragmShear: r.sections.filter((s) => s.case.endsWith("wind")).map((s) => `${s.id} ${s.case}: ${plf(s.unitShear)} plf at a section ${Math.round((s.depth.value / 0.3048) * 10) / 10} ft deep`),
      equilibrium: r.equilibrium.map((e) => `${e.case}: applied ${lbf(e.applied)} = footings ${lbf(e.atFoundations)} + nothing ${lbf(e.unresolved)} (residual ${lbf(e.residual)})`),
      vertical: r.equilibrium.map((e) => `${e.case}: factored dead load ${lbf(e.vertical.dead)} = footings ${lbf(e.vertical.atFoundations.asStated)} as stated, ${lbf(e.vertical.atFoundations.reversed)} reversed`),
      capacity: r.capacity.filter((c) => c.status !== "ok").map((c) => `${c.check} ${c.at} ${c.kind}: ${c.demand} / ${c.capacity ?? "-"} ${c.unit} ${c.status}`),
      findings: r.findings.filter((f) => f.severity !== "info").map((f) => `${f.severity}: ${f.message}`),
    });

    // 3. A rigid roof with accidental torsion.
    structural.lateralSystem(ctx, { ...spec("rigid"), id: system });
    const rigid = structural.lateralSystemOf(ctx, system);
    ctx.report("3. Rigid roof", {
      cases: rigid.cases.filter((c) => c.includes("e")),
      // One centre of rigidity: the same lines in every case. The roof lines' forces carry the torsion, both ways.
      torsion: [...new Set(rigid.torsion.map((t) => `${t.diaphragm}: centre of rigidity ${t.rigidityX ? Math.round((t.rigidityX.value / 0.3048 - X0 / 12) * 10) / 10 : "-"} ft from the west face, ${t.rigidityY ? Math.round((t.rigidityY.value / 0.3048 - Y0 / 12) * 10) / 10 : "-"} ft from the south face`))],
      roofLines: rigid.lines.filter((l) => l.id.startsWith("R")).map((l) => `${l.id}: ${Object.entries(l.forces).map(([c, f]) => `${c} ${lbf(f)}`).join(", ")} lb`),
      equilibrium: rigid.equilibrium.map((e) => `${e.case}: residual ${lbf(e.residual)} lb`),
    });
    ctx.label(`Lateral system: ${r.segments.filter((s) => s.counted).length} shear wall segments, ${r.holdDowns.length} hold-downs, ${r.findings.filter((f) => f.severity === "error").length} errors. SAMPLE forces, not for construction.`);
  },
});
