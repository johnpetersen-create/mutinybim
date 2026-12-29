// SPDX-License-Identifier: Apache-2.0
import type { ItemData, ItemsDataConfig } from "@thatopen/fragments";
import type { LinkedSystem } from "@permitzip/bim-kernel";
import type { RevitWord } from "./revit-systems";
import { attribute, classOf, idOf, inChunks, predefinedTypeOf, related, textOf, type ReadItems, type StatedItem } from "./stated";

/**
 * What a linked file says of whose work an object is, besides its class: its
 * type's class, its subtype and the systems it is in. Whose that makes it is
 * the kernel's to say (`linkedObjectDisciplines`); this only reads.
 */
export interface OwnerFacts {
  readonly typeClass?: string;
  readonly predefinedType?: string;
  readonly systems?: readonly LinkedSystem[];
  /** Where the file's own systems don't give an IFC type: what Revit writes of its system on it and on its type, for the host to read (`revitSystems`). */
  readonly revit?: { readonly own: readonly RevitWord[]; readonly type: readonly RevitWord[] };
}

/** Each object's facts by place in `facts`: thousands of pipes say the same few things, and the index has a size limit. */
export interface OwnerIndex {
  readonly facts: readonly OwnerFacts[];
  readonly of: ReadonlyMap<number, number>;
}

/** Classes one discipline draws, or two, whatever else the file says of them. */
const SETTLED = /^IFC(?:WALL|CURTAINWALL|DOOR|WINDOW|SLAB|ROOF|STAIR|RAMP|RAILING|SPACE(?!HEATER)|OPENING|BEAM|COLUMN|FOOTING|FURNI|SITE|GEOGRAPHIC)/;
/** Groups that are systems, as the importer has them. */
const SYSTEM = /^IFC(?:SYSTEM|DISTRIBUTIONSYSTEM|DISTRIBUTIONCIRCUIT|BUILDINGSYSTEM)$/;
const REVIT_SET = /^(?:PSet_Revit_)?(?:Type_)?Mechanical$/i, REVIT_WORD = /^System (?:Name|Classification|Type)$/;
const TYPE = /(?:TYPE|STYLE)$/;
/** What a script's copy of the index takes (`linkedSurfaceElementSchema`). An object in more is told by its class alone, not by some of them. */
const MAX_SYSTEMS = 16;

const NONE = { attributes: false, relations: false } as const;
const LEAF = { attributes: true, relations: false } as const;
/** The attributes named are read of each related record too. */
const OWNER: Partial<ItemsDataConfig> = {
  attributes: ["PredefinedType", "Name", "ObjectType"], attributesDefault: false, relationsDefault: NONE,
  relations: { IsDefinedBy: LEAF, IsTypedBy: LEAF, HasAssignments: LEAF },
};

const TYPE_SETS: Partial<ItemsDataConfig> = { attributes: ["Name"], attributesDefault: false, relationsDefault: NONE, relations: { HasPropertySets: LEAF } };
const SET_WORDS: Partial<ItemsDataConfig> = { attributes: ["Name", "NominalValue"], attributesDefault: false, relationsDefault: NONE, relations: { HasProperties: LEAF } };

/** A subtype that says something. */
const subtypeOf = (item: ItemData | undefined): string | undefined => {
  const value = predefinedTypeOf(item);
  return value === "USERDEFINED" ? undefined : value;
};

function systemOf(group: ItemData): LinkedSystem {
  const name = textOf(group, "Name"), predefinedType = subtypeOf(group), objectType = textOf(group, "ObjectType");
  return { ...(name ? { name } : {}), ...(predefinedType ? { predefinedType } : {}), ...(objectType ? { objectType } : {}) };
}

/** What the file says of one object, and where the rest of it is: its type and the sets Revit writes. */
interface Found { readonly facts: OwnerFacts; /** Its systems have IFC types: Revit's words aren't needed. */ readonly typed: boolean; readonly type: number | undefined; readonly sets: readonly number[] }

