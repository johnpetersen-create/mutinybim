// SPDX-License-Identifier: Apache-2.0
import type { ItemData, ItemsDataConfig } from "@thatopen/fragments";
import { classOf, inChunks, predefinedTypeOf, related, textOf, type ReadItems, type StatedItem } from "./stated";

/**
 * What a linked file says of whose work an object is, besides its class: its
 * type's class, its subtype and the systems it is in. Whose that makes it is
 * the kernel's to say (`linkedObjectDisciplines`); this only reads.
 */
export interface OwnerFacts {
  readonly typeClass?: string;
  readonly predefinedType?: string;
  readonly systems?: readonly string[];
}

/** Each object's facts by place in `facts`: thousands of pipes say the same few things, and the index has a size limit. */
export interface OwnerIndex {
  readonly facts: readonly OwnerFacts[];
  readonly of: ReadonlyMap<number, number>;
}

/** Classes one discipline draws, or two, whatever else the file says of them. */
const SETTLED = /^IFC(?:WALL|CURTAINWALL|DOOR|WINDOW|SLAB|ROOF|STAIR|RAMP|RAILING|SPACE(?!HEATER)|OPENING|BEAM|COLUMN|FOOTING|FURNI|SITE|GEOGRAPHIC)/;
const SYSTEM = /^IFC(?:DISTRIBUTIONSYSTEM|DISTRIBUTIONCIRCUIT)$/;
const TYPE = /(?:TYPE|STYLE)$/;
/** What a script's copy of the index takes (`linkedSurfaceElementSchema`). */
const MAX_SYSTEMS = 16;

const NONE = { attributes: false, relations: false } as const;
const LEAF = { attributes: true, relations: false } as const;
const OWNER: Partial<ItemsDataConfig> = {
  attributes: ["PredefinedType"], attributesDefault: false, relationsDefault: NONE,
  relations: { IsDefinedBy: LEAF, IsTypedBy: LEAF, HasAssignments: LEAF },
};

/** A subtype that says something. */
const subtypeOf = (item: ItemData | undefined): string | undefined => {
  const value = predefinedTypeOf(item);
  return value === "USERDEFINED" ? undefined : value;
};

function factsOf(item: ItemData | undefined, ifcClass: string): OwnerFacts {
  const type = [...related(item, "IsDefinedBy"), ...related(item, "IsTypedBy")].find((row) => TYPE.test(classOf(row)));
  const typeClass = type && classOf(type), predefinedType = subtypeOf(item) ?? subtypeOf(type);
  const systems = [...new Set(related(item, "HasAssignments").filter((group) => SYSTEM.test(classOf(group))).flatMap((system) => subtypeOf(system) ?? textOf(system, "ObjectType") ?? []))].sort().slice(0, MAX_SYSTEMS);
  return {
    ...(typeClass && typeClass.replace(TYPE, "") !== ifcClass ? { typeClass } : {}),
    ...(predefinedType ? { predefinedType } : {}),
    ...(systems.length ? { systems } : {}),
  };
}

export function readOwners(read: ReadItems, items: readonly StatedItem[]): OwnerIndex {
  const facts: OwnerFacts[] = [], places = new Map<string, number>(), of = new Map<number, number>();
  const unsettled = items.filter((item) => !SETTLED.test(item.ifcClass)), classes = new Map(unsettled.map((item) => [item.id, item.ifcClass]));
  inChunks(unsettled.map((item) => item.id), (chunk) => {
    const rows = read(chunk, OWNER);
    chunk.forEach((id, i) => {
      const found = factsOf(rows[i], classes.get(id) ?? ""), key = JSON.stringify(found);
      if (key === "{}") return;
      let place = places.get(key);
      if (place === undefined) {
        place = facts.push(found) - 1;
        places.set(key, place);
      }
      of.set(id, place);
    });
  });
  return { facts, of };
}
