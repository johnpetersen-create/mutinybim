// SPDX-License-Identifier: Apache-2.0
import { derivedId, elementsOfKind, levelOf, type BimElement, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import { planeZ } from "./roof-framing-members";
import { roofFramingOf, type PlacedRoofMember, type RoofFramingRead } from "./roof-framing-from-model";
import { encodeRoofSaved, ROOF_KEYS, ROOF_PART_KEYS } from "./roof-framing-settings";

/**
 * Saving a roof's framing as parts, the one step that stores members.
 *
 * - Only complete rafter framing is saved: a missing support, an opening it
 *   could not frame or a ridge beam without a support is refused in words.
 *   Trusses are already parts and are never saved again.
 * - A duplicate set is refused, so a roof is never saved twice.
 * - Saving again replaces exactly the parts tagged with this set and nothing
 *   else. Saving an unchanged roof twice gives the same parts, ids and values.
 * - A sloped member is a part stood on its side: its side elevation (plumb
 *   cuts, sloped top and bottom) extruded across its width. A level member
 *   (ridge, header, blocking) lies along its length with its cross-section.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type RoofFramingSavePlan =
  | { readonly ok: true; readonly commands: readonly Command[]; readonly placed: readonly string[]; readonly replaced: readonly string[]; readonly read: RoofFramingRead }
  | { readonly ok: false; readonly reason: string };

export function savedRoofPartIds(elements: Elements, framingId: string): string[] {
  const out: string[] = [];
  for (const el of elementsOfKind(elements, "part")) {
    if ((el.values as Readonly<Record<string, unknown>> | undefined)?.[ROOF_PART_KEYS.set] === framingId) out.push(el.id);
  }
  return out.sort();
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const deg = (x: number, y: number) => (Math.atan2(y, x) * 180) / Math.PI;

interface PartPlan { readonly typeKey: string; readonly typeName: string; readonly geometry: PartTypeDefinition["geometry"]; readonly symbol: PartTypeDefinition["symbol"]; readonly position: { x: number; y: number }; readonly rotationDeg: number; readonly offsetMm: number; readonly mount?: "on_side" }

/** How a member is stored as a part: its type's geometry and where it is placed. Heights are above `levelMm`. */
export function roofPartPlan(m: PlacedRoofMember, levelMm: number): PartPlan {
  const w = r1(m.widthMm);
  const mat = STRUCTURAL_MATERIAL.framingLumber;
  if (m.role === "post") {
    const d = r1(m.depthMm);
    const h = r1((m.zTop ?? 0) - (m.zBottom ?? 0));
    return {
      typeKey: `post-${m.size}-${w}x${d}x${h}`, typeName: `${m.size} post ${h}`,
      geometry: [{ kind: "extrusion", profile: [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]], z: 0, height: h, material: mat }],
      symbol: [{ kind: "rect", pen: "thin", center: [0, 0], size: [w, d] }],
      position: { x: r1(m.a.x), y: r1(m.a.y) }, rotationDeg: 0, offsetMm: r1((m.zBottom ?? 0) - levelMm),
    };
  }
  const dx = m.b.x - m.a.x;
  const dy = m.b.y - m.a.y;
  const L = r1(Math.hypot(dx, dy));
  const phi = deg(dx, dy);
  const drop = r1(m.dropMm);
  const zA = planeZ(m.top, m.a);
  const sloped = Math.abs(m.slope) > 1e-4;
  if (sloped) {
    // Stood on its side: local y along the member, local x (from −w to 0) across it, height up.
    const rise = r1(m.slope * L);
    const theta = phi - 90;
    const t = (theta * Math.PI) / 180;
    return {
      typeKey: `sl-${m.size}-${w}-${L}-${rise}-${drop}`, typeName: `${m.size} ${L} at ${Math.round(Math.abs(m.slope) * 1200) / 100}/12`,
      geometry: [{ kind: "extrusion", profile: [[0, 0], [rise, L], [rise + drop, L], [drop, 0]], z: 0, height: w, material: mat }],
      symbol: [{ kind: "rect", pen: "thin", center: [-w / 2, L / 2], size: [w, L] }],
      position: { x: r1(m.a.x + Math.cos(t) * (w / 2)), y: r1(m.a.y + Math.sin(t) * (w / 2)) }, rotationDeg: r6(theta), offsetMm: r1(zA - drop - levelMm), mount: "on_side",
    };
  }
  // Lying along its length (local x from −L to 0), its section across: the plane may tilt across it (a header on a slope).
  const theta = phi + 180;
  const t = (theta * Math.PI) / 180;
  const across = { x: -Math.sin(t), y: Math.cos(t) };
  const kY = m.top.rise.x * across.x + m.top.rise.y * across.y;
  const lift = Math.abs(kY) * (w / 2);
  const h = (y: number) => r1(kY * y + lift);
  return {
    typeKey: `lv-${m.size}-${w}-${L}-${drop}-${r1(kY * 1000)}`, typeName: `${m.size} ${L}`,
    geometry: [{ kind: "extrusion", profile: [[h(-w / 2), -w / 2], [h(w / 2), w / 2], [h(w / 2) + drop, w / 2], [h(-w / 2) + drop, -w / 2]], z: 0, height: L, material: mat }],
    symbol: [{ kind: "rect", pen: "thin", center: [-L / 2, 0], size: [L, w] }],
    position: { x: r1(m.a.x), y: r1(m.a.y) }, rotationDeg: r6(theta), offsetMm: r1(zA - drop - lift - levelMm), mount: "on_side",
  };
}

