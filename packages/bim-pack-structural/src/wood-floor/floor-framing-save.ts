// SPDX-License-Identifier: Apache-2.0
import { derivedId, elementsOfKind, type BimElement, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import { floorFramingOf, type FloorFramingRead, type PlacedFloorMember } from "./floor-framing-from-model";
import { encodeFloorSaved, FLOOR_KEYS, FLOOR_PART_KEYS, readFloorSettings } from "./floor-framing-settings";

/**
 * Saving a floor's framing as parts, the one step that stores members.
 *
 * - Only complete framing is saved: a missing support, an opening it could not
 *   frame or a girder without a post is refused in words.
 * - A duplicate set is refused, so a floor is never saved twice.
 * - Saving again replaces exactly the parts tagged with this set and nothing
 *   else: elements a person drew, and parts saved from other sets, are never
 *   touched. Saving an unchanged floor twice gives the same parts, ids and
 *   values.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type FloorFramingSavePlan =
  | { readonly ok: true; readonly commands: readonly Command[]; readonly placed: readonly string[]; readonly replaced: readonly string[]; readonly read: FloorFramingRead }
  | { readonly ok: false; readonly reason: string };

export function savedFloorPartIds(elements: Elements, framingId: string): string[] {
  const out: string[] = [];
  for (const el of elementsOfKind(elements, "part")) {
    if ((el.values as Readonly<Record<string, unknown>> | undefined)?.[FLOOR_PART_KEYS.set] === framingId) out.push(el.id);
  }
  return out.sort();
}

const r1 = (v: number) => Math.round(v * 10) / 10;

function typeOf(framingId: string, m: PlacedFloorMember): { readonly typeId: string; readonly definition: PartTypeDefinition } {
  const du = r1(m.u1 - m.u0);
  const dv = r1(m.v1 - m.v0);
  const dz = r1(m.z1 - m.z0);
  return {
    typeId: derivedId(`${framingId}~type~${m.size}-${du}x${dv}x${dz}`),
    definition: {
      familyName: "Floor framing member",
      typeName: `${m.size} ${du}x${dv}x${dz}`,
      category: "generic",
      hosting: "free",
      description: `A ${m.size} wood floor framing member saved from floor framing.`,
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "extrusion", profile: [[-du / 2, -dv / 2], [du / 2, -dv / 2], [du / 2, dv / 2], [-du / 2, dv / 2]], z: 0, height: dz, material: STRUCTURAL_MATERIAL.framingLumber }],
      symbol: [{ kind: "rect", pen: "thin", center: [0, 0], size: [du, dv] }],
      tagFields: [],
      source: { kind: "script" },
    } as PartTypeDefinition,
  };
}

export function planFloorFramingSave(elements: Elements, framing: BimElement, levelId: string): FloorFramingSavePlan {
  const read = floorFramingOf(elements, framing);
  if (!read) return { ok: false, reason: `${framing.id} is not a floor framing set.` };
  if (read.duplicateOf) return { ok: false, reason: `${framing.id} is a duplicate floor framing set: floor ${read.floorId} is framed by ${read.duplicateOf}. Save that one, and delete this one.` };
  if (!read.complete) {
    const gaps = read.findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message);
    return { ok: false, reason: `The framing of floor ${read.floorId ?? "?"} is incomplete, and is not saved as if it were complete: ${gaps.join(" ")}` };
  }
  if (read.members.length === 0) return { ok: false, reason: `The framing of floor ${read.floorId} has no members to save.` };
  const deg = readFloorSettings(framing).settings.directionDeg ?? 0;
  const replaced = savedFloorPartIds(elements, framing.id);
  const commands: Command[] = [];
  if (replaced.length > 0) commands.push({ type: "delete_elements", ids: replaced, policy: "disconnect" } as Command);
  const types = new Set<string>();
  const placed: string[] = [];
  for (const m of read.members) {
    const t = typeOf(framing.id, m);
    const first = !types.has(t.typeId) && elements[t.typeId] === undefined;
    types.add(t.typeId);
    const c = m.outline.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
    commands.push({
      type: "place_part", partId: m.id, typeId: t.typeId, ...(first ? { partType: t.definition } : {}), levelId,
      position: { x: r1(c.x), y: r1(c.y) }, rotationDeg: Math.round(deg * 1e6) / 1e6, offsetMm: r1(m.zBottom), mark: m.key.slice(0, 40),
    } as Command);
    placed.push(m.id);
  }
  for (let i = 0; i < placed.length; i += 500) commands.push({ type: "set_element_class", elementIds: placed.slice(i, i + 500), classId: "struct.framing_part" } as Command);
  for (const m of read.members) commands.push({ type: "set_element_values", elementIds: [m.id], values: { [FLOOR_PART_KEYS.set]: framing.id, [FLOOR_PART_KEYS.member]: m.key } } as Command);
  commands.push({ type: "set_element_values", elementIds: [framing.id], values: { [FLOOR_KEYS.saved]: encodeFloorSaved({ signature: read.signature, count: placed.length }) } } as Command);
  return { ok: true, commands, placed, replaced, read };
}

export function planFloorFramingUnsave(elements: Elements, framing: BimElement): Command[] {
  const ids = savedFloorPartIds(elements, framing.id);
  return [
    ...(ids.length > 0 ? [{ type: "delete_elements", ids, policy: "disconnect" } as Command] : []),
    { type: "set_element_values", elementIds: [framing.id], values: { [FLOOR_KEYS.saved]: null } } as Command,
  ];
}
