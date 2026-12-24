// SPDX-License-Identifier: Apache-2.0
import { ventilationCite } from "../standards";
import type { VentilationCite } from "../kernel-seam";
import type { ConcentrationUnit } from "./units";

/**
 * Contaminants the balance knows by id, and the limits ASHRAE 62.1 sets in its
 * Indoor Air Quality Procedure, by edition.
 *
 * Read on 2026-12-23 from ASHRAE's published addenda to 62.1-2022, which print
 * the compound table with each change marked: q (Oct 2024: phenol 10 to 70,
 * 1,1,1-trichloroethane removed), r (Apr 2025: PM2.5 12 to 9) and v (Sep 2025:
 * acetone 1,200 to 120,000 and toluene 300 to 420). The 2025 edition's table
 * number and values were read in a 2026 Trane white paper (IAQ-WPR001B-EN)
 * that reprints them, and agree with the addenda. The standard itself was not
 * read, so no limit is marked verified.
 *
 * No emission rate or outdoor level is here: they belong to the building and
 * are inputs, each with its source.
 */

export type ContaminantRole = "test" | "indicator";

export interface ContaminantRow {
  readonly id: string;
  readonly name: string;
  readonly unit: ConcentrationUnit;
  /** g/mol; null for particles. */
  readonly molarMass: number | null;
  /** `indicator`: reported beside the tests and never counted in them. */
  readonly role: ContaminantRole;
}

const row = (id: string, name: string, unit: ConcentrationUnit, molarMass: number | null, role: ContaminantRole = "test"): ContaminantRow => ({ id, name, unit, molarMass, role });

export const CONTAMINANTS: readonly ContaminantRow[] = [
  row("acetaldehyde", "Acetaldehyde", "ug/m3", 44.05),
  row("acetone", "Acetone", "ug/m3", 58.08),
  row("benzene", "Benzene", "ug/m3", 78.11),
  row("dichloromethane", "Dichloromethane", "ug/m3", 84.93),
  row("formaldehyde", "Formaldehyde", "ug/m3", 30.03),
  row("naphthalene", "Naphthalene", "ug/m3", 128.17),
  row("phenol", "Phenol", "ug/m3", 94.11),
  row("tetrachloroethylene", "Tetrachloroethylene", "ug/m3", 165.83),
  row("toluene", "Toluene", "ug/m3", 92.14),
  row("trichloroethane_111", "1,1,1-trichloroethane", "ug/m3", 133.4),
  row("xylene", "Xylene (total)", "ug/m3", 106.17),
  row("carbon_monoxide", "Carbon monoxide", "ppm", 28.01),
  row("pm25", "PM2.5", "ug/m3", null),
  row("ozone", "Ozone", "ppb", 48),
  row("ammonia", "Ammonia", "ug/m3", 17.03),
  // Exhaled by people: it follows people and outdoor air, and 62.1 sets no limit for it.
  row("co2", "Carbon dioxide", "ppm", 44.01, "indicator"),
];

const byId = new Map(CONTAMINANTS.map((c) => [c.id, c] as const));
export const contaminantRow = (id: string): ContaminantRow | null => byId.get(id) ?? null;

export const IAQP_EDITIONS = ["ashrae_62_1_2022", "ashrae_62_1_2025"] as const;
export type IaqpEdition = (typeof IAQP_EDITIONS)[number];

export interface ContaminantLimit {
  readonly contaminant: string;
  /** In the contaminant's own unit. */
  readonly limit: number;
  /** Who set the health limit the standard takes it from. */
  readonly authority: string;
}

export interface ContaminantMixture {
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
}

export interface IaqpLimitSet {
  readonly id: IaqpEdition;
  readonly label: string;
  readonly limits: readonly ContaminantLimit[];
  readonly mixtures: readonly ContaminantMixture[];
  readonly limitsCite: VentilationCite;
  readonly mixturesCite: VentilationCite;
  /** Compounds judged only where animals other than people are kept. */
  readonly animalsOnly: readonly string[];
  /** Compounds whose cleaner must be judged at the end of its useful life. */
  readonly endOfLife: readonly string[];
  /** Where the values were read. */
  readonly source: string;
}

const OEHHA = "Cal EPA CREL";
const limits = (over: Readonly<Record<string, number>>, without: readonly string[] = []): readonly ContaminantLimit[] =>
  (
    [
      ["acetaldehyde", 140, OEHHA],
      ["acetone", 1200, "AgBB LCI"],
      ["benzene", 3, OEHHA],
      ["dichloromethane", 400, OEHHA],
      ["formaldehyde", 33, "Cal EPA (2004)"],
      ["naphthalene", 9, OEHHA],
      ["phenol", 10, "AgBB LCI"],
      ["tetrachloroethylene", 35, OEHHA],
      ["toluene", 300, OEHHA],
      ["trichloroethane_111", 1000, OEHHA],
      ["xylene", 500, "AgBB LCI"],
      ["carbon_monoxide", 9, "U.S. EPA NAAQS"],
      ["pm25", 12, "U.S. EPA NAAQS, annual mean"],
      ["ozone", 70, "U.S. EPA NAAQS"],
      ["ammonia", 200, OEHHA],
    ] as const
  )
    .filter(([id]) => !without.includes(id))
    .map(([contaminant, limit, authority]) => ({ contaminant, limit: over[contaminant] ?? limit, authority }));

const mixtures = (nervous: readonly string[]): readonly ContaminantMixture[] => [
  { id: "upper_respiratory", name: "Upper respiratory tract irritation", members: ["acetaldehyde", "acetone", "xylene", "ozone"] },
  { id: "eye", name: "Eye irritation", members: ["acetaldehyde", "acetone", "formaldehyde", "xylene", "ozone"] },
  { id: "central_nervous", name: "Central nervous system", members: nervous },
];

export const IAQP_LIMIT_SETS: Readonly<Record<IaqpEdition, IaqpLimitSet>> = {
  ashrae_62_1_2022: {
    id: "ashrae_62_1_2022",
    label: "ASHRAE 62.1-2022",
    limits: limits({}),
    mixtures: mixtures(["acetone", "dichloromethane", "xylene", "trichloroethane_111", "toluene"]),
    limitsCite: ventilationCite("ASHRAE 62.1", "2022", "Table 6-5"),
    mixturesCite: ventilationCite("ASHRAE 62.1", "2022", "Table 6-6"),
    animalsOnly: ["ammonia"],
    endOfLife: [],
    source: "The table as first published, before its addenda, read from the marked changes in ASHRAE addenda q, r and v to 62.1-2022",
  },
  ashrae_62_1_2025: {
    id: "ashrae_62_1_2025",
    label: "ASHRAE 62.1-2025",
    limits: limits({ acetone: 120_000, phenol: 70, toluene: 420, pm25: 9 }, ["trichloroethane_111"]),
    mixtures: mixtures(["acetone", "dichloromethane", "xylene", "toluene"]),
    limitsCite: ventilationCite("ASHRAE 62.1", "2025", "Table 6-6"),
    mixturesCite: ventilationCite("ASHRAE 62.1", "2025", "Table 6-7"),
    animalsOnly: ["ammonia"],
    endOfLife: ["formaldehyde"],
    source: "ASHRAE addenda q, r, v and aa to 62.1-2022, and Trane IAQ-WPR001B-EN (May 2026), Tables 1 and 2",
  },
};
