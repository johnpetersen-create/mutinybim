// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { GRAVITY_TRANSFER_CLASS } from "../gravity-transfer/transfer-settings";
import { jsonParameters, partKeys, readJson, writeJson, type JsonField } from "../json-parts";
import { cfsKeptSchema, type CfsKeptSearch, type CfsSearchInput } from "./cfs-search";

/** What an engineer lists for steel framing chosen together, and how it is kept on the gravity path it follows. */

const id = z.string().trim().min(1).max(120);
export const buildingSearchSchema = z.strictObject({
  /** What may change in each set, by the set's id: the same search as for one set. */
  sets: z.record(id, z.record(z.string(), z.unknown())),
  /** Sets that have to agree: the same studs through a story or a stack, by the engineer's word. Left out, every set takes what is lightest. */
  groups: z.array(z.strictObject({ name: z.string().trim().min(1).max(60), sets: z.array(id).min(2).max(60), same: z.array(z.string().trim().min(1).max(40)).min(1).max(8).default(["stud"]) })).max(12).optional(),
  /** Sets checked in full, over all of what is compared, and combinations looked at. */
  most: z.strictObject({ checked: z.number().int().min(1).max(5000).default(600), combinations: z.number().int().min(1).max(200_000).default(20_000) }).optional(),
});
export interface CfsBuildingSearch {
  readonly sets: Readonly<Record<string, CfsSearchInput>>;
  readonly groups?: readonly { readonly name: string; readonly sets: readonly string[]; readonly same?: readonly string[] }[];
  readonly most?: { readonly checked?: number; readonly combinations?: number };
}
export type CfsBuildingRead = z.output<typeof buildingSearchSchema>;

// ---------------------------------------------------------------- kept on a path

const kept = z.strictObject({
  search: z.record(z.string(), z.unknown()),
  /** What each set changed had before, by the set's id. */
  first: z.record(id, cfsKeptSchema.omit({ search: true })).optional(),
});
export interface CfsKeptBuilding { readonly search: Readonly<Record<string, unknown>>; readonly first?: Readonly<Record<string, Omit<CfsKeptSearch, "search">>> | undefined }
const BUILDING: JsonField<z.output<typeof kept>> = {
  key: "struct.cfs_building", max: 8000, label: "Steel framing chosen together", property: "BuildingFramingChoices", schema: kept,
  description: "JSON: the choices compared for the steel framing on this path, which walls have to agree, and what each set had first. The comparison is worked out again each time it is read; nothing here changes the framing.",
};
export const cfsBuildingParameters = (): PackParameterSet["parameters"] => jsonParameters([BUILDING as JsonField<unknown>], { classId: GRAVITY_TRANSFER_CLASS, group: "Steel framing chosen together", pset: "MutinyBIM_SteelFramingChoices" });
export function cfsKeptBuilding(path: BimElement): { readonly kept: CfsKeptBuilding | null; readonly problems: readonly string[] } { const problems: string[] = []; return { kept: readJson(path, BUILDING, problems) ?? null, problems }; }
/** The values that keep a search on a path, or clear it. */
export function cfsBuildingValues(k: CfsKeptBuilding | null): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const values: Record<string, string | null> = Object.fromEntries(partKeys(BUILDING).map((x) => [x, null]));
  const refused = k ? writeJson(BUILDING, { search: { ...k.search }, ...(k.first ? { first: { ...k.first } } : {}) }, values) : null;
  return refused ? { refused } : { values };
}
