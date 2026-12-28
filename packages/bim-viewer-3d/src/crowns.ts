import { materialIn, type ModelState } from "@permitzip/bim-kernel";
import type { Solid } from "./native-geometry";

/**
 * A plant described as a stack of drums is drawn as one crown: round, or in
 * tiers of boughs when the drums narrow to a point. This is for every view that
 * doesn't draw the leaves themselves (`tufts.ts`), which lie on the drums.
 * Which bodies are leaves is what their material says (`textures.tufts`),
 * whoever made it, and nothing stored changes: a crown fills the box its drums
 * fill, with no more triangles than they have.
 */

/** A drum this many times as high as it is wide is a stem. */
const STEM = 2.5;
/** How many sides a crown has, and what one drum costs: 48 triangles. */
const SIDES = 16, RINGS_PER_DRUM = 48 / (2 * SIDES);
/** How far the side of a round crown goes in and out, of its radius, and how far a pointed one's boughs do. */
const UNEVEN = 0.13, BOUGHS = 0.16;
/** Drums that don't quite touch still make one crown, metres. */
const GAP_M = 0.02;

interface Drum {
  readonly solid: Solid;
  readonly at: number;
}

const isDrum = (s: Solid) => s.shape === "cylinder" && s.vertical === true;
const wide = ({ solid }: Drum) => solid.size[1];
const low = ({ solid }: Drum) => solid.center[1] - solid.size[0] / 2;
const high = ({ solid }: Drum) => solid.center[1] + solid.size[0] / 2;
const apart = (a: Drum, b: Drum) => Math.hypot(a.solid.center[0] - b.solid.center[0], a.solid.center[2] - b.solid.center[2]);
const touch = (a: Drum, b: Drum) => apart(a, b) < (wide(a) + wide(b)) / 2 && low(a) < high(b) + GAP_M && low(b) < high(a) + GAP_M;

/** `solids` as `modelSolids` lists them, element by element, with the plants among them as crowns. */
export function withCrowns(solids: Solid[], elements: ModelState["elements"]): Solid[] {
  const out: Solid[] = [];
  for (let from = 0, to = 0; from < solids.length; from = to) {
    const id = solids[from]?.elementId;
    while (to < solids.length && solids[to]?.elementId === id) to++;
    // Every body in the model passes here on each redraw. Only a part of several can be a plant.
    if (to - from > 1 && id !== undefined && elements[id]?.kind === "part") {
      for (const solid of crownsOf(solids.slice(from, to), elements)) out.push(solid);
      continue;
    }
    for (let i = from; i < to; i++) {
      const solid = solids[i];
      if (solid) out.push(solid);
    }
  }
  return out;
}

/** `solids` of one element, with its stacks of leafy drums as crowns and the stems of those in their own bark. */
function crownsOf(solids: Solid[], elements: ModelState["elements"]): Solid[] {
  if (solids.length < 2) return solids;
  const byMaterial = new Map<string, Drum[]>();
  solids.forEach((solid, at) => {
    if (solid.materialId === undefined || !isDrum(solid)) return;
    const own = byMaterial.get(solid.materialId);
    if (own) own.push({ solid, at });
    else byMaterial.set(solid.materialId, [{ solid, at }]);
  });
  let out: (Solid | null)[] | null = null;
  for (const [materialId, all] of byMaterial) {
    if (all.length < 2) continue;
    const tufts = (all[0]?.solid.finish ?? materialIn(elements, materialId))?.textures?.tufts;
    if (!tufts) continue;
    const isStem = ({ solid }: Drum) => solid.size[0] > STEM * solid.size[1];
    const stacks = stacksOf(all.filter((drum) => !isStem(drum)));
    if (stacks.length === 0) continue;
    out ??= [...solids];
    for (const stack of stacks) {
      for (const { at } of stack) out[at] = null;
      const first = Math.min(...stack.map(({ at }) => at));
      out[first] = crownOf(stack, solids);
    }
    if (tufts.stem === undefined || !materialIn(elements, tufts.stem)) continue;
    for (const drum of all.filter(isStem)) {
      const { finish: _leaves, ...solid } = drum.solid;
      out[drum.at] = { ...solid, materialId: tufts.stem };
    }
  }
  return out ? out.filter((s) => s !== null) : solids;
}

