// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type ClassPlanGraphicsRow, type ClassSolidPart, type ClassSolidsRow, type PlanGraphic, type Vec2 } from "@permitzip/bim-kernel";
import type { PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { CONNECTOR_CATALOG_CLASS } from "./connector-catalog";
import { CONNECTOR_CLASS, CONNECTORS_DRAWN_KEY, readDrawnConnectors } from "./connector-settings";
import { connectorPlacements, connectorSetOf, type PlacedPoint } from "./connectors-from-model";

/**
 * What a connector set draws. Plan: each connector on its floor's own level as a
 * small filled mark at the connection, and its connection id once per run of
 * members, with "?" where it is not checked and "OVER" where it is over. 3D:
 * a box the size the product states (or a 3 in. marker) at each place: where
 * hardware is, not its shape.
 */

const IN = 25.4;
/** Joists and the girders under them hang at most this far below their level. */
const FRAMING_MM = 900;
const MARKER = [3, 3, 3] as const;
const sizeOf = (d: readonly [number, number, number] | undefined) => (d ?? MARKER).map((v) => v * IN) as [number, number, number];

/** Centre x, y, base z, direction in degrees, length, width and height, mm: what a box needs. */
function boxes(placements: ReturnType<typeof connectorPlacements>): number[][] {
  return placements.flatMap((c) => c.points.map((p) => {
    const [l, w, h] = sizeOf(c.product.drawn);
    // On the carried member, from its end inwards; under a post's top.
    const z = p.kind === "post_top" || (p.kind === "wall_tie" && p.id.endsWith("/top")) ? p.z - h : p.z;
    return [p.at.x + (p.dir.x * l) / 2, p.at.y + (p.dir.y * l) / 2, z, (Math.atan2(p.dir.y, p.dir.x) * 180) / Math.PI, l, w, h].map((v) => Math.round(v * 10) / 10);
  }));
}

export const CONNECTOR_BODY: ClassSolidsRow = {
  classId: CONNECTOR_CLASS, label: "Wood connectors",
  solids(el, ctx) {
    const drawn = readDrawnConnectors(el);
    return (drawn ?? boxes(connectorPlacements(ctx.elements, el))).map(([x = 0, y = 0, z = 0, deg = 0, l = 0, w = 0, h = 0]): ClassSolidPart => {
      const c = Math.cos((deg * Math.PI) / 180);
      const s = Math.sin((deg * Math.PI) / 180);
      const at = (u: number, v: number): Vec2 => ({ x: x + u * c - v * s, y: y + u * s + v * c });
      return { shape: { form: "prism", category: "structure", role: "architecture", outline: [at(-l / 2, -w / 2), at(l / 2, -w / 2), at(l / 2, w / 2), at(-l / 2, w / 2)], z0: z, z1: z + h } };
    });
  },
};

export const CONNECTOR_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: CONNECTOR_CLASS, label: "Wood connectors",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    const read = connectorSetOf(ctx.elements, el, ctx.unitSystem ?? "imperial");
    if (!read) return [];
    // A floor's framing plan is its own level's: from FRAMING_MM under this level to as far under the next one up.
    const here = ctx.elements[ctx.levelId];
    const base = here?.kind === "level" ? here.elevationMm : 0;
    const next = elementsOfKind(ctx.elements, "level").flatMap((l) => (l.kind === "level" && l.elevationMm > base + 1 ? [l.elevationMm] : [])).sort((a, b) => a - b)[0] ?? Infinity;
    const shown = (p: PlacedPoint) => p.z >= base - FRAMING_MM && p.z < next - FRAMING_MM;
    const out: PlanGraphic[] = [];
    for (const c of read.connections) {
      const pts = c.points.filter(shown);
      for (const p of pts) out.push({ form: "rect", center: { x: p.at.x + p.dir.x * 38, y: p.at.y + p.dir.y * 38 }, size: { x: 76, y: 76 }, pen: c.product ? "cut" : "thin" });
      const mid = pts[Math.floor(pts.length / 2)];
      if (mid) out.push({ form: "text", at: mid.at, text: `${c.id}${pts.length > 1 ? ` (${pts.length})` : ""}${c.status === "over" ? " OVER" : c.status === "ok" ? "" : " ?"}`, heightMm: 1.6, rotationDeg: 0, anchor: "middle", bold: c.status !== "ok", paperOffsetMm: { x: 0, y: 6 } });
    }
    return out;
  },
};

/** A catalog is a record: it stands on a level and draws nothing. */
export const CONNECTOR_CATALOG_PLAN_GRAPHICS: ClassPlanGraphicsRow = { classId: CONNECTOR_CATALOG_CLASS, label: "Connector catalog", planGraphics: () => [] };

/** A guest gets the boxes: no product, rating, load or source. */
export const CONNECTOR_PLAY_VALUES: PlayValuesRow = {
  id: "structural.wood_connectors", keys: [],
  forClass: {
    classId: CONNECTOR_CLASS, keys: [CONNECTORS_DRAWN_KEY],
    read(el, elements): Record<string, string> {
      const at = boxes(connectorPlacements(elements, el));
      return at.length ? { [CONNECTORS_DRAWN_KEY]: JSON.stringify(at) } : {};
    },
  },
};
