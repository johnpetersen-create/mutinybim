// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, isPlaced, organizationOf, phaseCoversOverlap, type BimElement, type PartTypeDefinition, type Vec2 } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import { planeZ } from "../wood-roof/roof-framing-members";
import { unit, type CfsDeckMember, type CfsPiece } from "./cfs-deck-members";
import { CFS_DECK_PART_KEYS } from "./cfs-deck-settings";
import { cfsMemberClassOf } from "./cfs-member-classes";

// Steel is thin: a tenth of a millimetre would lose a twentieth of a flange.
const r = (v: number) => Math.round(v * 1000) / 1000;
const deg = (x: number, y: number) => Math.round(((Math.atan2(y, x) * 180) / Math.PI) * 1e6) / 1e6;
const material = STRUCTURAL_MATERIAL.galvanizedDeck;

interface PartPlan { readonly name: string; readonly geometry: PartTypeDefinition["geometry"]; readonly size: [number, number]; readonly centre: [number, number]; readonly position: Vec2; readonly rotationDeg: number; readonly offsetMm: number; readonly mount?: "on_side" }

export function cfsDeckPartPlan(m: CfsDeckMember, levelMm: number): PartPlan {
  const h = m.widthMm / 2;
  const name = `${m.designation} ${Math.round(m.lengthMm)}`;
  if (m.role === "post") {
    const c = { x: (m.outline.reduce((sum, p) => sum + p.x, 0)) / 4, y: (m.outline.reduce((sum, p) => sum + p.y, 0)) / 4 };
    const [p, q, , s] = m.outline as readonly [Vec2, Vec2, Vec2, Vec2];
    const x = unit(p, q);
    const local = (at: Vec2): [number, number] => [r((at.x - c.x) * x.x + (at.y - c.y) * x.y), r(-(at.x - c.x) * x.y + (at.y - c.y) * x.x)];
    return {
      name, geometry: m.pieces.map((piece) => ({ kind: "extrusion", profile: piece.outline.map(local), z: 0, height: r(m.zMax - m.zMin), material })),
      size: [r(Math.hypot(q.x - p.x, q.y - p.y)), r(Math.hypot(s.x - p.x, s.y - p.y))], centre: [0, 0], position: { x: r(c.x), y: r(c.y) }, rotationDeg: deg(x.x, x.y), offsetMm: r(m.zMin - levelMm),
    };
  }
  const d = unit(m.a, m.b);
  const left = { x: -d.y, y: d.x };
  const L = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
  const across = (p: Vec2) => (p.x - m.a.x) * left.x + (p.y - m.a.y) * left.y;
  const cross = m.top.rise.x * left.x + m.top.rise.y * left.y;
  const at = (piece: CfsPiece, z: number, p: Vec2) => planeZ({ at: piece.tilt?.at ?? p, z, rise: piece.tilt?.rise ?? { x: 0, y: 0 } }, p);
  const low = Math.min(...m.pieces.flatMap((piece) => piece.outline.map((p) => at(piece, piece.z0, p))));
  if (m.skew) {
    // Level, with an end cut at an angle in plan: each flat is its own plan shape, raised.
    const local = (p: Vec2): [number, number] => [r((p.x - m.a.x) * d.x + (p.y - m.a.y) * d.y), r(across(p))];
    const xs = m.outline.map((p) => local(p)[0]);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    return {
      name, geometry: m.pieces.map((piece) => ({ kind: "extrusion", profile: piece.outline.map(local), z: r(piece.z0 - low), height: r(piece.z1 - piece.z0), material })),
      size: [r(x1 - x0), r(2 * h)], centre: [r((x0 + x1) / 2), 0], position: { x: r(m.a.x), y: r(m.a.y) }, rotationDeg: deg(d.x, d.y), offsetMm: r(low - levelMm),
    };
  }
  if (Math.abs(cross) > 1e-6 && Math.abs(m.slope) < 1e-6) {
    // A strap across a slope lies along its length, its section tilted: local x from -L to 0, from the end at b.
    return {
      name, geometry: m.pieces.map((piece) => {
        const [s0, s1] = [Math.min(...piece.outline.map(across)), Math.max(...piece.outline.map(across))];
        const z = (v: number, s: number) => r(at(piece, v, { x: m.a.x + left.x * s, y: m.a.y + left.y * s }) - low);
        // Turned end for end, left of a to b is the other way.
        return { kind: "extrusion", profile: [[z(piece.z0, s0), r(-s0)], [z(piece.z0, s1), r(-s1)], [z(piece.z1, s1), r(-s1)], [z(piece.z1, s0), r(-s0)]], z: 0, height: r(L), material };
      }),
      size: [r(L), r(2 * h)], centre: [r(-L / 2), 0], position: { x: r(m.a.x), y: r(m.a.y) }, rotationDeg: deg(-d.x, -d.y), offsetMm: r(low - levelMm), mount: "on_side",
    };
  }
  // On its side: local y along the member, local x from -width to 0 across it, height up. Its right edge is the origin.
  return {
    name, geometry: m.pieces.flatMap((piece) => {
      const [s0, s1] = [Math.min(...piece.outline.map(across)), Math.max(...piece.outline.map(across))];
      // A valley plate tilts across its length too, and an extrusion can't: it is saved in strips an inch wide, each level across.
      const n = Math.abs(cross) > 1e-6 ? Math.ceil((s1 - s0) / 25.4) : 1;
      return Array.from({ length: n }, (_, i) => {
        const [w0, w1] = [s0 + ((s1 - s0) * i) / n, s0 + ((s1 - s0) * (i + 1)) / n];
        const off = n > 1 ? (w0 + w1) / 2 : 0;
        const z = (v: number, p: Vec2) => r(at(piece, v, { x: p.x + left.x * off, y: p.y + left.y * off }) - low);
        return { kind: "extrusion" as const, profile: [[z(piece.z0, m.a), 0], [z(piece.z0, m.b), r(L)], [z(piece.z1, m.b), r(L)], [z(piece.z1, m.a), 0]] as [number, number][], z: r(w0 + h), height: r(w1 - w0), material };
      });
    }),
    size: [r(2 * h), r(L)], centre: [r(-h), r(L / 2)], position: { x: r(m.a.x - left.x * h), y: r(m.a.y - left.y * h) }, rotationDeg: deg(d.y, -d.x), offsetMm: r(low - levelMm), mount: "on_side",
  };
}

