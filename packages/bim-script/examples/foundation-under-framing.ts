// SPDX-License-Identifier: Apache-2.0
/**
 * Footings that take their loads from the framing above, then laid again wider.
 *
 * A 20 ft x 14 ft floor of 2x10 joists on two walls, one with a 6 ft door; a
 * wing wall that leaves the north-east corner at an angle, and two porch posts
 * on one pad.
 *
 * 1. The walls, posts and floor framing, and the gravity transfer that brings
 *    the floor's load down to the walls.
 * 2. The plan (structural.foundationPlan) with design.transfer: a line load
 *    under the joists, a point load under each door jamb, each with the members
 *    it came from. A wall's own weight isn't in the framing, so it is stated.
 *    Wind on the porch posts is combined to ASCE 7-16.
 * 3. What it says when a wall's own weight is left out: not checked, never
 *    zero.
 * 4. The plan laid, then laid again 4 in wider with replace: true: the same
 *    footings, ids kept.
 *
 * 5. The shared pad on soil stiff enough that it can't be called rigid, and
 *    with no soil stiffness stated at all.
 * 6. The wing wall moved: which footings no longer hold, and moved back.
 *
 * Every size, load and soil value is a SAMPLE number, not a design.
 *
 * Run it: `npm run example -- foundation-under-framing`.
 */
