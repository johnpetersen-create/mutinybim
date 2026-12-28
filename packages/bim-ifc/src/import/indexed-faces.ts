import type { ReadEntity, StepToken } from "../read";
import type { GeometryReader } from "./geometry";
import { overLimit } from "./mesh-faces";

const unreadable = "a face that couldn't be read";
const tooMany = (n: number, limit: number) => overLimit(n, "face corners", limit, "read as faces", "minimum");

/**
 * Local coordinates and zero-based loops for one STEP item. A prism fit and a
 * mesh file use different frames and budgets. Decode only complete faces up to
 * the caller's budget, then resume there if the next caller can read more.
 */
export class IndexedFaces {
  readonly positionsMm: Float64Array;
  readonly faces: { outer: number[]; holes?: number[][] }[] = [];
  largestFace = 0;
  // The exact mesh reader has stricter STEP requirements than the prism fitter.
  // Leave noncanonical inputs to that reader, including unused malformed slots.
  canonical = true;
  private corners = 0;
  private readonly pn: readonly StepToken[] | undefined;

  constructor(
    private readonly reader: GeometryReader,
    readonly source: ReadEntity,
    private readonly refs: readonly StepToken[],
    private readonly triangles: boolean,
  ) {
    const list = reader.entity(source.args[0]);
    if (list?.type !== "IFCCARTESIANPOINTLIST3D") this.canonical = false;
    const coords = list?.args[0]?.kind === "list" ? list.args[0].items : [];
    this.positionsMm = new Float64Array(3 * coords.length);
    for (let i = 0; i < coords.length; i++) {
      const row = coords[i];
      const xyz = row?.kind === "list" ? row.items : [];
      if (xyz.length !== 3) this.canonical = false;
      for (let axis = 0; axis < 3; axis++) this.positionsMm[3 * i + axis] = (reader.num(xyz[axis]) ?? NaN) * reader.scale;
    }
    const pn = source.args[triangles ? 4 : 3];
    if (pn && pn.kind !== "list" && pn.kind !== "null") this.canonical = false;
    this.pn = pn?.kind === "list" ? pn.items : undefined;
  }

  private loop(token: StepToken | undefined, previous: number, limit: number): number[] | string {
    const items = token?.kind === "list" ? token.items : [];
    if (previous + items.length > limit) return tooMany(previous + items.length, limit);
    if (items.length < 3 || (this.triangles && items.length !== 3)) return unreadable;
    const ring: number[] = [];
    for (const item of items) {
      const raw = this.reader.num(item);
      if (raw === null || !Number.isInteger(raw) || raw < 1) return unreadable;
      const at = this.pn ? this.reader.num(this.pn[raw - 1]) : raw;
      if (at === null || !Number.isInteger(at) || at < 1 || at > this.positionsMm.length / 3) return unreadable;
      const i = 3 * (at - 1);
      if (!Number.isFinite(this.positionsMm[i]) || !Number.isFinite(this.positionsMm[i + 1]) || !Number.isFinite(this.positionsMm[i + 2])) return unreadable;
      ring.push(at - 1);
    }
    return ring;
  }

  read(limit: number): IndexedFaces | string {
    // A narrower request still reports the first loop that exceeds its limit.
    if (this.corners > limit) {
      let count = 0;
      for (const face of this.faces) {
        count += face.outer.length;
        if (count > limit) return tooMany(count, limit);
        for (const hole of face.holes ?? []) {
          count += hole.length;
          if (count > limit) return tooMany(count, limit);
        }
      }
    }
    for (let i = this.faces.length; i < this.refs.length; i++) {
      const ref = this.refs[i];
      const face = this.triangles ? null : this.reader.entity(ref);
      if (!this.triangles && face?.type !== "IFCINDEXEDPOLYGONALFACE" && face?.type !== "IFCINDEXEDPOLYGONALFACEWITHVOIDS") return unreadable;
      if (face?.type === "IFCINDEXEDPOLYGONALFACE" && face.args[1]?.kind === "list") this.canonical = false;
      const outer = this.loop(face ? face.args[0] : ref, this.corners, limit);
      if (typeof outer === "string") return outer;
      let size = outer.length;
      let holes: number[][] | undefined;
      if (face?.type === "IFCINDEXEDPOLYGONALFACEWITHVOIDS") {
        const inner = face.args[1];
        if (inner?.kind !== "list" || !inner.items.length) return unreadable;
        holes = [];
        for (const item of inner.items) {
          const hole = this.loop(item, this.corners + size, limit);
          if (typeof hole === "string") return hole;
          holes.push(hole);
          size += hole.length;
        }
      }
      this.largestFace = Math.max(this.largestFace, size);
      this.corners += size;
      this.faces.push(holes ? { outer, holes } : { outer });
    }
    return this;
  }
}