/** Two drums or more that touch, about the axis of the widest. One that stands beyond that is left as it is. */
function stacksOf(drums: readonly Drum[]): Drum[][] {
  const left = [...drums].sort((a, b) => wide(b) - wide(a)), stacks: Drum[][] = [];
  for (let widest = left.shift(); widest; widest = left.shift()) {
    const stack = [widest];
    for (let i = 0; i < stack.length; i++) {
      const from = stack[i];
      for (let k = left.length - 1; from && k >= 0; k--) {
        const drum = left[k];
        if (drum && apart(widest, drum) <= wide(widest) / 2 && touch(from, drum)) stack.push(...left.splice(k, 1));
      }
    }
    if (stack.length > 1) stacks.push(stack);
  }
  return stacks;
}

type CrownMesh = Pick<Solid, "size"> & { readonly mesh: NonNullable<Solid["mesh"]> };
/** Plants of one kind and size share one shape, wherever and however they stand. */
const known = new Map<string, CrownMesh>();
const MOST_KNOWN = 500;
const round = (v: number) => Math.round(v * 1e4) / 1e4;

function crownOf(stack: readonly Drum[], solids: readonly Solid[]): Solid {
  const { solid: widest } = stack[0] ?? { solid: undefined };
  if (!widest) throw new Error("A crown needs drums.");
  const [x, , z] = widest.center, base = Math.min(...stack.map(low)), { yaw } = widest;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  // The drums in the plant's own frame, to a tenth of a millimetre, or the same plant in two places would be two shapes.
  const local = stack.map((drum): LocalDrum => {
    const dx = drum.solid.center[0] - x, dz = drum.solid.center[2] - z;
    return [round(dx * cos - dz * sin), round(dx * sin + dz * cos), round(low(drum) - base), round(high(drum) - base), round(wide(drum) / 2)];
  }).sort((a, b) => a[2] - b[2] || b[4] - a[4] || a[0] - b[0] || a[1] - b[1]);
  const key = local.join("|");
  let crown = known.get(key);
  if (!crown) {
    if (known.size >= MOST_KNOWN) known.clear();
    known.set(key, (crown = crownMesh(local)));
  }
  const { vertical: _upright, ...body } = widest;
  const asset = stack.map(({ at }) => solids[at]).find((s) => s?.visualAsset);
  return {
    ...body, shape: "mesh", center: [x, base, z], ...crown,
    ...(asset?.visualAsset ? { visualAsset: asset.visualAsset } : {}),
    ...(asset?.visualAnchor ? { visualAnchor: asset.visualAnchor } : {}),
  };
}

/** x and z of its axis, its foot, its top and its radius, metres. */
type LocalDrum = readonly [x: number, z: number, low: number, high: number, radius: number];

/** How far the drums reach at height `y` in the direction `turn`. */
function reachAt(drums: readonly LocalDrum[], y: number, turn: number): number {
  const cos = Math.cos(turn), sin = Math.sin(turn);
  let most = 0;
  for (const [x, z, from, to, radius] of drums) {
    if (y < from || y > to) continue;
    const along = x * cos + z * sin, inside = radius * radius - (x * x + z * z - along * along);
    if (inside > 0) most = Math.max(most, along + Math.sqrt(inside));
  }
  return most;
}

/** A number from -1 to 1 for each corner, the same in every crown. */
function roll(ring: number, side: number): number {
  const n = Math.sin(ring * 127.1 + side * 311.7) * 43758.5453;
  return (n - Math.floor(n)) * 2 - 1;
}

