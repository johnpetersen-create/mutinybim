// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type BuiltinPartTypeRow, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { RECORDED_AVATARS } from "./avatars.recorded";

/**
 * Avatars anyone can wear in Walk without adding anything to the model: a site
 * worker, a robot and a dragon. They are the `avatars` script example, recorded
 * so there is one source: change the example, then record it again (see
 * packages/bim-script/__tests__/avatars-example.test.ts).
 *
 * A stored id is never renamed: a changed type gets a new `@n`.
 */
export const AVATAR_PART_TYPE_ID = {
  worker: "builtin:avatar-site-worker@1",
  robot: "builtin:avatar-robot@1",
  dragon: "builtin:avatar-dragon@1",
} as const satisfies Record<string, `builtin:${string}`>;

/** An outline: the plane it is on (`z850` is z = 850 mm, anything else a built-in plane), then `u,v` corners, or a centre and `r` radius. */
export type RecordedOutline = readonly [plane: string, points: string];

/** One solid: extruded between two distances, lofted through outlines, revolved about the line through its first and last corners, or a mirror of earlier ones. */
export type RecordedSolid =
  | readonly ["extrude", material: string, start: number, end: number, RecordedOutline]
  | readonly ["loft", material: string, ...RecordedOutline[]]
  | readonly ["revolve", material: string, RecordedOutline]
  | readonly ["mirror", plane: string, ...solids: number[]];

export interface RecordedAvatar extends Pick<PartTypeDefinition, "familyName" | "typeName" | "instanceParams" | "behaviors"> {
  readonly solids: readonly RecordedSolid[];
  /** Each body's solids, by number. */
  readonly bodies: readonly { readonly id: string; readonly name: string; readonly solids: readonly number[] }[];
  readonly joints: PartModel3["joints"];
}

/** The part model a recording stands for: every outline one closed polyline or circle, fixed where it was drawn. */
function playBack({ solids, bodies, joints }: RecordedAvatar): Pick<PartModel3, "referencePlanes" | "sketches" | "profiles" | "features" | "bodies" | "joints"> {
  const planes = new Map<string, PartModel3["referencePlanes"][number]>();
  const sketches: PartModel3["sketches"] = [];
  const profiles: PartModel3["profiles"] = [];
  const feature = (n: number) => `s${n + 1}`;
  const outline = ([plane, text]: RecordedOutline, turned = false): string => {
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
        radius === undefined ? { kind: "polyline", id: `${id}e`, points: points.map((p) => p.id), closed: true } : { kind: "circle", id: `${id}e`, center: `${id}p1`, radius: Number(radius) },
        ...(turned ? [{ kind: "line" as const, id: `${id}axis`, a: `${id}p1`, b: `${id}p${points.length}`, construction: true }] : []),
      ],
      constraints: points.map((p) => ({ kind: "fix", point: p.id, u: p.u, v: p.v })),
    });
    profiles.push({ id: `${id}o`, name: `Outline ${sketches.length}`, sketch: id, outer: { edges: [`${id}e`] } });
    return `${id}o`;
  };
  const features = solids.map((solid, n): PartModel3["features"][number] => {
    const base = { id: feature(n), name: `Solid ${n + 1}` };
    if (solid[0] === "mirror") {
      const [, plane, ...of] = solid;
      return { ...base, kind: "mirror", plane, features: of.map(feature) };
    }
    if (solid[0] === "loft") {
      const [, material, ...rings] = solid;
      return { ...base, kind: "loft", operation: "join", material, profiles: rings.map((ring) => outline(ring)) };
    }
    if (solid[0] === "extrude") {
      const [, material, start, end, on] = solid;
      return { ...base, kind: "extrude", operation: "join", material, start, end, profile: outline(on) };
    }
    const [, material, on] = solid;
    const profile = outline(on, true);
    return { ...base, kind: "revolve", operation: "join", material, profile, axis: `k${sketches.length}axis`, startAngle: 0, endAngle: 360 };
  });
  return { referencePlanes: [...planes.values()], sketches, profiles, features, bodies: bodies.map(({ id, name, solids: of }) => ({ id, name, features: of.map(feature) })), joints };
}

function definitionOf(key: keyof typeof AVATAR_PART_TYPE_ID): PartTypeDefinition {
  const recorded = RECORDED_AVATARS[key];
  const { familyName, typeName, instanceParams, behaviors } = recorded;
  return partDefinition(familyName, {
    typeName, category: "generic", description: "Wear it while walking, or place it.", hosting: "floor", instanceParams, behaviors,
    typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "avatars-1" },
    model: { schema: 3, id: `avatar_${key}`, symbols: [], planDisplay: "model", types: [], closures: [], ...playBack(recorded) },
  });
}

function row(key: keyof typeof AVATAR_PART_TYPE_ID): BuiltinPartTypeRow {
  let definition: PartTypeDefinition | undefined;
  // Played back when first read: most sessions never look at one.
  return { entry: { id: AVATAR_PART_TYPE_ID[key], get definition() { return (definition ??= definitionOf(key)); } } };
}

export const AVATAR_PART_TYPE_ROWS: readonly BuiltinPartTypeRow[] = [row("worker"), row("robot"), row("dragon")];
