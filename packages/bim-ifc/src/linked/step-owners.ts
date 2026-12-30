// SPDX-License-Identifier: Apache-2.0
import type { LinkedSurfaceElement } from "@permitzip/bim-kernel";
import { readOwners } from "./owner-facts";
import { withRevitSystems } from "./revit-systems";
import type { ItemData, ItemsDataConfig, ReadItems } from "./items";

/** What this reads of web-ifc: an open file's lines. */
export interface StepLines {
  GetLine(modelId: number, id: number): unknown;
  GetLineType(modelId: number, id: number): unknown;
  GetNameFromTypeCode(code: number): string;
  GetTypeCodeFromName(name: string): number;
  GetLineIDsWithType(modelId: number, code: number, includeInherited?: boolean): { size(): number; get(i: number): number };
}

const REFERENCE = 5;
const field = (line: unknown, key: string): unknown => (typeof line === "object" && line !== null ? Reflect.get(line, key) : undefined);
const refsOf = (value: unknown): number[] => (Array.isArray(value) ? value : [value]).flatMap((one) => {
  const id = field(one, "value");
  return field(one, "type") === REFERENCE && typeof id === "number" ? [id] : [];
});

/** All that whose work it is follows from. */
const READ = ["PredefinedType", "Name", "ObjectType", "NominalValue"] as const;

/** Relations IFC states apart from the object: the relation, the end that says something, and the end it says it of. */
const STATED_APART = [
  ["IsDefinedBy", "IFCRELDEFINESBYPROPERTIES", "RelatingPropertyDefinition"],
  ["IsTypedBy", "IFCRELDEFINESBYTYPE", "RelatingType"],
  ["HasAssignments", "IFCRELASSIGNSTOGROUP", "RelatingGroup"],
] as const;

/** A STEP file read in the shape its fragments are, so that one reader (`readOwners`) answers for both. */
function stepItems(api: StepLines, modelId: number): ReadItems {
  const apart = new Map<string, ReadonlyMap<number, readonly number[]>>(STATED_APART.map(([name, relation, says]) => {
    const of = new Map<number, number[]>(), lines = api.GetLineIDsWithType(modelId, api.GetTypeCodeFromName(relation), true);
    for (let i = 0; i < lines.size(); i++) {
      const rel = api.GetLine(modelId, lines.get(i)), said = refsOf(field(rel, says));
      for (const id of refsOf(field(rel, "RelatedObjects"))) of.set(id, [...(of.get(id) ?? []), ...said]);
    }
    return [name, of];
  }));
  const read = (id: number, line: unknown): ItemData => {
    const code = api.GetLineType(modelId, id);
    const out: ItemData = { _localId: { value: id }, _category: { value: typeof code === "number" ? api.GetNameFromTypeCode(code) : "" } };
    for (const name of READ) {
      const value = field(field(line, name), "value");
      if (value !== undefined && value !== null) out[name] = { value };
    }
    return out;
  };
  // A type, a set or a system is named by thousands of objects, and read once.
  const leaves = new Map<number, ItemData>();
  const leaf = (id: number): ItemData => {
    const made = leaves.get(id) ?? read(id, api.GetLine(modelId, id));
    leaves.set(id, made);
    return made;
  };
  return (ids: number[], { relations = {} }: Partial<ItemsDataConfig>) => ids.map((id) => {
    const line = api.GetLine(modelId, id), own = read(id, line);
    // Named on the record itself: a type's sets, a set's properties.
    for (const name of Object.keys(relations)) own[name] = (apart.has(name) ? apart.get(name)?.get(id) ?? [] : refsOf(field(line, name))).map(leaf);
    return own;
  });
}

/** What a linked file says of whose work an object is, as the linked index has it. */
export type LinkedOwner = Pick<LinkedSurfaceElement, "ifcClass" | "typeClass" | "predefinedType" | "systems" | "revitSystems">;

/** The same facts the linked index gives, read from the open file itself: a cut of it leaves out what a script would. */
export function stepOwners(api: StepLines, modelId: number): (id: number, ifcClass: string) => LinkedOwner {
  const products = api.GetLineIDsWithType(modelId, api.GetTypeCodeFromName("IFCPRODUCT"), true), items: { id: number; ifcClass: string }[] = [];
  for (let i = 0; i < products.size(); i++) {
    const id = products.get(i), code = api.GetLineType(modelId, id);
    if (typeof code === "number") items.push({ id, ifcClass: api.GetNameFromTypeCode(code).toUpperCase() });
  }
  const { facts, of } = readOwners(stepItems(api, modelId), items);
  const owners = facts.map(withRevitSystems);
  return (id, ifcClass) => ({ ifcClass, ...owners[of.get(id) ?? -1] });
}
