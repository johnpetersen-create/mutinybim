// SPDX-License-Identifier: Apache-2.0
import type { CfsRollFormer } from "./cfs-catalog";

/**
 * Published figures for some makers' roll forming machines, as a place to
 * start. Each was read from the maker's own page or sheet on the day in `read`.
 * Every row is
 * unverified all the same: a page says what a model can be ordered as, not how
 * the one in the shop is tooled. Read the maker's current sheet, correct the
 * row, and mark it verified with that sheet as its source.
 *
 * Millimetres as printed. Where a maker prints a metric and an inch table that
 * differ (150 mm and 6 in), both webs are listed. A figure a maker doesn't publish, or publishes two
 * ways, is left out.
 */

export interface CfsRollFormerRow {
  readonly id: string;
  readonly maker: "FRAMECAD" | "Howick" | "Scottsdale" | "Pinnacle";
  readonly machine: string;
  readonly webMm?: readonly [number, number];
  readonly websMm?: readonly number[];
  readonly flangeMm?: readonly [number, number];
  readonly lipMm?: number;
  readonly thicknessMm?: readonly [number, number];
  /** What that thickness measures. Makers mix the two, and most don't say. */
  readonly thicknessBasis?: "base" | "coated";
  /** What one machine is set up to make, out of the ranges above. */
  readonly tooling?: string;
  /** The highest steel grade the page names for the whole thickness range, ksi. */
  readonly maxFyKsi?: number;
  readonly url: string;
  /** When the row was read from the maker's page or sheet. */
  readonly read: string;
  /** Where the maker's own documents disagree, or say too little. */
  readonly doubts: readonly string[];
}

const FC = "https://www.framecad.com/steel-framing-machines";
const F_MANUAL = "https://knowledgehub.framecad.com/hubfs/Knowledge%20Base%20Assets/Manuals/F-Series%20Operating%20Manual.pdf";
const HK = "https://www.howickltd.com/machines/";
const PN = "https://pinnaclelgs.com/machines/";
const SC = "https://www.scottsdalesteelframes.com/our-system/machines";
const READ = "2026-12-26";
const NO_LIP = "The lip is not published.";
const NO_FY = "The manuals print 350 to 550 MPa as a tensile strength. No yield limit is published.";
const TWO_LIPS = "The metric table gives a 10 mm lip and the inch table 1/2 in on most webs, so none is recorded.";
const ONE_SIZE = "Each machine makes one of these sizes, chosen when it is ordered.";
const ONE_WEB = "One web size per machine, one C and one U.";
const MODEL_SIZE = "Each model makes one web, which its name gives.";
const GRADE_FALLS = "Steel to 70 or 80 ksi in the thin gauges, by two of the maker's documents, and 50 ksi at 18 ga, so none is recorded.";
const KFS_LIP = "A lip up to 19 mm.";
const KFS_FLANGES = "Flanges of 1-5/8, 2 and 2-1/2 in only.";

