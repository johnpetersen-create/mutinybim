// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";
import { panelConnectionSchema } from "./panel-connections";
import { panelConstructionSchema, type PanelConstruction } from "./panel-construction";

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

/** The methods of Table R602.10.4. */
export const BRACING_METHODS = {
  LIB: "let-in bracing", DWB: "diagonal wood boards", WSP: "wood structural panel", SFB: "structural fiberboard", GB: "gypsum board", PBS: "particleboard",
  PCP: "portland cement plaster", HPS: "hardboard panel siding", "CS-WSP": "continuously sheathed wood structural panel",
  ABW: "alternate braced wall panel", PFH: "portal frame with hold-downs", PFG: "portal frame at a garage door", "CS-G": "continuous sheathing beside a garage door", "CS-PF": "continuously sheathed portal frame",
  "CS-SFB": "continuously sheathed structural fiberboard", "BV-WSP": "wood structural panel behind stone or masonry veneer",
} as const;
export type BracingMethod = keyof typeof BRACING_METHODS;

const source = z.string({ error: "names its source" }).trim().min(3).max(160);
const ident = z.string().trim().min(1).max(200);
const feet = (max: number) => z.number().finite().positive().max(max);

const basis = z.strictObject({
  dwelling: z.strictObject({ kind: z.enum(["detached", "townhouse"]), source }),
  wind: z.strictObject({ mph: z.number().finite().min(80).max(250), exposure: z.enum(["B", "C", "D"]), source }),
  seismic: z.strictObject({ sdc: z.enum(["A", "B", "C", "D0", "D1", "D2", "E"]), source }),
  /** Stone or masonry veneer above the first story has bracing rules of its own (R602.10.6.5). limited: the veneer above, for R602.10.6.5.3. */
  veneer: z.strictObject({
    kind: z.enum(["none", "first_story", "above"]), source,
    limited: z.strictObject({
      stories: z.number().int().min(1).max(4), thicknessIn: z.number().finite().positive().max(24), gableFt: z.number().finite().min(0).max(40),
      /** On parts of several walls, by their share of the second floor's area; or one wall entire and no other. */
      on: z.union([z.strictObject({ areaPercent: z.number().finite().min(0).max(100) }), z.literal("one_whole_wall")]), source,
    }).optional(),
  }),
  /** The dead loads Table R602.10.3(4) adjusts for. Needed where the seismic table applies. */
  dead: z.strictObject({ wallPsf: z.number().finite().positive().max(50), roofPsf: z.number().finite().positive().max(50), source }).optional(),
  /** Table R602.10.3(1) holds only where uplift is resisted by R602.3.5. */
  /** A lateral system that carries the whole load on its own, as a second check of the same walls. Without it a wall length counts in one of the two. */
  alsoDesigned: z.strictObject({ lateral: z.string().trim().min(1).max(200), source }).optional(),
  /** SDC D0 to D2: a room that needs its two braced wall lines up to 35 ft apart, where every other pair is at most 25 ft. */
  wideRooms: z.array(z.strictObject({ lines: z.tuple([z.string().trim().min(1).max(60), z.string().trim().min(1).max(60)]), areaSqFt: z.number().finite().positive().max(10_000), source })).max(8).optional(),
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
  /** Its walls are cripple walls (R602.10.10). Then supports, heightFt and the lines' table lengths are those of the wall above, unless they count as a story. */
  cripple: z.strictObject({
    /** Counted as a story: a must over 48 in, a choice under it (R602.10.10.3). */
    asStory: z.boolean(),
    /** Under 14 in: solid blocking, or sheathed on one side end to end (R602.9). */
    lowWallAs: z.enum(["solid_blocking", "continuous_sheathing"]).optional(),
    /** Edge fasteners at 4 in, for the 0.7 of R602.10.10.1. */
    edge4In: z.boolean().optional(),
    /** An interior braced line has no continuous foundation: 1.5 times on these (R602.10.10.1). */
    interiorUnsupported: z.boolean(), continuousFoundation: z.boolean(),
  }).optional(),
});
export type WallBracingStory = z.infer<typeof story>;

const pounds = z.number().finite().positive().max(50000);
/** What a panel of R602.10.6 turns on and the walls don't show. Forces are the engineer's reading, with the wall and opening read for. */
const alternate = z.strictObject({
  /** The portal header's top, from the wall's base. */
  headerFt: feet(20).optional(),
  garageDoor: z.boolean().optional(),
  roofCoveringPsf: z.number().finite().min(0).max(50).optional(),
  /** Table R602.10.6.1 (ABW) or Figure R602.10.6.2 (PFH), and the device's allowable load. */
  holdDown: z.strictObject({ needLb: pounds, wallFt: feet(20), haveLb: pounds, source }).optional(),
  /** Table R602.10.6.4, and the strap's allowable load. */
  strap: z.strictObject({ needLb: pounds, openingFt: feet(20), wallFt: feet(20), ponyFt: z.number().finite().min(0).max(10), haveLb: pounds, source,
    /** The wind and the studs its row is for. Without them the reading isn't tied to the basis, and the panel doesn't count. */
    mph: z.number().finite().min(80).max(250).optional(), exposure: z.enum(["B", "C", "D"]).optional(), studs: z.enum(["2x4", "2x6"]).optional(),
  }).optional(),
  /** A note kept from before the figure's items were checked one by one. It verifies nothing. */
  figure: z.strictObject({ text: z.string().trim().min(3).max(200), source }).optional(),
  /** Method BV-WSP: why Table R602.10.6.5.4 asks for no hold-down here. */
  noHoldDown: z.strictObject({ source }).optional(),
});
export type AlternatePanelBasis = z.infer<typeof alternate>;