/** Widest near the foot and narrow at the top, like a fir. */
function isPointed(drums: readonly LocalDrum[], height: number): boolean {
  const widest = drums.reduce((a, b) => (b[4] > a[4] ? b : a)), top = drums.reduce((a, b) => (b[3] > a[3] ? b : a));
  return widest[2] < height / 4 && top[4] < widest[4] * 0.3;
}

function crownMesh(drums: readonly LocalDrum[]): CrownMesh {
  const height = Math.max(...drums.map((d) => d[3])), pointed = isPointed(drums, height);
  // A pointed crown is made of tiers, a wide ring and a narrow one for each.
  const most = Math.floor(drums.length * RINGS_PER_DRUM), rings = pointed ? most - (most % 2) : most;
  const points: number[] = [0, pointed ? height * 0.04 : 0, 0];
  // Each ring has the reach of what is about it.
  const about = Math.max(height / rings, height / drums.length / 2), looks = 9;
  for (let ring = 0; ring < rings; ring++) {
    const tier = Math.floor(ring / 2), narrow = ring % 2 === 1, tiers = rings / 2;
    // The rings of a round crown lie closer together at the foot and the top, where it turns in.
    const y = pointed ? (height * (tier + (narrow ? 0.72 : 0))) / tiers : (height * (1 - Math.cos((Math.PI * (ring + 1)) / (rings + 1)))) / 2;
    for (let side = 0; side < SIDES; side++) {
      const turn = ((side + (ring % 2) / 2) * 2 * Math.PI) / SIDES;
      let reach = 0;
      if (pointed) reach = reachAt(drums, Math.min(height * 0.99, y + height * 0.01), turn) * (narrow ? 0.62 : 1 - BOUGHS * (side % 2) + (BOUGHS / 2) * roll(ring, side));
      else {
        for (let k = 0; k < looks; k++) reach += reachAt(drums, y + about * ((k + 0.5) / looks - 0.5) * 2, turn) / looks;
        reach *= 1 + UNEVEN * (0.45 * Math.sin(4 * turn + 2.3 * ring) + 0.55 * roll(ring, side));
      }
      const droop = pointed && !narrow ? (side % 2) * (height / tiers) * 0.18 : 0;
      points.push(reach * Math.cos(turn), y + droop, reach * Math.sin(turn));
    }
  }
  points.push(0, height, 0);
  const whole = (of: number, sign: number) => sign * Math.max(...drums.map((d) => sign * (d[of] ?? 0) + d[4]));
  const [x, z] = [0, 2].map((axis): readonly [number, number] => {
    const all = points.filter((_, i) => i % 3 === axis), lo = Math.min(...all), hi = Math.max(...all), of = axis / 2;
    const from = whole(of, -1), scale = (whole(of, 1) - from) / (hi - lo || 1);
    for (let i = axis; i < points.length; i += 3) points[i] = from + ((points[i] ?? 0) - lo) * scale;
    return [from, whole(of, 1)];
  });
  const indices: number[] = [], at = (ring: number, side: number) => 1 + ring * SIDES + (side % SIDES), top = 1 + rings * SIDES;
  for (let side = 0; side < SIDES; side++) {
    indices.push(0, at(0, side), at(0, side + 1), top, at(rings - 1, side + 1), at(rings - 1, side));
    for (let ring = 0; ring + 1 < rings; ring++) {
      const [a, b, c, d] = [at(ring, side), at(ring, side + 1), at(ring + 1, side), at(ring + 1, side + 1)];
      // Every other ring is turned half a side.
      if (ring % 2 === 0) indices.push(a, c, b, b, c, d);
      else indices.push(a, d, b, a, c, d);
    }
  }
  const width = (span: readonly [number, number] | undefined) => (span ? span[1] - span[0] : 0);
  return { size: [width(x), height, width(z)], mesh: { positions: new Float32Array(points), indices: new Uint32Array(indices), soft: true } };
}
