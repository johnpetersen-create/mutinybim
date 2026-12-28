// SPDX-License-Identifier: Apache-2.0
/**
 * What masonry walls stand on, and what holds their tops.
 *
 * 1. Record: TMS 402-16, a SAMPLE one where the model has none.
 * 2. A wall whose base steps up 16 in, on two strip footings. Each length is
 *    checked at its own height and its dowels in its own footing. The strip's
 *    bending and soil bearing go to the wall footing calculation. A plain
 *    opening has a lintel with stirrups. The plate and the connection at the
 *    top are compared with the strength their sources state.
 * 3. A masonry wall on a masonry wall: the upper one's dowels are developed
 *    and lapped in the lower one, and the lower is checked against the load it
 *    receives. Its brick has ties beside the window, flashing at the base,
 *    head and sill, end dams and weeps.
 * 4. The seismic design category each wall is allowed in, and whether the
 *    masonry over a lintel could arch. No load is taken off a lintel for it.
 *
 * Every load, strength and product is a SAMPLE.
 *
 * Run it: `npm run example -- masonry-wall-supports`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const X0 = 1500 * 12;
const Y0 = -700 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const T = 7.625;
/** The stepped wall, and where its base steps. */
const LONG = 287.625;
const STEP = 120;
/** The two stacked walls. */
const STACK = 191.625;
const APART = 120;
const SAMPLE = "SAMPLE: stated by the engineer for this example";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "column", "component", "part", "determination"] },
  parameters: {},
  notes: { publicNote: "Build a stepped masonry wall and two stacked ones on strip footings, and check their footings, dowels, bolts and top connections from stated SAMPLE loads." },
  run(ctx) {
    // 1. The Code of Record.
    const has = ctx.model.ofKind("determination").some((d) => "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.tms402");
    if (!has) ctx.edit({
      type: "record_determination", determinationId: "det-code-structural-tms402-sample", subject: { kind: "model" }, key: "code_of_record.structural.tms402", title: "Structural Code of Record: TMS 402-16 (SAMPLE)", value: "TMS 402-16",
      inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: "2016" }, { key: "source_reference", value: "SAMPLE record for this example; replace with the project's adoption record" }],
      reasoning: "SAMPLE record so the example runs on a model with none. Not an adoption finding.", decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2016", confidence: "low",
    });
    const level = building.level(ctx, { name: "Masonry Supports Level 1", elevation: ft(0) });

    // A strip 60 in wide and 14 in thick, its bars 3 in clear of the bottom, for the dowels to be laid out against.
    const strip = (mark: string, from: number, to: number, y: number, topIn: number) => {
      const id = building.footing(ctx, { level, at: at((from + to) / 2, y), width: inch(to - from), depth: inch(60), thickness: inch(14), baseOffset: inch(topIn), mark });
      building.rebarMat(ctx, { level, at: at((from + to) / 2, y), xLength: inch(to - from - 6), yLength: inch(54), xCount: 6, yCount: Math.floor((to - from - 6) / 10) + 1, spacing: inch(10), diameter: inch(0.625), bottomCenter: inch(topIn - 10.6875), clearGap: inch(0), lower: "y", mark });
      return id;
    };
    const layout = {
      unit: { nominalThicknessIn: 8 as const, faceShellIn: 1.25, webIn: 1, densityPcf: 115, source: "SAMPLE: a unit data sheet", status: "unverified" as const },
      bearing: "bearing" as const, grout: "partial" as const, vertical: { size: 5, spacingIn: 32 }, jambCells: 1, bondBeams: [{ at: "top" as const, bars: { size: 5, count: 2 } }],
      dowels: { size: 5, embedIn: 9, projectIn: 24, hooked: true }, lapIn: 24, longestBarFt: 20, groutPcf: 140,
    };
    const wall = (axialPlf: number) => ({ axialPlf, eccentricityIn: 1, wallPsf: 55, transversePsf: 25, ductilityAxialPlf: axialPlf + 250, service: { axialPlf: axialPlf - 200, wallPsf: 46, transversePsf: 15 }, ends: "pinned" as const });
    const design = {
      method: "strength" as const, combination: "SAMPLE: 0.9D + 1.0W and 1.2D + 1.0W + L taken together", loadSource: SAMPLE, material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: SAMPLE },
      strips: { widthIn: 48, source: SAMPLE }, lintels: { "*": { uniformPlf: 1100, service: { uniformPlf: 800, spanOver: 600 } } },
      seismic: { category: "B" as const, resists: false, source: "SAMPLE: the project's design criteria" },
      separately: { movement_joints: "SAMPLE: note 4 on S-501", lateral: "SAMPLE: lateral calculation L-1" },
    };
    const base = (deadPlf: number) => ({
      concrete: "ACI 318-19" as const, fcPsi: 4000, coverIn: 3, source: SAMPLE,
      footing: { deadPlf, livePlf: 300, allowableBearingPsf: 2000, fyPsi: 60_000, transverse: { size: 5, spacingIn: 10 }, longitudinal: { size: 5, count: 6 }, source: "SAMPLE: a soils report" },
    });
    // The connector's strength is its maker's. The kit supplies none.
    const top = (plate: boolean) => ({
      upliftPlf: 200, alongPlf: 100, acrossPlf: 160, source: SAMPLE, strength: { upliftPlf: 700, alongPlf: 500, acrossPlf: 560, source: "SAMPLE: a connector's report" },
      ...(plate ? { plate: { upliftLb: 2400, alongLb: 1500, acrossLb: 2000, source: "SAMPLE: a plate calculation" } } : {}),
    });

    // 2. The wall that steps. Its lower length runs from its start to the step.
    const [low, high] = [strip("SF1", -12, STEP, T / 2, 0), strip("SF2", STEP, LONG + 12, T / 2, 16)];
    const stepped = building.wall(ctx, { level, from: at(0, T / 2), to: at(LONG, T / 2), thickness: inch(T), height: inch(120), material: "architecture.cmu" });
    const gap = building.wallOpening(ctx, { wall: stepped, along: inch(215.8125), sill: inch(56), width: inch(48.375), height: inch(40), mark: "PO1" });
    const steppedSet = structural.masonryWall(ctx, {
      wallId: stepped,
      layout: {
        ...layout, supportId: low, steps: [{ atIn: STEP, riseIn: 16, supportId: high }], anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, for: "plate", source: SAMPLE },
        openings: { [gap]: { lintelMark: "SL1", lintel: { type: "masonry", courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 }, barDepthIn: 12.5, stirrups: { size: 3, spacingIn: 8, topBars: { size: 4, count: 1 } } } } },
      },
      design: { ...design, wall: wall(900), base: base(1200), anchors: { type: "headed", fyPsi: 36_000, upliftPlf: 200, alongPlf: 100, acrossPlf: 160, source: SAMPLE }, top: top(true) },
    });

    // 3. A masonry wall on a masonry wall, the lower one bricked outside.
    const y = APART + T / 2;
    const under = strip("SF3", -12, STACK + 12, y, 0);
    const lower = building.wall(ctx, { level, from: at(0, y), to: at(STACK, y), thickness: inch(T), height: inch(96), material: "architecture.cmu" });
    const upper = building.wall(ctx, { level, from: at(0, y), to: at(STACK, y), thickness: inch(T), height: inch(64), base: { offset: inch(96) }, material: "architecture.cmu" });
    // Between two bars, so every dowel above stands on a bar and in grout.
    const window = building.window(ctx, { wall: lower, along: inch(83.8125), sill: inch(32), width: inch(24.375), height: inch(40), mark: "SN1" });
    const upperSet = structural.masonryWall(ctx, {
      wallId: upper, layout: { ...layout, supportId: lower, dowels: { size: 5, embedIn: 22, projectIn: 24 } },
      design: { ...design, lintels: undefined, wall: wall(900), base: { masonry: true, source: SAMPLE }, top: top(false) },
    });
    const lowerSet = structural.masonryWall(ctx, {
      wallId: lower,
      layout: {
        ...layout, supportId: under, aboveId: upper, openings: { [window]: { lintelMark: "SL2", lintel: { type: "masonry", courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 }, barDepthIn: 12.5, hooked: true } } },
        // Three courses of brick to a course of block, so the ties meet a bed joint of each.
        veneer: {
          side: "right", unit: { thicknessIn: 3.625, highIn: 2.25, lengthIn: 7.625, weightPsf: 40, source: SAMPLE }, jointIn: 5 / 12, cavityIn: 2, support: "SAMPLE: stands on the footing", overOpenings: "SAMPLE: a loose steel angle",
          ties: { product: "SAMPLE adjustable tie", acrossIn: 24, upIn: 16, attachment: "bed_joint", edges: { withinIn: 12, apartIn: 24, source: "SAMPLE: a veneer guide the engineer names" }, source: SAMPLE },
          flashing: { detail: "SAMPLE: detail 5 on S-501", weepIn: 24, at: ["base", "heads", "sills"], pastIn: 8, damIn: 2, upIn: 8 },
        },
      },
      design: {
        ...design, wall: wall(1250), base: base(1400),
        separately: { ...design.separately, top: "SAMPLE: the upper wall's dowels are checked with it" },
      },
    });

    // 4. What each one says.
    for (const [name, id] of [["2. Stepped wall", steppedSet], ["3. Upper wall", upperSet], ["3. Lower wall", lowerSet]] as const) {
      const r = structural.masonryWallOf(ctx, id);
      ctx.report(name, {
        complete: r.complete, support: r.support.why, checks: r.design.map((d) => `${d.target}: ${d.status}, ${d.why}`), settled: r.separate.map((i) => `${i.label}: ${i.status}`), unresolved: r.unresolved,
        arching: r.arching.map((a) => `${a.state === "thrust_open" ? "Could arch" : "Can't arch"}: ${a.why.join("; ")}. The triangle over it weighs ${Math.round(a.triangleLb ?? 0)} lb`),
        brick: r.veneer && `${r.veneer.ties} ties, ${r.veneer.edgeTies} of them at edges, ${r.veneer.flashingFt.toFixed(1)} ft of flashing, ${r.veneer.endDams} end dams, ${r.veneer.weeps} weeps`,
        findings: r.findings.map((f) => `${f.severity}: ${f.message}`),
      });
    }
    ctx.label("Masonry supports: footings, dowels and top connections checked. SAMPLE values, not for construction.");
  },
});
