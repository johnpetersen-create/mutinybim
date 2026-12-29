import { elementsOfKind, isVerticalLeg, levelElevationOf, nominalInOf, serviceOf, type BimElement, type RunSegment } from "@permitzip/bim-kernel";

type Elements = Readonly<Record<string, BimElement>>;
const MM_PER_IN = 25.4;
const GRID_MM = 1000;
/** A vent pipe end this close to a drain's centre line (beyond the drain's own radius) is joined to it. */
const TAP_TOL_MM = 50;

export interface P3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export const dist = (a: P3, b: P3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const lerp = (a: P3, b: P3, t: number): P3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

export interface SegInfo {
  readonly seg: RunSegment;
  readonly kind: "drain" | "vent";
  readonly a: P3;
  readonly b: P3;
  readonly len: number;
  readonly vertical: boolean;
  readonly nominalIn: number;
  /** Fittings hosted on the pipe, by distance from its start. */
  readonly hosted: readonly { readonly id: string; readonly s: number }[];
}

/** A vent pipe end that lies on a drain without a link (two runs drawn to the same point). */
export interface Tap {
  readonly ventSegId: string;
  readonly end: "start" | "end";
  readonly drainSegId: string;
  readonly s: number;
  readonly at: P3;
}

function distToPipe(p: P3, pipe: SegInfo): number {
  const { a, b, len } = pipe;
  const t = len < 1e-6 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y) + (p.z - a.z) * (b.z - a.z)) / (len * len)));
  return dist(p, lerp(a, b, t));
}

/** One spatial index per immutable model, shared by the layout, circuit and stack checks. */
class VentPipeIndex {
  readonly segs = new Map<string, SegInfo>();
  readonly vents: RunSegment[] = [];
  readonly tapsOnDrain = new Map<string, Tap[]>();
  readonly tapOfVentEnd = new Map<string, Tap>();
  private readonly systemKinds = new Map<string, "drain" | "vent" | "other">();

  constructor(private readonly els: Elements) {
    this.indexSegments();
    this.indexTaps();
  }

  kindOfSystem(systemId: string): "drain" | "vent" | "other" {
    let k = this.systemKinds.get(systemId);
    if (!k) {
      const sys = this.els[systemId];
      k = sys?.kind !== "mep_system" ? "other" : sys.systemKind === "sanitary" || sys.systemKind === "grease_waste" ? "drain" : serviceOf(sys.systemKind) === "vent" ? "vent" : "other";
      this.systemKinds.set(systemId, k);
    }
    return k;
  }

  worldZ(levelId: string, z: number): number {
    return levelElevationOf(this.els, levelId) + z;
  }

  private ventGrid: Map<string, SegInfo[]> | null = null;