export const CFS_ROLL_FORMERS: readonly CfsRollFormerRow[] = [
  { id: "framecad-f325it", maker: "FRAMECAD", machine: "F325iT", webMm: [63, 150], flangeMm: [34, 50], thicknessMm: [0.55, 1.15], thicknessBasis: "base", tooling: ONE_WEB, url: F_MANUAL, read: READ, doubts: [NO_LIP, NO_FY, "The web page prints 0.55 to 1.2 mm without saying whether that is base steel, and lists a 152 mm web."] },
  { id: "framecad-f325it-l", maker: "FRAMECAD", machine: "F325iT-L", webMm: [63, 150], flangeMm: [34, 50], thicknessMm: [0.55, 1.15], thicknessBasis: "base", tooling: ONE_WEB, url: F_MANUAL, read: READ, doubts: [NO_LIP, NO_FY, "The web page prints 0.55 to 1.2 mm without saying whether that is base steel. The flange is from the 2021 sheet."] },
  { id: "framecad-f450it", maker: "FRAMECAD", machine: "F450iT", webMm: [75, 150], flangeMm: [34, 50], thicknessMm: [0.75, 1.55], thicknessBasis: "base", tooling: "One web and flange at a time; cartridges swap.", url: F_MANUAL, read: READ, doubts: [NO_LIP, NO_FY, "The maker's 2020 article prints 0.7 and 0.75 to 1.6 mm."] },
  { id: "framecad-tf550h", maker: "FRAMECAD", machine: "TF550H", webMm: [89, 150], flangeMm: [34, 63], thicknessMm: [0.95, 2], tooling: ONE_SIZE, url: `${FC}/tf550h`, read: READ, doubts: [NO_LIP, NO_FY, "Web and flange are from the 2020 sheet. The 2022 manual gives 1.2 to 2 mm, coating included."] },
  { id: "framecad-st825it", maker: "FRAMECAD", machine: "ST825iT", webMm: [60, 152], flangeMm: [35, 52], thicknessMm: [0.75, 1.6], tooling: "Up to four C and four U sizes.", url: `${FC}/st825it`, read: READ, doubts: [NO_LIP, NO_FY, "Web and flange are from the 2021 sheet. The 2022 manual gives the same thickness as coating included."] },
  { id: "framecad-st925it", maker: "FRAMECAD", machine: "ST925iT", webMm: [89, 305], flangeMm: [35, 52], thicknessMm: [0.95, 2], tooling: "Up to four C and four U sizes, adjusted under power.", url: `${FC}/st925it`, read: READ, doubts: [NO_LIP, NO_FY, "Web and flange are from the 2021 sheet. The 2022 manual gives 1.2 to 2 mm, coating included, and two different sets of webs."] },
  { id: "framecad-st950h", maker: "FRAMECAD", machine: "ST950H", webMm: [89, 305], flangeMm: [38, 63], thicknessMm: [1.15, 2.5], tooling: "Adjusted under power.", url: `${FC}/st950h`, read: READ, doubts: [NO_LIP, NO_FY, "The web range is the 2020 sheet's, which says it depends on the exact machine. The web page names 250 to 305 mm as extra profiles. Flanges to 89 mm are an option."] },
  { id: "framecad-fl650", maker: "FRAMECAD", machine: "FL650", webMm: [250, 305], flangeMm: [40, 75], thicknessMm: [1.2, 2.5], url: "https://framecad.com/steel-framing-machines-framecad-fl650", read: READ, doubts: [NO_LIP, NO_FY, "Web and flange are from the maker's 2019 article, whose table stops at 2.3 mm."] },
  { id: "howick-3200", maker: "Howick", machine: "FRAMA 3200", websMm: [45, 63.5, 65, 70, 75, 76.2, 89, 92, 100, 101.6, 139.7, 150, 152.4], flangeMm: [39, 45], thicknessMm: [0.75, 1.15], url: `${HK}frama-3200`, read: READ, doubts: [TWO_LIPS, "Flanges are 45 mm on 45 and 150 mm webs, 41 or 39 mm on the rest.", "The strip a 150 mm web needs is wider than the coil the page allows."] },
  { id: "howick-4200", maker: "Howick", machine: "FRAMA 4200", websMm: [45], flangeMm: [65, 65], lipMm: 8, thicknessMm: [0.75, 0.95], maxFyKsi: 80, url: `${HK}frama-4200`, read: READ, doubts: ["The page's headline, the brochure and the buyer guide say 0.75 to 0.95 mm; the page's own table runs to 1.15 mm."] },
  { id: "howick-5600", maker: "Howick", machine: "FRAMA 5600", websMm: [75, 76.2, 89, 92, 100, 101.6, 139.7, 150, 152.4], flangeMm: [41.3, 45], thicknessMm: [0.95, 1.55], url: `${HK}frama-5600`, read: READ, doubts: [TWO_LIPS, "The metric table gives 45 mm flanges, the inch table 1-5/8 in up to a 5-1/2 in web and 1-3/4 in at 6 in."] },
  { id: "howick-6800", maker: "Howick", machine: "FRAMA 6800", websMm: [200, 203.2, 250, 254, 300, 304.8], flangeMm: [50, 50.8], lipMm: 15, thicknessMm: [2, 2.5], url: `${HK}frama-6800`, read: READ, doubts: ["The inch table gives a 2 in flange."] },
  { id: "howick-7600", maker: "Howick", machine: "FRAMA 7600", websMm: [75, 76.2, 89, 100, 101.6, 150, 152.4, 200, 203.2], flangeMm: [41.3, 45], thicknessMm: [0.95, 1.55], url: `${HK}frama-7600`, read: READ, doubts: ["The lip changes with the web and between the tables, from 3/8 to 5/8 in, so none is recorded.", "The metric table gives 45 mm flanges, the inch table 1-5/8 in."] },
  { id: "howick-7800", maker: "Howick", machine: "FRAMA 7800", websMm: [150, 152.4, 200, 203.2, 250, 254, 300, 304.8, 350, 355.6], flangeMm: [50, 50.8], lipMm: 15, thicknessMm: [1.85, 2.5], url: `${HK}frama-7800`, read: READ, doubts: ["The inch table gives a 2 in flange and a 5/8 in lip."] },
  { id: "howick-xtenda-3600", maker: "Howick", machine: "X-TENDA 3600", websMm: [63.5, 92, 152.4], flangeMm: [41.3, 41.3], lipMm: 10, url: `${HK}x-tenda-3600`, read: READ, doubts: ["The brochures say 0.8 to 1.2 mm and the page's table 0.55 to 1.15 mm, so none is recorded."] },
  { id: "scottsdale-8140", maker: "Scottsdale", machine: "SCOTPANEL 8140", websMm: [140], flangeMm: [46, 46], thicknessMm: [0.75, 1.5], tooling: MODEL_SIZE, url: `${SC}/scotpanel-machines`, read: READ, doubts: [NO_LIP, GRADE_FALLS] },
  { id: "scottsdale-70", maker: "Scottsdale", machine: "SCOTPANEL 70 series (7063, 7070, 7076, 7090, 7140)", websMm: [63, 70, 76, 90, 140], flangeMm: [37, 37], thicknessMm: [0.55, 1.1], tooling: MODEL_SIZE, url: `${SC}/scotpanel-machines`, read: READ, doubts: [NO_LIP, GRADE_FALLS, "Second and third generation machines go to 1.2 mm."] },
  { id: "scottsdale-50", maker: "Scottsdale", machine: "SCOTPANEL 50 series (5090, 5140)", websMm: [90, 140], flangeMm: [46, 46], thicknessMm: [0.55, 1.1], tooling: MODEL_SIZE, url: `${SC}/scotpanel-machines`, read: READ, doubts: [NO_LIP, GRADE_FALLS, "Second and third generation machines go to 1.2 mm."] },
  { id: "scottsdale-kfs-1220", maker: "Scottsdale", machine: "KFS FRAMEMAKER 1220G3", webMm: [89, 305], flangeMm: [41, 89], thicknessMm: [0.84, 2.7], tooling: "Any size in the range.", url: `${SC}/knudson-by-scottsdale-kfs-framemaker-rollformers`, read: READ, doubts: ["A lip up to 25 mm.", "The page gives 65 ksi, and the 2026 specification under 50 ksi at 2.7 mm, 60 ksi to 1.9 mm and 80 ksi to 1.5 mm, so none is recorded."] },
  { id: "scottsdale-kfs-1218", maker: "Scottsdale", machine: "KFS FRAMEMAKER 1218", websMm: [152.4, 203.2, 254, 304.8], flangeMm: [50.8, 88.9], thicknessMm: [1.1, 2.7], maxFyKsi: 65, tooling: "Flanges of 2, 2-1/2, 3 and 3-1/2 in only.", url: `${SC}/knudson-by-scottsdale-kfs-framemaker-rollformers`, read: READ, doubts: [KFS_LIP, "The coil document lists only the 2 and 2-1/2 in flanges."] },
  { id: "scottsdale-kfs-1420", maker: "Scottsdale", machine: "KFS FRAMEMAKER 1420", websMm: [92.1, 101.6, 152.4, 203.2, 254, 304.8], flangeMm: [41.3, 63.5], thicknessMm: [0.84, 1.9], maxFyKsi: 65, tooling: KFS_FLANGES, url: `${SC}/knudson-by-scottsdale-kfs-framemaker-rollformers`, read: READ, doubts: [KFS_LIP] },
  { id: "scottsdale-kfs-1622", maker: "Scottsdale", machine: "KFS FRAMEMAKER 1622", websMm: [88.9, 92.1, 101.6, 139.7, 152.4, 203.2], flangeMm: [41.3, 63.5], thicknessMm: [0.75, 1.5], maxFyKsi: 65, tooling: KFS_FLANGES, url: `${SC}/knudson-by-scottsdale-kfs-framemaker-rollformers`, read: READ, doubts: [KFS_LIP] },
  { id: "scottsdale-kfd-2025", maker: "Scottsdale", machine: "KFD FRAMEMAKER 2025", websMm: [41.3, 63.5, 92.1, 101.6, 152.4], flangeMm: [31.8, 31.8], lipMm: 5.1, thicknessMm: [0.46, 0.89], maxFyKsi: 65, url: `${SC}/knudson-fd`, read: READ, doubts: ["The page also prints 0.68 to 1.1 mm.", "The flange is the stud's. Track goes to 38 or 51 mm with the generation."] },
  { id: "pinnacle-x1-18ga", maker: "Pinnacle", machine: "X1-18ga", websMm: [50, 50.8, 60, 63.5, 75, 76.2, 88.9, 90, 92.1, 100, 101.6, 139.7, 140, 150, 152.4], flangeMm: [41, 41.3], thicknessMm: [0.6, 1.2], url: `${PN}x1-systems/`, read: READ, tooling: ONE_SIZE, doubts: ["Lips are 6, 10 or 13 mm with the web, so none is recorded."] },
  { id: "pinnacle-x1-16ga", maker: "Pinnacle", machine: "X1-16ga", websMm: [63, 63.5, 75, 76.2, 88.9, 90, 92.1, 100, 101.6, 139.7, 140, 150, 152.4], flangeMm: [41, 41.3], thicknessMm: [0.6, 1.6], url: `${PN}x1-systems/`, read: READ, tooling: ONE_SIZE, doubts: ["Lips are 10 mm on the 63 mm web and 13 mm on the rest, so none is recorded."] },
  { id: "pinnacle-x1-14ga", maker: "Pinnacle", machine: "X1-14ga", websMm: [100, 101.6, 139.7, 140, 150, 152.4, 200, 203.2, 250, 254], flangeMm: [50.8, 51], lipMm: 16, thicknessMm: [0.6, 2], url: `${PN}x1-systems/`, read: READ, tooling: ONE_SIZE, doubts: [] },
  { id: "pinnacle-x80i", maker: "Pinnacle", machine: "X80i", webMm: [90, 350], thicknessMm: [1, 2.5], maxFyKsi: 80, url: `${PN}x80i-system/`, read: READ, doubts: ["The page names G550 and G350 steel to 2.5 mm without splitting them by thickness.", "The flange is fixed and its size, like the lip's, is not published."] },
];

/** A row as the record a wall stores: inches, and unverified. */
export function rollFormerRecord(id: string): CfsRollFormer | null {
  const r = CFS_ROLL_FORMERS.find((x) => x.id === id);
  if (!r) return null;
  const inch = (mm: number) => Math.round((mm / 25.4) * 1000) / 1000;
  const pair = (p: readonly [number, number]): [number, number] => [inch(p[0]), inch(p[1])];
  return {
    machine: `${r.maker} ${r.machine}`, kinds: ["stud", "track"],
    ...(r.webMm ? { depthsIn: pair(r.webMm) } : {}), ...(r.websMm ? { websIn: r.websMm.map(inch) } : {}), ...(r.flangeMm ? { flangeRangeIn: pair(r.flangeMm) } : {}),
    ...(r.lipMm ? { lipIn: inch(r.lipMm) } : {}), ...(r.thicknessMm ? { thicknessIn: pair(r.thicknessMm), thicknessBasis: r.thicknessBasis ?? "not_stated" as const } : {}),
    ...(r.maxFyKsi ? { maxFyKsi: r.maxFyKsi } : {}),
    source: r.url, revision: `as read ${r.read}`, status: "unverified",
  };
}