function typeOf(framingId: string, p: PartPlan): { readonly typeId: string; readonly definition: PartTypeDefinition } {
  return {
    typeId: derivedId(`${framingId}~type~${p.typeKey}`),
    definition: {
      familyName: "Roof framing member",
      typeName: p.typeName.slice(0, 80),
      category: "generic",
      hosting: "free",
      description: "A wood roof framing member saved from roof framing.",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [],
      geometry: p.geometry,
      symbol: p.symbol,
      tagFields: [],
      source: { kind: "script" },
    } as PartTypeDefinition,
  };
}

export function planRoofFramingSave(elements: Elements, framing: BimElement, levelId: string): RoofFramingSavePlan {
  const read = roofFramingOf(elements, framing);
  if (!read) return { ok: false, reason: `${framing.id} is not a roof framing set.` };
  if (read.duplicateOf) return { ok: false, reason: `${framing.id} is a duplicate roof framing set: roof ${read.roofId} is framed by ${read.duplicateOf}. Save that one, and delete this one.` };
  if (read.system === "trusses") return { ok: false, reason: `Roof ${read.roofId} is framed with trusses, which are already parts: there is nothing to save.` };
  if (!read.complete) {
    const gaps = read.findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message);
    return { ok: false, reason: `The framing of roof ${read.roofId ?? "?"} is incomplete, and is not saved as if it were complete: ${gaps.join(" ")}` };
  }
  if (read.members.length === 0) return { ok: false, reason: `The framing of roof ${read.roofId} has no members to save.` };
  const level = elements[levelId];
  const levelMm = level?.kind === "level" ? level.elevationMm : (levelOf(elements, framing)?.elevationMm ?? 0);
  const replaced = savedRoofPartIds(elements, framing.id);
  const commands: Command[] = [];
  if (replaced.length > 0) commands.push({ type: "delete_elements", ids: replaced, policy: "disconnect" } as Command);
  const types = new Set<string>();
  const placed: string[] = [];
  for (const m of read.members) {
    const p = roofPartPlan(m, levelMm);
    const t = typeOf(framing.id, p);
    const first = !types.has(t.typeId) && elements[t.typeId] === undefined;
    types.add(t.typeId);
    commands.push({
      type: "place_part", partId: m.id, typeId: t.typeId, ...(first ? { partType: t.definition } : {}), levelId,
      position: p.position, rotationDeg: p.rotationDeg, offsetMm: p.offsetMm, ...(p.mount ? { mount: p.mount } : {}), mark: m.key.slice(0, 40),
    } as Command);
    placed.push(m.id);
  }
  for (let i = 0; i < placed.length; i += 500) commands.push({ type: "set_element_class", elementIds: placed.slice(i, i + 500), classId: "struct.framing_part" } as Command);
  for (const m of read.members) commands.push({ type: "set_element_values", elementIds: [m.id], values: { [ROOF_PART_KEYS.set]: framing.id, [ROOF_PART_KEYS.member]: m.key } } as Command);
  commands.push({ type: "set_element_values", elementIds: [framing.id], values: { [ROOF_KEYS.saved]: encodeRoofSaved({ signature: read.signature, count: placed.length }) } } as Command);
  return { ok: true, commands, placed, replaced, read };
}

export function planRoofFramingUnsave(elements: Elements, framing: BimElement): Command[] {
  const ids = savedRoofPartIds(elements, framing.id);
  return [
    ...(ids.length > 0 ? [{ type: "delete_elements", ids, policy: "disconnect" } as Command] : []),
    { type: "set_element_values", elementIds: [framing.id], values: { [ROOF_KEYS.saved]: null } } as Command,
  ];
}
