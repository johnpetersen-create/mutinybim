// SPDX-License-Identifier: Apache-2.0
/**
 * Ring and radial grid lines of a round building.
 *
 * `building.grid` draws a straight grid line `from` one point `to` another, or
 * one on a circular `arc`: a centre, a radius, where it starts and how far
 * round it runs (degrees counter-clockwise from east; a full circle when
 * `sweepDeg` is left out). A ring is a true arc everywhere it is drawn, picked,
 * crossed and exported, never a many-sided polygon.
 *
 * `building.gridIntersection` finds where a radial crosses a ring. A radial
 * drawn from the centre outward meets each ring once. A diameter meets it
 * twice, so `near` says which crossing is meant. A ring that isn't drawn
 * there (the gap in a nearly closed ring) is refused in words.
 *
 * This script draws three concentric rings and eight radials, a column where
 * each radial crosses the middle ring, and one footing anchored to a crossing,
 * so it follows the ring and the radial when either moves.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- ring-grid`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const RADIALS = 8;
/** Feet from the building's centre line, as a number: a length's value is in metres. */
const feet = (length: { readonly value: number }) => length.value / 0.3048 - 300;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Lay out a round building on ring and radial grid lines, with a column at each crossing." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels().find((l) => l.kind === "level" && l.name === "Level 1")?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const center = { x: ft(300), y: ft(300) };
    const out = (radiusFt: number, deg: number) => ({ x: ft(300 + radiusFt * Math.cos((deg * Math.PI) / 180)), y: ft(300 + radiusFt * Math.sin((deg * Math.PI) / 180)) });

    // A full circle, a ring left open 20° at the entrance, and a half ring.
    const inner = building.grid(ctx, { level, label: "RG-A", arc: { center, radius: ft(20), startDeg: 22.5 } });
    const middle = building.grid(ctx, { level, label: "RG-B", arc: { center, radius: ft(40), startDeg: -57.5, sweepDeg: 340 } });
    building.grid(ctx, { level, label: "RG-C", arc: { center, radius: ft(55), startDeg: 0, sweepDeg: 180 } });

    // Radials from just inside the first ring outward, one every 45°.
    const radials = Array.from({ length: RADIALS }, (_, i) => building.grid(ctx, { level, label: `RG-${i + 1}`, from: out(12, i * 45), to: out(62, i * 45) }));

    const columns = radials.map((radial, i) => {
      const at = building.gridIntersection(ctx, radial, middle);
      building.column(ctx, { level, at, width: units.in(18), depth: units.in(18), height: ft(14), mark: `RC-${i + 1}` });
      return Math.hypot(feet(at.x), feet(at.y));
    });

    // A footing at RG-1/RG-A that follows both grid lines.
    const [first] = radials;
    if (!first) throw new Error("no radial grid lines were drawn");
    const footing = building.footing(ctx, { level, at: building.gridIntersection(ctx, first, inner), width: ft(5), depth: ft(5), thickness: units.in(18), mark: "RF-1" });
    building.anchor(ctx, footing, { kind: "grid_intersection", grids: [first, inner] });

    // A diameter crosses a ring twice: `near` picks the crossing on the west side.
    const across = building.grid(ctx, { level, label: "RG-D", from: out(62, 202.5), to: out(62, 22.5) });
    const west = building.gridIntersection(ctx, across, inner, { near: out(20, 202.5) });

    documents.planView(ctx, { level, name: "Sample Ring Grid Plan", scale: 96, discipline: "structure" });

    ctx.report("Columns", { count: columns.length, "feet from the centre": columns.map((r) => Math.round(r * 1000) / 1000) });
    ctx.report("Footing", building.anchorStatus(ctx, footing).state);
    ctx.report("West crossing, feet from the centre", Math.round(feet(west.x) * 1000) / 1000);
    ctx.label("Three ring grid lines, nine straight ones and a column at each crossing of the middle ring");
  },
});
