// SPDX-License-Identifier: Apache-2.0
import type { CatalogEntryTypeRow } from "@permitzip/bim-kernel";
import { z } from "zod";
import { CONTAMINANTS, IAQP_EDITIONS } from "./contaminants";
import { AREA_EMISSION_UNITS, CONCENTRATION_UNITS, EMISSION_UNITS } from "./units";

/**
 * What an engineer states for an indoor air quality calculation, and the
 * catalog record (`iaq_design`) that keeps it in the model. Each number that
 * can't be read from the model carries the source it came from. A number that
 * isn't given is left out, and the result says so.
 */

const id = z.string().trim().min(1).max(60).regex(/^[a-z][a-z0-9_]*$/, "use lower case letters, digits and underscores");
const words = (max: number) => z.string().trim().min(1).max(max);
const source = words(300).describe("Where the number was read: a report, standard, data sheet or measurement.");
const flow = z.number().min(0).max(1_000_000);
const amount = z.number().min(0).max(1e12);

const emission = z.strictObject({ value: amount, unit: z.enum(EMISSION_UNITS), source });

const contaminant = z
  .strictObject({
    id: id.describe(`One of ${CONTAMINANTS.map((c) => c.id).join(", ")}, or an id of your own with name and unit.`),
    name: words(80).optional(),
    unit: z.enum(CONCENTRATION_UNITS).optional().describe("Concentration unit of a contaminant of your own. A known one has its own unit."),
    molarMass: z.number().positive().max(2000).optional().describe("g/mol, to relate mass and volume of a gas of your own."),
    role: z.enum(["test", "indicator"]).optional().describe("indicator: reported beside the tests, never counted in them (CO2 by default)."),
    outdoor: z.strictObject({ value: amount, source }).optional().describe("Outdoor concentration in the contaminant's unit."),
    perPerson: emission.optional().describe("Given off by one person."),
    perArea: z.strictObject({ value: amount, unit: z.enum(AREA_EMISSION_UNITS), source }).optional().describe("Given off by the room and its contents, per floor area."),
    sources: z.array(z.strictObject({ zone: words(200), value: amount, unit: z.enum(EMISSION_UNITS), source })).max(200).optional().describe("Anything else in one zone, by zone id."),
    limit: z.strictObject({ value: z.number().positive().max(1e12), source }).optional().describe("A concentration limit of the project's own. Where the standard sets one too, the lower governs."),
  })
  .superRefine((c, ctx) => {
    const known = CONTAMINANTS.find((k) => k.id === c.id);
    if (known && c.unit !== undefined && c.unit !== known.unit) ctx.addIssue({ code: "custom", path: ["unit"], message: `${known.name} is worked in ${known.unit}. Give its outdoor level and limit in that unit and leave unit out` });
    if (known && (c.name !== undefined || c.molarMass !== undefined)) ctx.addIssue({ code: "custom", message: `${known.name} has its own name and molar mass. Leave name and molarMass out` });
    if (!known && (c.name === undefined || c.unit === undefined)) ctx.addIssue({ code: "custom", message: `"${c.id}" isn't a contaminant MutinyBIM knows. Give it a name and a unit` });
  });

const removal = z
  .strictObject({
    contaminant: id,
    fraction: z.number().min(0).max(1).optional().describe("Fraction removed in one pass, for a cleaner in the unit."),
    cleanAirCfm: flow.optional().describe("Clean air rate in cfm, for a cleaner in a room."),
    endOfLifeCleanAirCfm: flow.optional().describe("Clean air rate in cfm when a room cleaner's media is due for replacement. The lower of the two is credited."),
    endOfLife: z.number().min(0).max(1).optional().describe("Fraction removed in one pass when the media is due for replacement. The lower of the two is credited."),
    test: z.strictObject({ method: words(160), conditions: words(300), source }).optional().describe("The test the number comes from. Without it the number is a claim and gets no credit."),
  });

const cleaner = z
  .strictObject({
    id,
    name: words(120),
    position: z.enum(["outdoor_air", "return", "supply", "room"]).describe("The airstream it cleans: outdoor_air before mixing, return before mixing, supply after mixing, or room."),
    zone: words(200).optional().describe("The zone id, for a cleaner in a room."),
    share: z.number().gt(0).max(1).default(1).describe("Share of that airstream that passes through it."),
    removal: z.array(removal).max(60).default([]),
    ozone: z.strictObject({ mgPerHour: z.number().min(0).max(1e6), source }).optional().describe("Ozone it gives off. 0 needs a source too. Left out: not known."),
  })
  .superRefine((c, ctx) => {
    const room = c.position === "room";
    if (room && c.zone === undefined) ctx.addIssue({ code: "custom", path: ["zone"], message: `Say which zone "${c.name}" is in` });
    if (!room && c.zone !== undefined) ctx.addIssue({ code: "custom", path: ["zone"], message: `"${c.name}" cleans the unit's air, so leave zone out` });
    if (room && c.share !== 1) ctx.addIssue({ code: "custom", path: ["share"], message: `"${c.name}" is in a room: its clean air rate already says how much air it cleans. Leave share out` });
    const seen = new Set<string>();
    c.removal.forEach((r, i) => {
      if (seen.has(r.contaminant)) ctx.addIssue({ code: "custom", path: ["removal", i], message: `${r.contaminant} is listed twice for "${c.name}"` });
      seen.add(r.contaminant);
      if (room ? r.cleanAirCfm === undefined || r.fraction !== undefined || r.endOfLife !== undefined : r.fraction === undefined || r.cleanAirCfm !== undefined || r.endOfLifeCleanAirCfm !== undefined)
        ctx.addIssue({ code: "custom", path: ["removal", i], message: room ? `"${c.name}" is in a room: give cleanAirCfm for ${r.contaminant}, not a fraction` : `"${c.name}" is in the unit: give the fraction of ${r.contaminant} removed in one pass, not cleanAirCfm` });
    });
  });