const wall = z.strictObject({
  wall: ident,
  method: z.string().trim().min(2).max(10),
  /** Gypsum board method: on one side it counts half. */
  sides: z.union([z.literal(1), z.literal(2)]).optional(),
  /** Which parts are braced panels, feet from the wall's start. Left out, every full-height piece is. */
  panels: z.array(z.strictObject({ from: z.number().finite().min(0).max(300), to: z.number().finite().positive().max(300) })).max(12).optional(),
  /** How its panels are built: the id of one of the set's constructions. */
  construction: z.string().trim().min(1).max(40).optional(),
  /** Methods ABW, PFH, PFG, CS-G, CS-PF and BV-WSP. A wall with two methods is listed once for each, with its panels. */
  alternate: alternate.optional(),
  /** How its panels join the floor or roof above and below, and what is under them (R602.10.8, R602.10.9). Left out, that isn't checked. */
  connection: panelConnectionSchema.optional(),
});
const line = z.strictObject({
  id: z.string().trim().min(1).max(24),
  /** angled: a line of its own along its first wall, for a wall over 8 ft at an angle (R602.10.1.4). */
  direction: z.enum(["x", "y", "angled"]),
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
  /** How the line's ends are built, where the code turns on it: R602.10.2.2.1 in SDC D, R602.10.7 for continuous sheathing. holdDownLb: the end hold-downs' allowable load. */
  ends: z.strictObject({ as: z.enum(["panel_each_side", "hold_down"]), holdDownLb: z.number().positive().max(50000).optional(), source }).optional(),
  /** Designed instead (R602.10, R301.1): the lateral system that has it, or where the design is. Then nothing here is worked out for it. */
  designed: z.strictObject({ lateral: ident.optional(), source }).optional(),
});
export type WallBracingLine = z.infer<typeof line>;

const BASIS: JsonField<WallBracingBasis> = { key: "struct.wall_bracing_basis", max: 2400, label: "Wall bracing basis", property: "Basis", schema: basis, description: "JSON: dwelling, wind { mph, exposure }, seismic { sdc }, veneer, dead?, upliftPath?, wideRooms? [{ lines, areaSqFt }], alsoDesigned? { lateral }, each with its source." };
const STORIES: JsonField<WallBracingStory[]> = { key: "struct.wall_bracing_stories", max: 2400, label: "Wall bracing stories", property: "Stories", schema: z.array(story).min(1).max(5), description: "JSON list: { level, supports: roof | roof_1_floor | roof_2_floors, heightFt, eaveToRidgeFt, source, cripple? }." };
const LINES: JsonField<WallBracingLine[]> = { key: "struct.wall_bracing_lines", max: 16000, label: "Braced wall lines", property: "Lines", schema: z.array(line).min(1).max(30), description: "JSON list: { id, direction, walls: [{ wall, method, sides?, connection?, panels?, construction?, alternate? }], wind?, seismic?, minPanelIn?, gypsumInside, blocked, holdDown800?, gypsumAt4In?, ends?, designed? }. The table lengths are the engineer's reading, with their source." };
const CONSTRUCTIONS: JsonField<PanelConstruction[]> = { key: "struct.wall_bracing_constructions", max: 8000, label: "Braced panel constructions", property: "Constructions", schema: z.array(panelConstructionSchema).max(12), description: "JSON list, each named by a wall's construction: { id, source, sheathing?, fasteners?, header?, posts?, bolts?, foundation?, smallHoldDownLb?, details? { header?, studs?, strap?, holdDowns?, bolts?, support? } }. What the engineer states of how a panel is built, checked against the code's least." };

export const wallBracingParameters = (): PackParameterSet["parameters"] => jsonParameters([BASIS, STORIES, LINES, CONSTRUCTIONS], { classId: WALL_BRACING_CLASS, group: "Wall bracing", pset: "MutinyBIM_WallBracing" });
export const isWallBracing = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === WALL_BRACING_CLASS;

export interface WallBracingSettings { readonly basis: WallBracingBasis | null; readonly stories: readonly WallBracingStory[]; readonly lines: readonly WallBracingLine[]; readonly constructions: readonly PanelConstruction[] }
export function readWallBracingSettings(el: BimElement): { readonly settings: WallBracingSettings; readonly problems: readonly string[] } {
  const problems: string[] = [];
  return { settings: { basis: readJson(el, BASIS, problems) ?? null, stories: readJson(el, STORIES, problems) ?? [], lines: readJson(el, LINES, problems) ?? [], constructions: readJson(el, CONSTRUCTIONS, problems) ?? [] }, problems };
}
export function wallBracingValues(s: { readonly basis: WallBracingBasis; readonly stories: readonly WallBracingStory[]; readonly lines: readonly WallBracingLine[]; readonly constructions?: readonly PanelConstruction[] | undefined }): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const out: Record<string, string | null> = {};
  const constructions = s.constructions ?? [];
  const refused = writeJson(BASIS, s.basis, out) ?? writeJson(STORIES, [...s.stories], out) ?? writeJson(LINES, [...s.lines], out) ?? writeJson(CONSTRUCTIONS, [...constructions], out);
  if (refused) return { refused };
  const twice = (ids: readonly string[]) => ids.find((id, i) => ids.indexOf(id) !== i);
  const doubled = twice(s.lines.map((l) => l.id)) ?? twice(s.stories.map((l) => l.level)) ?? twice(constructions.map((c) => c.id));
  if (doubled) return { refused: `${doubled} is listed twice.` };
  const lost = s.lines.flatMap((l) => l.walls.map((w) => w.construction)).find((id) => id !== undefined && !constructions.some((c) => c.id === id));
  return lost ? { refused: `${lost} is named as a construction and isn't one of the set's constructions.` } : { values: out };
}
