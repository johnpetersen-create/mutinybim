// SPDX-License-Identifier: Apache-2.0
/**
 * A house's footings laid out from the walls and posts you say bear.
 *
 * A 36 ft x 24 ft house on 8 in stem walls: four outside walls, a bearing wall
 * down the middle, a garden wall that carries on from the south wall and steps
 * its footing down 6 in, two posts and one partition. The partition isn't named, so it gets
 * nothing.
 *
 * 1. The walls and posts, 24 in above the footings.
 * 2. The plan (structural.foundationPlan): strips, stem walls, pads and
 *    pedestals, which strip runs through at each junction, the step, concrete
 *    counted once, and strength from the stated soil, bars and loads.
 * 3. A plan it refuses, and why.
 * 4. The stem walls as walls: 18 in of fill outside and 6 in inside, held back
 *    by the wall standing alone off its strip, and the bars at the corners,
 *    tees and the step. Then a 12 in strip under 2 ft of fill and a wheel load, which fails.
 * 5. The porch post near a boundary, on an L-shaped pad with wind both ways:
 *    pressure with a corner lifted, uneven settlement and lean.
 * 6. The plan laid (structural.layFoundation): ordinary footings, stem walls
 *    and pedestals you can edit, tag and schedule like any other.
 *
 * Every size, load, bar and soil value is a SAMPLE number, not a design.
 *
 * Run it: `npm run example -- residential-foundation-layout`.
 */
