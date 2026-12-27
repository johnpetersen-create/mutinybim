// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";

/**
 * Prescriptive wall bracing by IRC 2021 R602.10: what is stored.
 *
 * A wall bracing set is a `component` of class `struct.wall_bracing`. It holds
 * what the code's tables turn on (wind, seismic design category, dwelling), the
 * stories and the braced wall lines the engineer designated, and for each line
 * the length its table gives, as the engineer read it, with the spacing or line
 * length it was read for. Panels, spacing, adjustment factors and the length
 * provided are worked out from the walls on every read. The tables themselves
 * are not in here.
 */

export const WALL_BRACING_CLASS = "struct.wall_bracing";
export const WALL_BRACING_CATEGORY = "wall_bracing";

/** The methods worked out here (Table R602.10.4). The rest are refused by name. */
export const BRACING_METHODS = {
  LIB: "let-in bracing", DWB: "diagonal wood boards", WSP: "wood structural panel", SFB: "structural fiberboard", GB: "gypsum board", PBS: "particleboard",
  PCP: "portland cement plaster", HPS: "hardboard panel siding", "CS-WSP": "continuously sheathed wood structural panel",
} as const;
export type BracingMethod = keyof typeof BRACING_METHODS;
/** Real methods that turn on details the model doesn't hold (straps, hold-downs, headers, veneer). */
export const BRACING_METHODS_REFUSED = ["ABW", "PFH", "PFG", "CS-G", "CS-PF", "CS-SFB", "BV-WSP"] as const;

const source = z.string({ error: "names its source" }).trim().min(3).max(160);
const ident = z.string().trim().min(1).max(200);
const feet = (max: number) => z.number().finite().positive().max(max);

const basis = z.strictObject({
  dwelling: z.strictObject({ kind: z.enum(["detached", "townhouse"]), source }),
  wind: z.strictObject({ mph: z.number().finite().min(80).max(250), exposure: z.enum(["B", "C", "D"]), source }),
  seismic: z.strictObject({ sdc: z.enum(["A", "B", "C", "D0", "D1", "D2", "E"]), source }),
  /** Stone or masonry veneer above the first story has bracing rules of its own (R602.10.6.5). */
  veneer: z.strictObject({ kind: z.enum(["none", "first_story", "above"]), source }),
  /** The dead loads Table R602.10.3(4) adjusts for. Needed where the seismic table applies. */
  dead: z.strictObject({ wallPsf: z.number().finite().positive().max(50), roofPsf: z.number().finite().positive().max(50), source }).optional(),
  /** Table R602.10.3(1) holds only where uplift is resisted by R602.3.5. */
  upliftPath: z.strictObject({ text: z.string().trim().min(3).max(200), source }).optional(),
});
export type WallBracingBasis = z.infer<typeof basis>;

const story = z.strictObject({
  level: ident,
  supports: z.enum(["roof", "roof_1_floor", "roof_2_floors"]),
  /** Story height as Tables R602.10.3(2) and (4) use it. */
  heightFt: feet(20),
  eaveToRidgeFt: z.number().finite().min(0).max(40),
  source,
});
export type WallBracingStory = z.infer<typeof story>;

const wall = z.strictObject({
  wall: ident,
  method: z.string().trim().min(2).max(10),
  /** Gypsum board method: on one side it counts half. */
  sides: z.union([z.literal(1), z.literal(2)]).optional(),
  /** Which parts are braced panels, feet from the wall's start. Left out, every full-height piece is. */
  panels: z.array(z.strictObject({ from: z.number().finite().min(0).max(300), to: z.number().finite().positive().max(300) })).max(12).optional(),
});
const line = z.strictObject({
  id: z.string().trim().min(1).max(24),
  direction: z.enum(["x", "y"]),
  walls: z.array(wall).min(1).max(16),
  /** Table R602.10.3(1)'s length for this line before adjustment, and the line spacing it was read for. */
  wind: z.strictObject({ ft: feet(200), spacingFt: feet(60), source }).optional(),
  /** Table R602.10.3(3)'s length, and the line length it was read for. */
  seismic: z.strictObject({ ft: feet(200), lineLengthFt: feet(50), source }).optional(),
  /** Continuous sheathing: the least panel length by the opening beside it (Table R602.10.5). */
  minPanelIn: z.strictObject({ in: z.number().finite().min(16).max(120), source }).optional(),
  gypsumInside: z.boolean(),
  blocked: z.boolean(),
  /** An 800 lb hold-down on every panel's end studs (Table R602.10.3(2) item 5). */
  holdDown800: z.boolean().optional(),
  /** Gypsum board fastened at 4 in. with its joints blocked (item 7). */
  gypsumAt4In: z.boolean().optional(),
  /** How the line's ends are built, where the code turns on it: R602.10.2.2.1 in SDC D, R602.10.7 for continuous sheathing. */
  ends: z.strictObject({ as: z.enum(["panel_each_side", "hold_down"]), source }).optional(),
});
export type WallBracingLine = z.infer<typeof line>;

const BASIS: JsonField<WallBracingBasis> = { key: "struct.wall_bracing_basis", max: 2000, label: "Wall bracing basis", property: "Basis", schema: basis, description: "JSON: dwelling, wind { mph, exposure }, seismic { sdc }, veneer, dead?, upliftPath?, each with its source." };
const STORIES: JsonField<WallBracingStory[]> = { key: "struct.wall_bracing_stories", max: 1600, label: "Wall bracing stories", property: "Stories", schema: z.array(story).min(1).max(4), description: "JSON list: { level, supports: roof | roof_1_floor | roof_2_floors, heightFt, eaveToRidgeFt, source }." };
const LINES: JsonField<WallBracingLine[]> = { key: "struct.wall_bracing_lines", max: 16000, label: "Braced wall lines", property: "Lines", schema: z.array(line).min(1).max(30), description: "JSON list: { id, direction, walls: [{ wall, method, sides?, panels? }], wind?, seismic?, minPanelIn?, gypsumInside, blocked, holdDown800?, gypsumAt4In?, ends? }. The table lengths are the engineer's reading, with their source." };

export const wallBracingParameters = (): PackParameterSet["parameters"] => jsonParameters([BASIS, STORIES, LINES], { classId: WALL_BRACING_CLASS, group: "Wall bracing", pset: "MutinyBIM_WallBracing" });
export const isWallBracing = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === WALL_BRACING_CLASS;

export interface WallBracingSettings { readonly basis: WallBracingBasis | null; readonly stories: readonly WallBracingStory[]; readonly lines: readonly WallBracingLine[] }
export function readWallBracingSettings(el: BimElement): { readonly settings: WallBracingSettings; readonly problems: readonly string[] } {
  const problems: string[] = [];
  return { settings: { basis: readJson(el, BASIS, problems) ?? null, stories: readJson(el, STORIES, problems) ?? [], lines: readJson(el, LINES, problems) ?? [] }, problems };
}
export function wallBracingValues(s: { readonly basis: WallBracingBasis; readonly stories: readonly WallBracingStory[]; readonly lines: readonly WallBracingLine[] }): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const out: Record<string, string | null> = {};
  const refused = writeJson(BASIS, s.basis, out) ?? writeJson(STORIES, [...s.stories], out) ?? writeJson(LINES, [...s.lines], out);
  if (refused) return { refused };
  const twice = s.lines.map((l) => l.id).find((id, i, all) => all.indexOf(id) !== i) ?? s.stories.map((l) => l.level).find((id, i, all) => all.indexOf(id) !== i);
  return twice ? { refused: `${twice} is listed twice.` } : { values: out };
}