  /** The vent pipes a point stands on: an end drawn to another vent pipe with no link between them. The cells are filled on first use. */
  ventPipesAt(p: P3): readonly SegInfo[] {
    const cell = (x: number, y: number) => `${Math.floor(x / GRID_MM)}:${Math.floor(y / GRID_MM)}`;
    if (!this.ventGrid) {
      this.ventGrid = new Map();
      for (const info of this.segs.values()) {
        if (info.kind !== "vent") continue;
        const steps = Math.max(1, Math.ceil(info.len / GRID_MM));
        for (const key of new Set(Array.from({ length: steps + 1 }, (_, i) => lerp(info.a, info.b, i / steps)).map((q) => cell(q.x, q.y)))) {
          const list = this.ventGrid.get(key);
          if (list) list.push(info);
          else this.ventGrid.set(key, [info]);
        }
      }
    }
    const found = new Set<SegInfo>();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const info of this.ventGrid.get(cell(p.x + dx * GRID_MM, p.y + dy * GRID_MM)) ?? []) {
          if (distToPipe(p, info) <= TAP_TOL_MM + (info.nominalIn * MM_PER_IN) / 2) found.add(info);
        }
      }
    }
    return [...found];
  }

  private indexSegments(): void {
    for (const seg of elementsOfKind(this.els, "run_segment")) {
      if (seg.domain !== "pipe") continue;
      const kind = this.kindOfSystem(seg.systemId);
      if (kind === "other") continue;
      if (kind === "vent") this.vents.push(seg);
      const a: P3 = { x: seg.start.x, y: seg.start.y, z: this.worldZ(seg.levelId, seg.start.z) };
      const b: P3 = { x: seg.end.x, y: seg.end.y, z: this.worldZ(seg.levelId, seg.end.z) };
      const hosted: { id: string; s: number }[] = [];
      for (const id of seg.branches) {
        const fit = this.els[id];
        if (fit?.kind === "run_fitting" && fit.host) hosted.push({ id, s: fit.host.s });
      }
      hosted.sort((x, y) => x.s - y.s || (x.id < y.id ? -1 : 1));
      this.segs.set(seg.id, { seg, kind, a, b, len: dist(a, b), vertical: isVerticalLeg({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }), nominalIn: nominalInOf(seg.size), hosted });
    }
  }

  /** Vent pipe ends that sit on a drain with no link between them. */
  private indexTaps(): void {
    const grid = new Map<string, string[]>();
    const cell = (x: number, y: number) => `${Math.floor(x / GRID_MM)}:${Math.floor(y / GRID_MM)}`;
    const openVentEnds: { info: SegInfo; end: "start" | "end" }[] = [];
    for (const info of this.segs.values()) {
      if (info.kind === "vent") {
        for (const end of ["start", "end"] as const) if (!info.seg.links[end]) openVentEnds.push({ info, end });
        continue;
      }
      const steps = Math.max(1, Math.ceil(info.len / GRID_MM));
      let last = "";
      for (let i = 0; i <= steps; i++) {
        const p = lerp(info.a, info.b, i / steps);
        const key = cell(p.x, p.y);
        if (key === last) continue;
        last = key;
        const list = grid.get(key);
        if (list) list.push(info.seg.id);
        else grid.set(key, [info.seg.id]);
      }
    }
    for (const { info, end } of openVentEnds) {
      const p = end === "start" ? info.a : info.b;
      let best: Tap | null = null;
      let bestD = Infinity;
      let tied = false;
      const cx = Math.floor(p.x / GRID_MM);
      const cy = Math.floor(p.y / GRID_MM);
      const seen = new Set<string>();
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const id of grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
            if (seen.has(id)) continue;
            seen.add(id);
            const d = this.segs.get(id) as SegInfo;
            const t = d.len < 1e-6 ? 0 : Math.max(0, Math.min(1, ((p.x - d.a.x) * (d.b.x - d.a.x) + (p.y - d.a.y) * (d.b.y - d.a.y) + (p.z - d.a.z) * (d.b.z - d.a.z)) / (d.len * d.len)));
            const q = lerp(d.a, d.b, t);
            const away = dist(p, q);
            if (away > TAP_TOL_MM + (d.nominalIn * MM_PER_IN) / 2) continue;
            // Equally close drains give no evidence of which one the open end serves.
            if (Math.abs(away - bestD) <= 1e-6) tied = true;
            else if (away < bestD) {
              tied = false;
              bestD = away;
              best = { ventSegId: info.seg.id, end, drainSegId: id, s: t * d.len, at: q };
            }
          }
        }
      }
      if (!best || tied) continue;
      this.tapOfVentEnd.set(`${info.seg.id}:${end}`, best);
      const list = this.tapsOnDrain.get(best.drainSegId);
      if (list) list.push(best);
      else this.tapsOnDrain.set(best.drainSegId, [best]);
    }
  }
}

const cache = new WeakMap<Elements, VentPipeIndex>();

export function ventPipeIndex(els: Elements): VentPipeIndex {
  let index = cache.get(els);
  if (!index) {
    index = new VentPipeIndex(els);
    cache.set(els, index);
  }
  return index;
}