import { building, defineScript, structural, units, type FoundationSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const X0 = 1500;
const Y0 = -900;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const CUBIC_YARD = 914.4 ** 3;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Lay out strip footings, stem walls, pads and pedestals under the walls and posts named as bearing, for a small house on SAMPLE soil and loads." },
  run(ctx) {
    // 1. The house. Its walls stand on Level 1; the footings are 24 in below.
    const level = building.level(ctx, { name: "Foundation example", elevation: ft(0) });
    const wall = (a: [number, number], b: [number, number]) => building.wall(ctx, { level, from: at(...a), to: at(...b), thickness: inch(5.5), height: ft(9) });
    const south = wall([0, 0], [36, 0]);
    const east = wall([36, 0], [36, 24]);
    const north = wall([36, 24], [0, 24]);
    const west = wall([0, 24], [0, 0]);
    const middle = wall([20, 0], [20, 24]);
    const garden = wall([36, 0], [40, 0]);
    const lower = wall([40, 0], [46, 0]);
    wall([0, 10], [8, 10]);
    const post = (label: string, x: number, y: number) => building.column(ctx, { level, at: at(x, y), width: inch(5.5), depth: inch(5.5), height: ft(9), material: "wood", mark: label });
    const inner = post("Inside post", 28, 12);
    const porch = post("Porch post", 10, -8);

    const NAMES: Readonly<Record<string, string>> = { [south]: "south wall", [east]: "east wall", [north]: "north wall", [west]: "west wall", [middle]: "middle wall", [garden]: "garden wall", [lower]: "lower garden wall", [inner]: "inside post", [porch]: "porch post" };
    const name = (id: string) => NAMES[id] ?? id;

    // 2. What bears, and every size, stated.
    const strip = { width: inch(16), thickness: inch(8), top: inch(-24) };
    const stem = { thickness: inch(8), fc: units.of("stress", 3000, "psi") };
    const pad = { width: inch(48), thickness: inch(12), top: inch(-24) };
    const pedestal = { width: inch(12) };
    const spec: FoundationSpec = {
      level,
      walls: [
        ...[south, east, north, west, middle, garden].map((w, i) => ({ wall: w, name: name(w), strip: { ...strip, mark: `XF${i + 1}` }, stem: { ...stem, mark: `XS${i + 1}` } })),
        { wall: lower, name: name(lower), strip: { ...strip, top: inch(-30), mark: "XF7" }, stem: { ...stem, mark: "XS7" } },
      ],
      columns: [{ column: inner, name: name(inner), pad: { ...pad, mark: "XP1" }, pedestal: { ...pedestal, mark: "XD1" } }, { column: porch, name: name(porch), pad: { ...pad, mark: "XP2" }, pedestal: { ...pedestal, mark: "XD2" } }],
      design: {
        allowableBearingPsf: 2000, soilSource: "SAMPLE: replace with the soil report", loadSource: "SAMPLE: loads on top of each footing, stem or pedestal included", soilDepthFt: 1, fcPsi: 3000,
        // No bars are given for the strips and they aren't said to be plain concrete: their soil pressure is checked and their concrete isn't.
        pad: { size: "#4", count: 6 },
        // The garden walls' loads aren't known yet, so they aren't given.
        loads: { [south]: { dead: 900, live: 600 }, [north]: { dead: 900, live: 600 }, [east]: { dead: 700 }, [west]: { dead: 700 }, [middle]: { dead: 800, live: 1100 }, [inner]: { dead: 3000, live: 4000 }, [porch]: { dead: 1200, live: 1800 } },
      },
    };
    const plan = structural.foundationPlan(ctx, spec);
    const yards = (mm3: number) => `${(mm3 / CUBIC_YARD).toFixed(2)} cu yd`;
    ctx.report("2. The plan", {
      canBeLaid: plan.complete,
      strips: plan.strips.map((s) => `${name(s.wall)}: ${(s.lengthMm / 304.8).toFixed(2)} ft${s.buttsTo.length ? `, butts to ${s.buttsTo.map(name).join(" and ")}` : ", runs through"}`),
      concrete: { strips: yards(plan.concreteMm3.strips), stemWalls: yards(plan.concreteMm3.stems), pads: yards(plan.concreteMm3.pads), pedestals: yards(plan.concreteMm3.pedestals), total: yards(plan.concreteMm3.total) },
      strength: plan.checks.map((c) => `${name(c.hostId)}: ${c.status}${c.bearingPsf === null ? "" : `, soil ${c.bearingPsf} psf`}${c.concreteRatio === null ? "" : `, concrete ${c.concreteRatio.toFixed(2)}`}. ${c.why}`),
      findings: plan.findings.map((f) => `${f.severity}: ${f.message}`),
    });

    // 3. Footing tops that don't match at a corner are refused, not averaged.
    const wrong = structural.foundationPlan(ctx, { level, walls: [{ wall: south, name: name(south), strip, stem }, { wall: east, name: name(east), strip: { ...strip, top: inch(-28) }, stem }] });
    ctx.report("3. A plan it refuses", { canBeLaid: wrong.complete, why: wrong.findings.map((f) => f.message) });

    // 4. The stem walls, with their soil stated. Each wall's high side is outside, on its right going round this way.
    const given = spec.design;
    if (!given) return;
    const lengths: Readonly<Record<string, number>> = { [south]: 36, [east]: 24, [north]: 36, [west]: 24 };
    const held = (highFt: number, surchargePsf: number): NonNullable<FoundationSpec["design"]> => ({
      ...given, fyPsi: 60000, stability: { friction: 0.35, factor: 1.5, source: "SAMPLE soil report" },
      // Two bars along each strip and none across: across its width a strip is plain concrete.
      plain: { seismicCategory: "B" }, strip: { longitudinal: { size: "#4", count: 2 } },
      retained: { source: "SAMPLE soil report", unitWeightPcf: 110, pressure: { kind: "fluid", pcf: 45 }, state: "active", justification: "SAMPLE soil report: the wall's top is free to move", surchargePsf, water: "none", seismicCategory: "B" },
      stems: Object.fromEntries(Object.entries(lengths).map(([w, toFt]) => [w, {
        side: "right" as const, backfill: [{ fromFt: 0, toFt, highFt, lowFt: 0.5 }], support: { kind: "cantilever" as const },
        bars: { vertical: { size: "#4" as const, spacingIn: 10 }, face: "soil" as const, coverIn: 2, horizontal: { size: "#4" as const, spacingIn: 12 }, dowels: { size: "#4" as const, spacingIn: 10, lapIn: 18 }, intoFooting: "hook" as const, roughened: true },
      }])),
      junctions: { corner: { size: "#4", count: 2, legIn: 32 }, tee: { size: "#4", count: 2, legIn: 32 }, inLine: { lapIn: 18 }, wall: { size: "#4", spacingIn: 12, legIn: 27 } },
    });
    // 8 in of footing is 1 in short of a hook's room, so these strips are 10 in thick.
    const thick = (width: number): FoundationSpec["walls"] => spec.walls?.map((w) => ({ ...w, strip: { ...w.strip, width: inch(width), thickness: inch(10) } }));
    const retaining: FoundationSpec = { ...spec, walls: thick(16), design: held(1.5, 0) };
    const walls = structural.foundationPlan(ctx, retaining);
    const least = (items: (typeof walls.checks)[number]["items"]) => { const i = [...items].filter((x) => x.ratio !== null && x.combination !== "size").sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0))[0]; return i ? `${i.words} (${i.combination ?? ""}, ${(i.ratio ?? 0).toFixed(2)})` : "nothing checked"; };
    ctx.report("4. The stem walls and the bars at junctions", {
      stems: walls.stemChecks.map((c) => `${name(c.hostId)}: ${c.status}. ${c.items.length ? least(c.items) : c.why}`),
      strips: walls.checks.filter((c) => lengths[c.hostId]).map((c) => `${name(c.hostId)}: ${c.status}. ${least(c.items)}`),
      junctions: walls.junctions.map((j) => `${j.kind}, ${j.between.map(name).join(" and ")}: ${j.status}. ${j.why}`),
    });
    const narrow = structural.foundationPlan(ctx, { ...retaining, walls: thick(12), design: held(2, 250) });
    ctx.report("4. A narrow strip under deeper fill", narrow.checks.filter((c) => c.hostId === south).map((c) => `${c.status}. ${c.why}`));

    // 5. An L-shaped pad, its corner cut away for a drain, bent both ways.
    const cut = structural.foundationPlan(ctx, {
      level, columns: [{ column: porch, name: name(porch), pedestal, pad: { outline: [[-24, -24], [36, -24], [36, 12], [12, 12], [12, 36], [-24, 36]].map(([x, y]) => ({ x: inch(x ?? 0), y: inch(y ?? 0) })), thickness: inch(12), top: inch(-24) } }],
      design: { ...given, fyPsi: 60000, pad: { size: "#4", count: 7 }, loading: { edition: "2016", source: "SAMPLE" }, stability: { friction: 0.35, factor: 1.5, source: "SAMPLE soil report" },
        settlement: { method: "elastic", layers: [{ fromFt: 0, toFt: 5, modulusKsf: 200 }, { fromFt: 5, toFt: 15, modulusKsf: 350 }], source: "SAMPLE soil report", limitIn: 1, tiltLimit: 1 / 300 },
        loads: { [porch]: { dead: 4000, live: 1800, moment: { dead: 1500, wind: 7500 }, momentAcross: { wind: -7500 } } } },
    });
    ctx.report("5. An L-shaped pad", cut.checks.map((c) => ({ status: c.status, why: c.why, soilPsf: c.bearingPsf, inContact: c.contact === null ? null : Number(c.contact.toFixed(2)), settlesIn: c.settlementIn === null ? null : Number(c.settlementIn.toFixed(2)), leans: c.tilt ? `1 in ${Math.round(1 / c.tilt)}` : null, leastRoom: least(c.items), open: c.open })));

    // 6. Laid as ordinary elements.
    const laid = structural.layFoundation(ctx, retaining);
    ctx.report("6. Laid", { strips: Object.keys(laid.made.strips).length, stemWalls: Object.keys(laid.made.stems).length, pads: Object.keys(laid.made.pads).length, pedestals: Object.keys(laid.made.pedestals).length, southStem: building.wallSupport(ctx, laid.made.stems[south] ?? "").state });
    ctx.label(`Foundation: ${plan.strips.length} strips and ${plan.pads.length} pads, ${yards(plan.concreteMm3.total)}. SAMPLE values, not for construction.`);
  },
});
