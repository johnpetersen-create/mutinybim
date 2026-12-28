// SPDX-License-Identifier: Apache-2.0
import { knownOptionKeys } from "./option-keys";

/** `civil.plantList`: the civil add-on's count of the placed plants. */

export interface CivilPlantListSpec {
  /** Only plants standing in these beds: landscape bed zones or groundcover areas. Left out: every plant. */
  readonly beds?: readonly string[];
  /** How many of each key there should be, such as { QR: 4, MC: 36 }, to compare with what is placed. */
  readonly expected?: Readonly<Record<string, number>>;
}
/** The placed plants by key, species and size. What a plant doesn't state is null, never read from its symbol. */
export interface CivilPlantList {
  readonly rows: readonly {
    readonly key: string | null; readonly botanicalName: string | null; readonly commonName: string | null;
    readonly caliperIn: number | null; readonly heightFt: number | null; readonly container: string | null;
    /** The quantities the plants state, added up. More than plantIds has when one symbol stands for several. */
    readonly quantity: number;
    readonly plantIds: readonly string[];
    /** bedId is null for plants in no bed. */
    readonly beds: readonly { readonly bedId: string | null; readonly name: string | null; readonly quantity: number }[];
  }[];
  readonly quantity: number;
  readonly problems: readonly {
    readonly problem: "no_name" | "no_size" | "no_container" | "no_key" | "key_shared" | "two_keys" | "same_place" | "counts_differ" | "not_placed" | "not_listed";
    readonly plantIds: readonly string[];
    readonly message: string;
  }[];
}

export const PLANT_LIST_OPTIONS = knownOptionKeys<CivilPlantListSpec>({ beds: true, expected: true });
