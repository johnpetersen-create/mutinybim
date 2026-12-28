// SPDX-License-Identifier: Apache-2.0
import type { DetailLevel, PartModel3, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * A part a script example made, written down in a short form, so a package
 * that can't run scripts can still have it. The example stays the one source:
 * a test beside it writes the recording and fails when the two differ.
 */

/** An outline: the plane it is on (`z850` is z = 850 mm, anything else a built-in plane), then `u,v` corners, or a centre and `r` radius. */
export type RecordedOutline = readonly [plane: string, points: string];

type PatternAxis = "x" | "y" | "z";

/** One solid: extruded between two distances, lofted through outlines, revolved about the line through its first and last corners, a mirror of earlier ones, or copies of them in a line or round an axis (the copies only, `count` with the first). */
export type RecordedSolid =
  | readonly ["extrude", material: string, start: number, end: number, RecordedOutline]
  | readonly ["loft", material: string, ...RecordedOutline[]]
  | readonly ["revolve", material: string, RecordedOutline]
  | readonly ["mirror", plane: string, ...solids: number[]]
  | readonly ["row", axis: PatternAxis, count: number, spacing: number, ...solids: number[]]
  | readonly ["ring", axis: PatternAxis, count: number, center: string, ...solids: number[]];

export interface RecordedPart extends Pick<PartTypeDefinition, "familyName" | "typeName" | "instanceParams" | "behaviors" | "interactions"> {
  readonly solids: readonly RecordedSolid[];
  /** The solids drawn only at the fine detail level, by number. */
  readonly fine?: readonly number[];
  /** The solids a coarse drawing leaves out, by number. */
  readonly near?: readonly number[];
  /** Each body's solids, by number. */
  readonly bodies: readonly { readonly id: string; readonly name: string; readonly solids: readonly number[] }[];
  readonly joints: PartModel3["joints"];
  /** How a plan draws it at these detail levels, instead of the solids: closed outlines of `u,v` corners. */
  readonly planSymbols?: readonly { readonly detail: readonly DetailLevel[]; readonly outlines: readonly string[] }[];
  /** What has to stay together in every pose. */
  readonly closures?: PartModel3["closures"];
}

/** The part model a recording stands for: every outline one closed polyline or circle, fixed where it was drawn. */
export function playBack({ solids, fine = [], near = [], bodies, joints, closures = [], planSymbols = [], behaviors = [] }: RecordedPart): Pick<PartModel3, "referencePlanes" | "sketches" | "profiles" | "features" | "bodies" | "joints" | "closures" | "symbols" | "planDisplay"> {
  const planes = new Map<string, PartModel3["referencePlanes"][number]>();
  const sketches: PartModel3["sketches"] = [];
  const profiles: PartModel3["profiles"] = [];
  const feature = (n: number) => `s${n + 1}`;
  const outline = ([plane, text]: RecordedOutline, turned = false, sides = false): string => {
    const [, axis, offset] = /^([xyz])(-?[\d.]+)$/.exec(plane) ?? [];
    const planeId = axis && offset ? `at_${axis}${offset.replace("-", "m").replace(".", "_")}` : plane;
    if ((axis === "x" || axis === "y" || axis === "z") && !planes.has(planeId)) planes.set(planeId, { id: planeId, name: `Plane ${planes.size + 1}`, axis, offset: Number(offset) });
    const id = `k${sketches.length + 1}`;
    const [corners = "", radius] = text.split(" r");
    const points = corners.split(" ").map((corner, i) => {
      const [u = 0, v = 0] = corner.split(",").map(Number);
      return { id: `${id}p${i + 1}`, u, v };
    });
    sketches.push({
      id, name: `Outline ${sketches.length + 1}`, plane: planeId, points,
      entities: [
        ...(sides ? points.map((p, i) => ({ kind: "line" as const, id: `${id}e${i + 1}`, a: p.id, b: points[(i + 1) % points.length]?.id ?? p.id })) : []),
        ...(sides ? [] : [radius === undefined ? { kind: "polyline" as const, id: `${id}e`, points: points.map((p) => p.id), closed: true } : { kind: "circle" as const, id: `${id}e`, center: `${id}p1`, radius: Number(radius) }]),
        ...(turned ? [{ kind: "line" as const, id: `${id}axis`, a: `${id}p1`, b: `${id}p${points.length}`, construction: true }] : []),
      ],
      constraints: points.map((p) => ({ kind: "fix", point: p.id, u: p.u, v: p.v })),
    });
    profiles.push({ id: `${id}o`, name: `Outline ${sketches.length}`, sketch: id, outer: { edges: sides ? points.map((_, i) => `${id}e${i + 1}`) : [`${id}e`] } });
    return `${id}o`;
  };
  // Forks, and what they lift, keep every side as a line of its own, as the script drew them: the exact check of a walk reads those (move-held-part.ts in bim-moves).
  const forks = behaviors.flatMap((b) => (b.kind === "drive" && typeof b.forks === "object" && b.forks !== null && "body" in b.forks ? [b.forks.body] : []));
  const exact = new Set(behaviors.some((b) => b.kind === "load") ? solids.keys() : bodies.flatMap((b) => (forks.includes(b.id) ? b.solids : [])));
  const shownAt = new Map<number, DetailLevel[]>();
  for (const n of near) shownAt.set(n, ["medium", "fine"]);
  for (const n of fine) shownAt.set(n, ["fine"]);
  const features = solids.map((solid, n): PartModel3["features"][number] => {
    const visibility = shownAt.get(n);
    const base = { id: feature(n), name: `Solid ${n + 1}`, ...(visibility ? { visibility } : {}) };
    if (solid[0] === "mirror") {
      const [, plane, ...of] = solid;
      return { ...base, kind: "mirror", plane, features: of.map(feature) };
    }
    if (solid[0] === "row") {
      const [, axis, count, spacing, ...of] = solid;
      return { ...base, kind: "pattern", features: of.map(feature), arrangement: { kind: "linear", axis, count, spacing } };
    }
    if (solid[0] === "ring") {
      const [, axis, count, center, ...of] = solid;
      const [x = 0, y = 0, z = 0] = center.split(",").map(Number);
      return { ...base, kind: "pattern", features: of.map(feature), arrangement: { kind: "circular", axis, count, angle: 360, center: { x, y, z } } };
    }
    if (solid[0] === "loft") {
      const [, material, ...rings] = solid;
      return { ...base, kind: "loft", operation: "join", material, profiles: rings.map((ring) => outline(ring)) };
    }
    if (solid[0] === "extrude") {
      const [, material, start, end, on] = solid;
      return { ...base, kind: "extrude", operation: "join", material, start, end, profile: outline(on, false, exact.has(n) && !on[1].includes(" r")) };
    }
    const [, material, on] = solid;
    const profile = outline(on, true);
    return { ...base, kind: "revolve", operation: "join", material, profile, axis: `k${sketches.length}axis`, startAngle: 0, endAngle: 360 };
  });
  const symbols = planSymbols.map(({ detail, outlines }, n): PartModel3["symbols"][number] => {
    const id = `plan${n + 1}`;
    const drawn = outlines.map((text, i) => text.split(" ").map((corner, k) => {
      const [u = 0, v = 0] = corner.split(",").map(Number);
      return { id: `${id}_${i + 1}p${k + 1}`, u, v };
    }));
    sketches.push({
      id, name: `Plan symbol ${n + 1}`, plane: "base", points: drawn.flat(),
      entities: drawn.map((points, i) => ({ kind: "polyline", id: `${id}_${i + 1}`, points: points.map((p) => p.id), closed: true })),
      constraints: drawn.flat().map((p) => ({ kind: "fix", point: p.id, u: p.u, v: p.v })),
    });
    return { id: `${id}s`, name: "Plan symbol", view: "plan", detailLevels: [...detail], sketch: id };
  });
  return { symbols, planDisplay: symbols.length > 0 ? "symbol" : "model", referencePlanes: [...planes.values()], sketches, profiles, features, bodies: bodies.map(({ id, name, solids: of }) => ({ id, name, features: of.map(feature) })), joints, closures };
}
