import type { ImportExtrusion, ImportPoint } from "@permitzip/bim-kernel";

/** A notch, slot or rebate a slab may have and still read as its outline: every corner this near its bottom or top, mm. */
const MESH_NOTCH_DEPTH_MM = 20;
/** A notch may never exceed this share of the slab's total thickness (protects thin screeds and panels). */
const MESH_NOTCH_DEPTH_RATIO = 0.2;
/** A notched slab's corners may stand this far outside its outline (a rebate or slot along its edge), mm. */
const MESH_NOTCH_WIDTH_MM = 10;
/** A notched slab's notches may take this share of the prism read for it, at most. */
const MESH_NOTCH_VOLUME = 0.03;
const MESH_PRISM_MM = 0.5;

export interface NotchedPrismFace {
  readonly loops: readonly (readonly ImportPoint[])[];
  readonly normal: ImportPoint;
}

/**
 * How far the head of a side may stand from over its foot and the side still count as upright, mm: as far as a notch
 * may already reach past the outline (`MESH_NOTCH_WIDTH_MM`), so a lean squared off is never moved further than a
 * notch filled in. File noise is hundredths of a millimetre; an edge cut on a slant (a hip, a bevel) leans tens to
 * hundreds of millimetres, and is the slab's own shape.
 */
const MESH_LEAN_MM = MESH_NOTCH_WIDTH_MM;

/** Whether a face taller than a notch is out of upright: its head further than `MESH_LEAN_MM` from over its foot. */
function leans(f: NotchedPrismFace, maxNotchDepth: number): boolean {
  const zs = f.loops.flat().map((p) => p.z);
  const height = Math.max(...zs) - Math.min(...zs);
  return height > maxNotchDepth && height * Math.abs(f.normal.z) > MESH_LEAN_MM * Math.hypot(f.normal.x, f.normal.y);
}

/**
 * A closed shell that is one flat footprint pushed straight up but for shallow notches, slots and rebates cut into
 * it, as the prism without them: its larger flat cap (the bottom or the top, one face, holes and all) is the outline,
 * every corner is within `min(MESH_NOTCH_DEPTH_MM, thickness * MESH_NOTCH_DEPTH_RATIO)` of the bottom or the top,
 * every corner is over that outline or within `MESH_NOTCH_WIDTH_MM` of its edge, no side taller than a notch leans
 * (a slanted edge is the slab's own shape, not a notch to fill), and the shell's own volume
 * (origin-shifted for georeferenced coordinates) is within `MESH_NOTCH_VOLUME` of the prism's.
 */
export function notchedPrismFromFaces(faces: readonly NotchedPrismFace[], volumeFaces: readonly NotchedPrismFace[] = faces): ImportExtrusion | string {
  const all = faces.flatMap((f) => f.loops.flat());
  if (all.length === 0) return "a face that couldn't be read";
  const zMin = Math.min(...all.map((p) => p.z));
  const zMax = Math.max(...all.map((p) => p.z));
  const thickness = zMax - zMin;
  if (!(thickness > 1)) return "flat";
  const maxNotchDepth = Math.min(MESH_NOTCH_DEPTH_MM, thickness * MESH_NOTCH_DEPTH_RATIO);
  const zs = (f: NotchedPrismFace) => f.loops.flat().map((p) => p.z);
  const lying = faces.filter((f) => Math.max(...zs(f)) - Math.min(...zs(f)) <= MESH_PRISM_MM);
  // Every corner near the bottom or the top: a step, pocket or channel reaching deeper isn't a notch.
  if (!all.every((p) => p.z - zMin <= maxNotchDepth || zMax - p.z <= maxNotchDepth)) return "a step deeper than a notch";
  if (faces.some((f) => leans(f, maxNotchDepth))) return "a side that isn't upright";
  const area = (loop: readonly ImportPoint[]): number =>
    Math.abs(
      loop.reduce((sum, p, i) => {
        const q = loop[(i + 1) % loop.length] as ImportPoint;
        return sum + p.x * q.y - q.x * p.y;
      }, 0),
    ) / 2;
  const capArea = (f: NotchedPrismFace): number => area(f.loops[0] as readonly ImportPoint[]) - f.loops.slice(1).reduce((n, l) => n + area(l), 0);
  const caps = (z: number) => lying.filter((f) => Math.abs((zs(f)[0] as number) - z) <= MESH_PRISM_MM);
  const sum = (fs: readonly NotchedPrismFace[]): number => fs.reduce((n, f) => n + capArea(f), 0);
  const [bottom, top] = [caps(zMin), caps(zMax)];
  const cap = sum(bottom) >= sum(top) ? bottom : top;
  if (cap.length !== 1) return "a bottom or top in several pieces";
  const [outline, ...holes] = (cap[0] as NotchedPrismFace).loops.map((l) => l.map((p) => ({ x: p.x, y: p.y, z: zMin })));
  if (!outline) return "a face that couldn't be read";
  const inLoop = (p: ImportPoint, loop: readonly ImportPoint[]): boolean =>
    loop.reduce((odd, s, i) => {
      const e = loop[(i + 1) % loop.length] as ImportPoint;
      return (s.y > p.y) !== (e.y > p.y) && p.x < s.x + ((p.y - s.y) * (e.x - s.x)) / (e.y - s.y) ? !odd : odd;
    }, false);
  const nearLoop = (p: ImportPoint, loop: readonly ImportPoint[]): boolean =>
    loop.some((s, i) => {
      const e = loop[(i + 1) % loop.length] as ImportPoint;
      const l = Math.hypot(e.x - s.x, e.y - s.y);
      const t = l < 1e-9 ? 0 : Math.max(0, Math.min(l, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / l));
      const [x, y] = l < 1e-9 ? [s.x, s.y] : [s.x + ((e.x - s.x) * t) / l, s.y + ((e.y - s.y) * t) / l];
      return Math.hypot(x - p.x, y - p.y) <= MESH_NOTCH_WIDTH_MM;
    });
  const over = (p: ImportPoint): boolean => (inLoop(p, outline) && !holes.some((h) => inLoop(p, h))) || [outline, ...holes].some((l) => nearLoop(p, l));
  if (!all.every(over)) return "corners outside its outline";
  // The divergence theorem (shifted to the first corner so far-from-origin georeferenced coordinates keep precision).
  const origin = all[0] as ImportPoint;
  const volume = Math.abs(
    volumeFaces.reduce((v, f) => {
      const p = f.loops[0]?.[0] as ImportPoint;
      return v + (f.normal.x * (p.x - origin.x) + f.normal.y * (p.y - origin.y) + f.normal.z * (p.z - origin.z)) / 3;
    }, 0),
  );
  const prism = capArea(cap[0] as NotchedPrismFace) * thickness;
  if (!(prism > 0) || Math.abs(prism - volume) > MESH_NOTCH_VOLUME * prism) return "notches that take more than a notch's share of it";
  return { base: outline, along: { x: 0, y: 0, z: thickness }, ...(holes.length > 0 ? { holes } : {}) };
}