import { building, defineScript, structural, units, type FoundationSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const X0 = 1600;
const Y0 = -900;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Lay out footings under a small framed floor, taking their loads from the gravity transfer on SAMPLE soil and loads, then lay them again wider." },
  run(ctx) {
    // 1. The building and its load path.
    const l1 = building.level(ctx, { name: "Foundation loads 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Foundation loads 2", elevation: ft(10) });
    const wall = (a: [number, number], b: [number, number], height = ft(9)) => building.wall(ctx, { level: l1, from: at(...a), to: at(...b), thickness: inch(5.5), height });
    // The joists' underside is 10 ft less the 3/4 in deck and the 9-1/4 in 2x10.
    const top = inch(110);
    const south = wall([0, 0], [20, 0], top);
    const north = wall([0, 14], [20, 14], top);
    const wing = wall([20, 14], [28, 20]);
    building.door(ctx, { wall: south, along: ft(10), width: inch(72), height: inch(80) });
    const post = (x: number) => building.column(ctx, { level: l1, at: at(x, -6), width: inch(5.5), depth: inch(5.5), height: ft(9), material: "wood" });
    const west = post(4), east = post(10);
    const floor = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, -0.23), at(20, -0.23), at(20, 14.23), at(0, 14.23)] });
    const framing = structural.frameFloor(ctx, { floor, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [south, north] });
    const transfer = structural.gravityTransfer(ctx, { framing: [framing], floorLoads: { dead: { psf: 12, source: "SAMPLE dead load takeoff" }, live: { psf: 40, source: "SAMPLE residential live load" } } });

    const NAMES: Readonly<Record<string, string>> = { [south]: "south wall", [north]: "north wall", [wing]: "wing wall", [west]: "west post", [east]: "east post" };
    const name = (id: string) => NAMES[id] ?? id;

    // 2. The foundation, with its loads from the framing.
    const stem = { thickness: inch(8) };
    const pedestal = { width: inch(12) };
    const spec = (width: number, wingDead = 90): FoundationSpec => {
      const strip = { width: inch(width), thickness: inch(10), top: inch(-30) };
      return {
        level: l1,
        walls: [{ wall: south, name: name(south), strip, stem }, { wall: north, name: name(north), strip, stem }, { wall: wing, name: name(wing), strip, stem }],
        combined: [{ columns: [{ column: west, name: name(west), pedestal }, { column: east, name: name(east), pedestal }], pad: { width: ft(11), depth: ft(4), thickness: inch(14), top: inch(-30) } }],
        design: {
          transfer, allowableBearingPsf: 2000, soilSource: "SAMPLE: replace with the soil report", loadSource: "SAMPLE", soilDepthFt: 1, fcPsi: 3000,
          loading: { edition: "2016", source: "SAMPLE: the project's adopted code" },
          // Without bars the strips are plain concrete, which ACI 318-19 14.1.4 limits by seismic design category.
          plain: { seismicCategory: "B" },
          subgrade: { pci: 100, source: "SAMPLE soil report" }, stability: { friction: 0.35, factor: 1.5, source: "SAMPLE soil report" },
          combined: { bottom: { size: "#4", count: 5 }, top: { size: "#4", count: 5 }, across: { size: "#4", spacingIn: 8 } },
          loads: {
            // The walls' own weight, a foot. The transfer brings the floor, and the stem wall is added from its size.
            [south]: { dead: 90 }, [north]: { dead: 90 }, [wing]: { dead: wingDead },
            [west]: { dead: 1200, roofLive: 1500, wind: -600 }, [east]: { dead: 1200, roofLive: 1500, wind: -600 },
          },
        },
      };
    };
    const plan = structural.foundationPlan(ctx, spec(20));
    ctx.report("2. Loads and checks", {
      canBeLaid: plan.complete,
      fromTheFraming: plan.demands.map((d) => `${name(d.hostId)}: D ${d.line.dead.toFixed(0)} + L ${d.line.live.toFixed(0)} lb/ft from ${d.from.length} members${d.points.map((p) => `, D ${p.dead.toFixed(0)} + L ${p.live.toFixed(0)} lb at ${p.atFt.toFixed(1)} ft`).join("")}`),
      checks: plan.checks.map((c) => `${name(c.hostId)}: ${c.status}. ${c.why}`),
      closest: plan.checks.map((c) => { const i = c.items.filter((x) => x.ratio !== null).sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0))[0]; return i ? `${name(c.hostId)}: ${i.words} (${i.combination ?? ""}; ${i.basis})` : ""; }),
      stillOpen: [...new Set(plan.checks.flatMap((c) => c.open))],
    });

    // 3. A wall whose own weight isn't stated isn't taken as weighing nothing.
    const full = spec(20);
    const short = structural.foundationPlan(ctx, { ...full, combined: [], design: full.design ? { ...full.design, loads: { [wing]: { dead: 90 } } } : undefined });
    ctx.report("3. A load left out", short.checks.map((c) => `${name(c.hostId)}: ${c.status}. ${c.why}`));

    // 4. Laid, then laid again wider on the same footings.
    const first = structural.layFoundation(ctx, spec(20));
    const second = structural.layFoundation(ctx, { ...spec(24), replace: true });
    ctx.report("4. Laid, then wider", { sameFootings: Object.entries(first.made.strips).every(([w, id]) => second.made.strips[w] === id), soilPsf: { before: first.checks.map((c) => c.bearingPsf), after: second.checks.map((c) => c.bearingPsf) } });

    // 5. When one pad under two posts is rigid.
    const shared = (pci: number | null) => { const at20 = spec(20), { subgrade: _drop, ...rest } = at20.design ?? { allowableBearingPsf: 2000, soilSource: "SAMPLE", loadSource: "SAMPLE" }, c = structural.foundationPlan(ctx, { ...at20, design: { ...rest, ...(pci ? { subgrade: { pci, source: "SAMPLE soil report" } } : {}) } }).checks.find((x) => x.kind === "combined"); return `${pci ? `${pci} lb/in3` : "Not stated"}: ${c?.status}, ${c?.bearingPsf} psf. ${c?.items.find((i) => i.key === "rigid")?.words ?? c?.open.find((o) => o.includes("springs")) ?? ""}`; };
    ctx.report("5. The shared pad on softer and stiffer soil", [shared(null), shared(100), shared(400)]);

    // 6. A support that moves takes its footing's check with it, until it is back or the footing is laid again.
    const outOfDate = () => structural.foundationPlan(ctx, spec(24)).outOfDate.map((o) => `${name(o.host)}: ${o.why}`);
    const settled = outOfDate();
    building.moveWall(ctx, wing, { x: ft(0.5), y: ft(0) }, { disjoin: true });
    const moved = outOfDate();
    building.moveWall(ctx, wing, { x: ft(-0.5), y: ft(0) }, { disjoin: true });
    ctx.report("6. The wing wall moved 6 in, and back", { before: settled, moved, back: outOfDate(), otherLoads: structural.foundationPlan(ctx, spec(24, 150)).outOfDate.length });
    ctx.label(`Foundation from framing loads: ${second.strips.length} strips and ${second.pads.length} pad. SAMPLE values, not for construction.`);
  },
});
