// SPDX-License-Identifier: Apache-2.0
import { derivedId, elementsOfKind, type BimElement, type Command, type PartTypeDefinition, type UnitSystem } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import { wallFramingOf, type PlacedMember, type WallFramingRead } from "./wall-framing-from-model";
import { encodeSaved, FRAMING_KEYS, FRAMING_PART_KEYS } from "./wall-framing-settings";

/**
 * Saving a wall's framing as parts: the step that turns derived members into
 * stored elements a person owns. Until it runs, nothing about the framing is
 * stored but its settings.
 *
 * - Only complete framing is saved. A set with any error, a skipped or
 *   refused opening, an unsupported end or a missing backing is refused in
 *   words, so a partial frame is never stored as if it were the frame.
 * - A duplicate framing set (a second one on the same wall) is refused: only
 *   the first by id frames the wall, so a wall is never saved twice.
 * - Each member is one part, with the member's stable id, classed as
 *   structural framing and tagged with its set and member key. Saving again
 *   replaces exactly the parts tagged with this set, and nothing else: an
 *   element a person drew, or a part saved from another set, is never
 *   touched.
 * - The set then records a short digest of what the framing was worked out
 *   from and the part count (well under the 400-character short-text limit on
 *   any wall), draws nothing of its own, and is reported out of date when the
 *   wall, its openings, its joins or the settings change.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type WallFramingSavePlan =
  | { readonly ok: true; readonly commands: readonly Command[]; readonly placed: readonly string[]; readonly replaced: readonly string[]; readonly read: WallFramingRead }
  | { readonly ok: false; readonly reason: string };

/** The ids of the parts saved from this framing set: every part tagged with its id. */
export function savedFramingPartIds(elements: Elements, framingId: string): string[] {
  const out: string[] = [];
  for (const el of elementsOfKind(elements, "part")) {
    if ((el.values as Readonly<Record<string, unknown>> | undefined)?.[FRAMING_PART_KEYS.set] === framingId) out.push(el.id);
  }
  return out.sort();
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** One part type per distinct piece (size and box), shared by every member cut the same. */
function typeOf(framingId: string, m: PlacedMember): { readonly typeId: string; readonly definition: PartTypeDefinition } {
  const du = r1(m.u1 - m.u0);
  const dv = r1(m.v1 - m.v0);
  const dz = r1(m.z1 - m.z0);
  // A sloped top: the piece's side, seen square to the wall, extruded across it and stood up.
  const [t0, t1] = m.tops ? [r1(m.tops[0] - m.z0), r1(m.tops[1] - m.z0)] : [dz, dz];
  const cut = m.tops ? `${t0}-${t1}${m.dropMm !== undefined ? `-${m.dropMm}` : ""}` : null;
  const under = (t: number) => (m.dropMm === undefined ? 0 : r1(t - m.dropMm));
  const name = `${m.size} ${du}x${dv}x${dz}${cut ? " sloped" : ""}`;
  return {
    typeId: derivedId(`${framingId}~type~${m.size}-${du}x${dv}x${dz}${cut ? `~${cut}` : ""}`),
    definition: {
      familyName: "Wall framing member",
      typeName: name,
      category: "generic",
      hosting: "free",
      description: `A ${m.size} wood framing member saved from wall framing.`,
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [],
      // The part's own x is along the wall, y across it, z up; its point is the member's plan centre at its base.
      geometry: cut ? [{ kind: "extrusion", profile: [[under(t0), 0], [under(t1), du], [t1, du], [t0, 0]], z: 0, height: dv, material: STRUCTURAL_MATERIAL.framingLumber }] : [{ kind: "extrusion", profile: [[-du / 2, -dv / 2], [du / 2, -dv / 2], [du / 2, dv / 2], [-du / 2, dv / 2]], z: 0, height: dz, material: STRUCTURAL_MATERIAL.framingLumber }],
      symbol: [cut ? { kind: "rect", pen: "thin", center: [-dv / 2, du / 2], size: [dv, du] } : { kind: "rect", pen: "thin", center: [0, 0], size: [du, dv] }],
      tagFields: [],
      source: { kind: "script" },
    } as PartTypeDefinition,
  };
}

/** The commands that save a framing set's members as parts, or why they can't be saved. Reads only; changes nothing. */
export function planWallFramingSave(elements: Elements, framing: BimElement, levelId: string, units?: UnitSystem): WallFramingSavePlan {
  const read = wallFramingOf(elements, framing, units);
  if (!read) return { ok: false, reason: `${framing.id} is not a wall framing set.` };
  if (read.duplicateOf) return { ok: false, reason: `${framing.id} is a duplicate framing set: wall ${read.wallId} is framed by ${read.duplicateOf}. Save that one, and delete this one.` };
  if (!read.complete) {
    const gaps = read.findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message);
    return { ok: false, reason: `The framing of wall ${read.wallId ?? "?"} is incomplete, and is not saved as if it were complete: ${gaps.join(" ")}` };
  }
  if (read.members.length === 0) return { ok: false, reason: `The framing of wall ${read.wallId} has no members to save.` };
  const wall = read.wallId ? elements[read.wallId] : undefined;
  if (wall?.kind !== "wall") return { ok: false, reason: `Wall ${read.wallId} is not in the model.` };
  const deg = (Math.atan2(wall.end.y - wall.start.y, wall.end.x - wall.start.x) * 180) / Math.PI;

  const replaced = savedFramingPartIds(elements, framing.id);
  const commands: Command[] = [];
  if (replaced.length > 0) commands.push({ type: "delete_elements", ids: replaced, policy: "disconnect" } as Command);
  const types = new Map<string, PartTypeDefinition>();
  const placed: string[] = [];
  for (const m of read.members) {
    const t = typeOf(framing.id, m);
    const first = !types.has(t.typeId) && elements[t.typeId] === undefined;
    types.set(t.typeId, t.definition);
    const middle = m.outline.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
    // Stood on its side as a rafter is: local y along the wall from the piece's start, local x from -its depth to 0 across it.
    const turn = ((deg - 90) * Math.PI) / 180;
    const along = (deg * Math.PI) / 180;
    const c = m.tops ? { x: middle.x - (Math.cos(along) * (m.u1 - m.u0)) / 2 + (Math.cos(turn) * (m.v1 - m.v0)) / 2, y: middle.y - (Math.sin(along) * (m.u1 - m.u0)) / 2 + (Math.sin(turn) * (m.v1 - m.v0)) / 2 } : middle;
    commands.push({
      type: "place_part",
      partId: m.id,
      typeId: t.typeId,
      ...(first ? { partType: t.definition } : {}),
      levelId,
      position: { x: Math.round(c.x * 10) / 10, y: Math.round(c.y * 10) / 10 },
      rotationDeg: Math.round((m.tops ? deg - 90 : deg) * 1e6) / 1e6,
      ...(m.tops ? { mount: "on_side" } : {}),
      offsetMm: r1(m.zBottom),
      mark: m.key.slice(0, 40),
    } as Command);
    placed.push(m.id);
  }
  for (let i = 0; i < placed.length; i += 500) {
    const ids = placed.slice(i, i + 500);
    commands.push({ type: "set_element_class", elementIds: ids, classId: "struct.framing_part" } as Command);
  }
  for (const m of read.members) {
    commands.push({ type: "set_element_values", elementIds: [m.id], values: { [FRAMING_PART_KEYS.set]: framing.id, [FRAMING_PART_KEYS.member]: m.key } } as Command);
  }
  commands.push({ type: "set_element_values", elementIds: [framing.id], values: { [FRAMING_KEYS.saved]: encodeSaved({ signature: read.signature, count: placed.length }) } } as Command);
  return { ok: true, commands, placed, replaced, read };
}

/** The commands that turn a saved framing set back into derived framing: its saved parts deleted, its saved record cleared. */
export function planWallFramingUnsave(elements: Elements, framing: BimElement): Command[] {
  const ids = savedFramingPartIds(elements, framing.id);
  return [
    ...(ids.length > 0 ? [{ type: "delete_elements", ids, policy: "disconnect" } as Command] : []),
    { type: "set_element_values", elementIds: [framing.id], values: { [FRAMING_KEYS.saved]: null } } as Command,
  ];
}