const revitSets = (rows: readonly ItemData[]): number[] => rows.filter((row) => classOf(row) === "IFCPROPERTYSET" && REVIT_SET.test(textOf(row, "Name") ?? "")).flatMap((row) => idOf(row) ?? []);

function foundOf(item: ItemData | undefined, ifcClass: string): Found {
  const defined = [...related(item, "IsDefinedBy"), ...related(item, "IsTypedBy")], type = defined.find((row) => TYPE.test(classOf(row)));
  const typeClass = type && classOf(type), predefinedType = subtypeOf(item) ?? subtypeOf(type);
  const groups = related(item, "HasAssignments").filter((group) => SYSTEM.test(classOf(group)));
  // Said once each, in one order, so that objects of the same systems share their facts.
  const systems = [...new Map(groups.map((group) => systemOf(group)).map((system) => [JSON.stringify(system), system]))].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, system]) => system);
  return {
    facts: {
      ...(typeClass && typeClass.replace(TYPE, "") !== ifcClass ? { typeClass } : {}),
      ...(predefinedType ? { predefinedType } : {}),
      ...(systems.length > 0 && systems.length <= MAX_SYSTEMS ? { systems } : {}),
    },
    typed: systems.length > 0 && systems.every((system) => system.predefinedType !== undefined), type: type && idOf(type), sets: revitSets(defined),
  };
}

/** Each set's words of a system, a set opened once however many objects share it. */
function revitWords(read: ReadItems, sets: Iterable<number>): ReadonlyMap<number, readonly RevitWord[]> {
  const words = new Map<number, readonly RevitWord[]>();
  inChunks([...new Set(sets)], (chunk) => {
    read(chunk, SET_WORDS).forEach((set, i) => {
      const id = chunk[i], name = textOf(set, "Name");
      if (id === undefined || !name) return;
      words.set(id, related(set, "HasProperties").flatMap((property) => {
        const word = textOf(property, "Name"), value: unknown = attribute(property, "NominalValue")?.value;
        return word && REVIT_WORD.test(word) && typeof value === "string" && value.trim() ? [{ set: name, name: word, value: value.trim() }] : [];
      }));
    });
  });
  return words;
}

export function readOwners(read: ReadItems, items: readonly StatedItem[]): OwnerIndex {
  const facts: OwnerFacts[] = [], places = new Map<string, number>(), of = new Map<number, number>();
  const unsettled = items.filter((item) => !SETTLED.test(item.ifcClass)), classes = new Map(unsettled.map((item) => [item.id, item.ifcClass]));
  const found = new Map<number, Found>();
  inChunks(unsettled.map((item) => item.id), (chunk) => {
    const rows = read(chunk, OWNER);
    chunk.forEach((id, i) => found.set(id, foundOf(rows[i], classes.get(id) ?? "")));
  });
  // The file's own systems come first, as they do for the importer. Revit's words are read only where those don't settle it by type.
  const loose = [...found.values()].filter((row) => !row.typed);
  const typeSets = new Map<number, readonly number[]>();
  inChunks([...new Set(loose.flatMap((row) => row.type ?? []))], (chunk) => {
    const rows = read(chunk, TYPE_SETS);
    chunk.forEach((id, i) => typeSets.set(id, revitSets(related(rows[i], "HasPropertySets"))));
  });
  const words = revitWords(read, [...loose.flatMap((row) => row.sets), ...[...typeSets.values()].flat()]);
  for (const [id, row] of found) {
    const own = row.typed ? [] : row.sets.flatMap((set) => words.get(set) ?? []);
    const type = row.typed || row.type === undefined ? [] : (typeSets.get(row.type) ?? []).flatMap((set) => words.get(set) ?? []);
    const said: OwnerFacts = { ...row.facts, ...(own.length + type.length > 0 ? { revit: { own, type } } : {}) }, key = JSON.stringify(said);
    if (key === "{}") continue;
    let place = places.get(key);
    if (place === undefined) {
      place = facts.push(said) - 1;
      places.set(key, place);
    }
    of.set(id, place);
  }
  return { facts, of };
}
