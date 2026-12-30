// SPDX-License-Identifier: Apache-2.0
/**
 * An object of a linked file as Fragments gives it, and a STEP file read in the
 * same shape (`step-owners.ts`). Plain data, so the processes that only read a
 * file don't load the model's own code.
 */
export interface ItemAttribute {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as Fragments types it, whose items these are.
  value: any;
  type?: string;
}
export interface ItemData {
  [name: string]: ItemAttribute | ItemData[];
}
type Part = { attributes: boolean; relations: boolean };
export interface ItemsDataConfig {
  attributes?: string[];
  attributesDefault: boolean;
  relations?: Record<string, Part>;
  relationsDefault: Part;
}

/** Fragments' synchronous getItemsData. */
export type ReadItems = (ids: number[], config: Partial<ItemsDataConfig>) => ItemData[];

export interface StatedItem {
  readonly id: number;
  readonly ifcClass: string;
}

export const NAME_MAX = 200;
export const CHUNK = 1000;

export function attribute(item: ItemData | undefined, key: string): ItemAttribute | undefined {
  const value = item?.[key];
  return value && !Array.isArray(value) ? value : undefined;
}

export function textOf(item: ItemData | undefined, key: string): string | undefined {
  const value: unknown = attribute(item, key)?.value;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, NAME_MAX) : undefined;
}

export function related(item: ItemData | undefined, key: string): ItemData[] {
  const value = item?.[key];
  return Array.isArray(value) ? value : [];
}

export function idOf(item: ItemData): number | undefined {
  const value: unknown = attribute(item, "_localId")?.value;
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

export const classOf = (item: ItemData): string => {
  const value: unknown = attribute(item, "_category")?.value;
  return typeof value === "string" ? value.toUpperCase() : "";
};

export function inChunks(ids: readonly number[], each: (chunk: number[]) => void): void {
  for (let i = 0; i < ids.length; i += CHUNK) each(ids.slice(i, i + CHUNK));
}

export function predefinedTypeOf(item: ItemData | undefined): string | undefined {
  const value = textOf(item, "PredefinedType")?.toUpperCase();
  return value === "NOTDEFINED" ? undefined : value;
}