export function deckSymbol(p: PartPlan): PartTypeDefinition["symbol"] {
  return [{ kind: "rect", pen: "thin", center: p.centre, size: p.size }];
}

export function matchesDeckGeometry(type: BimElement, plan: PartPlan): boolean {
  // A solid model takes precedence over the fallback extrusions. Saved steel uses extrusions only.
  return type.kind === "part_type" && !type.definition.model && type.definition.hosting === "free" &&
    canonicalJson(type.definition.geometry) === canonicalJson(plan.geometry) &&
    canonicalJson(type.definition.symbol) === canonicalJson(deckSymbol(plan));
}

/** Compare with the exact projection used for saving. Read by member id, without scanning other sets. */
export function savedDeckStatus(elements: Readonly<Record<string, BimElement>>, set: BimElement, host: BimElement, members: readonly CfsDeckMember[]) {
  const org = organizationOf({ elements, connections: [] });
  const reads = new Set<string>();
  let changed = false;
  for (const member of members) {
    reads.add(member.id);
    const part = elements[member.id];
    if (part?.kind !== "part" || part.classId !== cfsMemberClassOf(member.role) || !isPlaced(part) || !phaseCoversOverlap(org, part, set, host)) {
      changed = true;
      continue;
    }
    reads.add(part.levelId);
    reads.add(part.typeId);
    if (changed) continue;
    const level = elements[part.levelId];
    const type = elements[part.typeId];
    if (level?.kind !== "level" || !type || part.planeId || part.host ||
        part.values[CFS_DECK_PART_KEYS.set] !== set.id || part.values[CFS_DECK_PART_KEYS.member] !== member.key) {
      changed = true;
      continue;
    }
    const p = cfsDeckPartPlan(member, level.elevationMm);
    changed = part.mount !== p.mount || r(part.position.x) !== p.position.x || r(part.position.y) !== p.position.y ||
      r(part.offsetMm) !== p.offsetMm || Math.round((part.rotationDeg - p.rotationDeg) * 1e6) % 360_000_000 !== 0 || !matchesDeckGeometry(type, p);
  }
  return { changed, reads };
}
