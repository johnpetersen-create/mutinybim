// SPDX-License-Identifier: Apache-2.0
import { planGridCells, type PlanPoint } from "@permitzip/bim-kernel";
import { convert, qty, type Quantity } from "@permitzip/bim-units";
import type { RoomDomain } from "./room-domain";
import type { Point2M } from "./room-shell";

export function angledFootprint(domain: Pick<RoomDomain, "footprintM">): boolean {
  return domain.footprintM.some(([x,y],i,ring) => {
    const q = ring[(i+1) % ring.length];
    return q && Math.abs(q[0]-x) > 1e-9 && Math.abs(q[1]-y) > 1e-9;
  });
}

export function fittedEdges(domain: RoomDomain, widths: readonly (readonly number[])[]) {
  if (widths.length !== 3 || widths.some(ws => !ws.length) || widths.reduce((n,ws) => n*ws.length,1) > 50000) {
    throw Error("Check the fitted grid and the 50,000 cell limit.");
  }
  return widths.map((row,d) => {
    const edges = [0];
    let next = 0;
    for (const w of row) {
      if (!Number.isFinite(w) || w <= 0) throw Error("Use positive cell widths.");
      next += w;
      edges.push(next);
    }
    const cuts = domain.cutsM[d];
    if (!cuts || Math.abs(next-(cuts.at(-1) ?? NaN)) > 1e-7 ||
        !cuts.every(cut => edges.some(e => Math.abs(e-cut) <= 1e-7))) {
      throw Error("Fit all room and obstruction edges to grid planes.");
    }
    return edges;
  });
}

export interface RoomColumn {
  /** Local counter-clockwise base of a vertical prism. Do not repeat the first vertex. */
  readonly polygonM: readonly Point2M[];
  readonly areaM2: Quantity<"area">;
  readonly centreM: Point2M;
}

const pointM = ({x,y}: PlanPoint): Point2M => [qty("length",x,"mm"),qty("length",y,"mm")];

/** One prism per active XY position, in x-fast order, before subtracting
 * furniture by height. All footprint vertices are grid breaks. Each row
 * therefore intersects only whole bands of the kernel trapezoid map. */
export function domainColumns(domain: RoomDomain, widths: readonly (readonly number[])[]): (RoomColumn | null)[] {
  const [xs,ys] = fittedEdges(domain,widths).map(row => row.map(v => convert(v,"m","mm")));
  if (!xs || !ys) throw Error("Check the plan grid.");
  if (domain.footprintM.length > 64 && angledFootprint(domain)) throw Error("Use an angled footprint with at most 64 corners.");
  const outline = domain.footprintM.map(([x,y]) => ({x:convert(x,"m","mm"),y:convert(y,"m","mm")}));
  return planGridCells(outline,xs,ys).map(cell => cell && ({
    polygonM:cell.polygon.map(pointM),areaM2:qty("area",cell.areaMm2,"mm2"),centreM:pointM(cell.centroid),
  }));
}

/** Neighbouring grid indices alone cannot establish air connectivity on
 * opposite sides of a recess. Require a common edge with reversed winding. */
export function shareColumnFace(a: RoomColumn, b: RoomColumn): boolean {
  const same = (p: Point2M, q: Point2M | undefined) =>
    q && Math.abs(p[0]-q[0]) < 1e-9 && Math.abs(p[1]-q[1]) < 1e-9;
  return a.polygonM.some((p,i,left) => b.polygonM.some((q,j,right) =>
    same(p,right[(j+1)%right.length]) && same(q,left[(i+1)%left.length])));
}
