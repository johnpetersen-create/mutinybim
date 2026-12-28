// SPDX-License-Identifier: Apache-2.0
import { derivedId, elementsOfKind, levelOf, organizationOf, sharedPhases, type BimElement, type Command, type UnitSystem, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { inputDigest } from "../json-parts";
import { cfsDeckMemberId, cfsDeckOf, type CfsDeckRead } from "./cfs-deck-from-model";
import { cfsDeckPartPlan, deckSymbol, matchesDeckGeometry } from "./cfs-deck-parts";
import { CFS_DECK_PART_KEYS, cfsDeckKind, cfsDeckSavedValues } from "./cfs-deck-settings";
import { CFS_MEMBER_CLASSES, cfsMemberClassOf } from "./cfs-member-classes";

export { cfsDeckPartPlan } from "./cfs-deck-parts";

/**
 * Saving a steel floor or roof as parts: each member becomes one part made of
 * its own web, flanges and lips. Saving again replaces the parts tagged with
 * this set and nothing else, and the same framing saves to the same parts.
 */

type Elements = Readonly<Record<string, BimElement>>;
export type CfsDeckSavePlan =
  | { readonly ok: true; readonly commands: readonly Command[]; readonly placed: readonly string[]; readonly replaced: readonly string[]; readonly read: CfsDeckRead }
  | { readonly ok: false; readonly reason: string };

export function savedCfsDeckPartIds(elements: Elements, setId: string): string[] {
  // A copied part can retain both tags. Only replace members the set itself placed.
  return elementsOfKind(elements, "part").filter((el) => {
    const key = el.values[CFS_DECK_PART_KEYS.member];
    return el.values[CFS_DECK_PART_KEYS.set] === setId && typeof key === "string" && el.id === cfsDeckMemberId(setId, key);
  }).map((el) => el.id).sort();
}

export function planCfsDeckSave(elements: Elements, set: BimElement, levelId: string, units?: UnitSystem): CfsDeckSavePlan {
  const kind = cfsDeckKind(set);
  const read = kind ? cfsDeckOf(elements, set, units) : null;
  if (!kind || !read) return { ok: false, reason: `${set.id} is not a steel floor or roof framing set.` };
  if (read.settings.drawingOnly) return { ok: false, reason: "This copy shares the drawing only. Save the framing in the owner's model." };
  if (read.duplicateOf) return { ok: false, reason: `${set.id} is a duplicate: ${kind} ${read.hostId} is framed by ${read.duplicateOf}. Save that one, and delete this one.` };
  if (read.settings.trusses) return { ok: false, reason: `${set.id} is framed with trusses, which are parts already. There is nothing to save.` };
  if (!read.complete) return { ok: false, reason: `The framing of ${kind} ${read.hostId ?? "?"} is incomplete, and is not saved as if it were complete: ${read.findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message).join(" ")}` };
  const org = organizationOf({ elements, connections: [] });
  const host = read.hostId && elements[read.hostId];
  const phases = host && sharedPhases(org, set, host);
  if (!phases) return { ok: false, reason: `The steel framing ${set.id} and ${kind} ${read.hostId} share no construction phase. Check their creation and demolition phases before saving.` };
  const level = elements[levelId];
  const levelMm = level?.kind === "level" ? level.elevationMm : (levelOf(elements, set)?.elevationMm ?? 0);
  const replaced = savedCfsDeckPartIds(elements, set.id);
  const commands: Command[] = [];
  if (replaced.length) commands.push({ type: "delete_elements", ids: replaced, policy: "disconnect" } as Command);
  const types = new Set<string>();
  for (const m of read.members) {
    const p = cfsDeckPartPlan(m, levelMm);
    const typeId = derivedId(`${set.id}~type~${inputDigest([p.name, p.geometry])}`);
    const existing = elements[typeId];
    if (existing && !matchesDeckGeometry(existing, p)) {
      return { ok: false, reason: `The stored type ${typeId} differs from the framing of ${m.key}. Review the changed geometry before saving.` };
    }
    const first = !types.has(typeId) && !existing;
    types.add(typeId);
    const definition = {
      familyName: "Cold-formed steel framing member", typeName: p.name.slice(0, 80), category: "generic", hosting: "free", description: "A cold-formed steel member saved from steel floor or roof framing. Its bends are drawn square.",
      typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: p.geometry, symbol: deckSymbol(p), tagFields: [], source: { kind: "script" },
    } satisfies PartTypeDefinition;
    commands.push({ type: "place_part", partId: m.id, typeId, ...(first ? { partType: definition } : {}), levelId, position: p.position, rotationDeg: p.rotationDeg, offsetMm: p.offsetMm, ...(p.mount ? { mount: p.mount } : {}), mark: m.key.slice(0, 40) } as Command);
  }
  const placed = read.members.map((m) => m.id);
  for (const { id: classId } of Object.values(CFS_MEMBER_CLASSES)) {
    const ids = read.members.filter((m) => cfsMemberClassOf(m.role) === classId).map((m) => m.id);
    for (let i = 0; i < ids.length; i += 500) commands.push({ type: "set_element_class", elementIds: ids.slice(i, i + 500), classId } as Command);
  }
  if (phases.phaseCreated !== org.activePhaseId || phases.phaseDemolished !== null) {
    for (let i = 0; i < placed.length; i += 500) commands.push({ type: "set_element_phases", ids: placed.slice(i, i + 500), ...phases });
  }
  for (const m of read.members) commands.push({ type: "set_element_values", elementIds: [m.id], values: { [CFS_DECK_PART_KEYS.set]: set.id, [CFS_DECK_PART_KEYS.member]: m.key } } as Command);
  commands.push({ type: "set_element_values", elementIds: [set.id], values: cfsDeckSavedValues(kind, { signature: read.signature, count: placed.length }) } as Command);
  return { ok: true, commands, placed, replaced, read };
}

export function planCfsDeckUnsave(elements: Elements, set: BimElement): Command[] {
  const kind = cfsDeckKind(set);
  if (!kind) return [];
  const ids = savedCfsDeckPartIds(elements, set.id);
  return [...(ids.length ? [{ type: "delete_elements", ids, policy: "disconnect" } as Command] : []), { type: "set_element_values", elementIds: [set.id], values: cfsDeckSavedValues(kind, null) } as Command];
}