const zone = z.strictObject({
  id: words(200),
  name: words(200),
  people: z.number().min(0).max(100_000),
  areaFt2: z.number().positive().max(10_000_000),
  supplyCfm: z.number().positive().max(1_000_000).describe("Air supplied to the zone by the unit."),
  exhaustCfm: flow.default(0).describe("Air exhausted from the zone that never returns to the unit."),
  ez: z.number().positive().max(2).default(1).describe("Zone air distribution effectiveness."),
});

const unique = (key: string, noun: string) => (rows: readonly { readonly id: string }[], ctx: z.RefinementCtx): void => {
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    if (seen.has(r.id)) ctx.addIssue({ code: "custom", path: [i, key], message: `${noun} "${r.id}" is listed twice` });
    seen.add(r.id);
  });
};

const fields = {
  unitId: words(200).optional().describe("The unit in the model. Its zones, people, areas, airflows and the 403.3 rate are read from it."),
  system: words(200).optional().describe("System name, when no unit is given."),
  zones: z.array(zone).min(1).max(500).superRefine(unique("id", "Zone")).optional().describe("Zones by hand, when no unit is given."),
  outdoorAirCfm: flow.optional().describe("Proposed outdoor air. With unitId, defaults to the unit's scheduled outdoor air."),
  codeOutdoorAirCfm: z.number().positive().max(1_000_000).optional().describe("Outdoor air the unit needs by the 403.3 rates. With unitId it is calculated."),
  contaminants: z.array(contaminant).min(1).max(60).superRefine(unique("id", "Contaminant")),
  cleaners: z.array(cleaner).max(40).superRefine(unique("id", "Cleaner")).default([]),
  iaqProcedure: z
    .strictObject({ edition: z.enum(IAQP_EDITIONS), animals: z.boolean().default(false).describe("Animals other than people are kept here, so ammonia counts.") })
    .optional()
    .describe("Also compare with the limits of ASHRAE 62.1's Indoor Air Quality Procedure, from this edition."),
};

type Placed = { readonly unitId?: string | undefined; readonly zones?: readonly unknown[] | undefined; readonly codeOutdoorAirCfm?: number | undefined };
function placed(d: Placed, ctx: z.RefinementCtx): void {
  if ((d.unitId === undefined) === (d.zones === undefined)) ctx.addIssue({ code: "custom", message: "Give unitId to read a unit from the model, or zones to state them by hand, not both" });
  if (d.unitId !== undefined && d.codeOutdoorAirCfm !== undefined) ctx.addIssue({ code: "custom", path: ["codeOutdoorAirCfm"], message: "The 403.3 rate is calculated for a unit in the model. Leave codeOutdoorAirCfm out" });
}

export const iaqDesignSchema = z.strictObject(fields).superRefine(placed);
/** As written, before defaults. */
export type IaqDesignInput = z.input<typeof iaqDesignSchema>;
export type IaqDesign = z.output<typeof iaqDesignSchema>;

export const IAQ_DESIGN_TYPE = "iaq_design";
const recordSchema = z.strictObject({ type: z.literal(IAQ_DESIGN_TYPE), name: words(80), ...fields }).superRefine(placed);
export type IaqDesignEntry = z.output<typeof recordSchema>;

declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    iaq_design: IaqDesignEntry;
  }
}

const nameOf = (entry: object): string => {
  const name: unknown = Reflect.get(entry, "name");
  return typeof name === "string" ? name : "";
};

export const IAQ_DESIGN_CATALOG_ROW: CatalogEntryTypeRow = {
  type: IAQ_DESIGN_TYPE,
  idPrefix: IAQ_DESIGN_TYPE,
  label: "Indoor air quality design",
  schema: recordSchema,
  nameOf,
  trade: () => "Mechanical",
};

/** A saved record as a design, or the reason it can't be read. */
export function designOfRecord(entry: object): IaqDesign | string {
  const parsed = recordSchema.safeParse(entry);
  if (!parsed.success) return parsed.error.issues.map((i) => i.message).join("; ");
  const { type: _type, name: _name, ...design } = parsed.data;
  return design;
}
