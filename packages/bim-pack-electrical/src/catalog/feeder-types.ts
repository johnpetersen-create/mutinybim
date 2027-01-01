import { z } from "zod";
import { parseConductorSize } from "@permitzip/bim-calc";
import { conductorSetSchema, catalogEntryOf, catalogKey, catalogRecords, elementValues, linkAdapterId, linkDesign, serviceLinkName, type BimElement, type CatalogEntryTypeRow, type CatalogEntryUse, type ConductorSet, type ElectricalLinkDesign, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";

/**
 * Feeder types (moved from the kernel's catalog in round 12, stored bytes
 * unchanged): a feeder mark ("F225", "F100T") with its breaker, conductor
 * sets, ground and conduit. Feeders name it (`feederType` on the link); its
 * conductors are the feeder's unless the feeder has its own. Stored type
 * `feeder_type`, ids `etype:feeder:<MARK>`.
 */

type Elements = Readonly<Record<string, BimElement>>;

const text = (max: number) => z.string().trim().max(max);
const key = (max: number) => z.string().trim().min(1).max(max);

const conductorSchema = conductorSetSchema.safeExtend({
  /** Explicit phase-only inventory. A blank neutral size alone is inconclusive. */
  neutralCount: z.literal(0).optional(),
}).strip();

const raceway = z.object({
  /** "emt", "pvc40", "pvc80", or what the engineer writes ("RMC"). */
  type: key(12),
  /** Trade size as written: "2-1/2". */
  tradeSize: key(12),
});
export type FeederRaceway = z.infer<typeof raceway>;

export const feederTypeSchema = z.object({
  type: z.literal("feeder_type"),
  /** The mark drawn in the feeder oval and printed in the feeder schedule ("F225"). */
  mark: key(20),
  /** Overcurrent device trip, amps. */
  ratingA: z.number().positive().max(10_000),
  poles: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  conductors: conductorSchema,
  /** Conductor insulation as written ("THHN", "XHHW-2"). */
  insulation: key(12),
  /** Raceway above grade (one per set). */
  conduit: raceway.nullable(),
  /** Raceway below grade, when it differs. */
  conduitBelowGrade: raceway.nullable(),
  description: text(160),
  /** Where the sizes came from: the code calc that proposed them (with its clauses), or the engineer. */
  basis: z
    .object({
      source: z.enum(["calc", "engineer"]),
      text: text(400),
      cite: z.array(text(160)).max(16),
    })
    .optional(),
}).refine(({ conductors, poles }) => conductors.neutralCount !== 0 || (poles > 1 && conductors.neutralSize === undefined), {
  path: ["conductors", "neutralCount"],
  message: "Use zero neutrals only for a two- or three-pole type without a neutral size.",
});
export type FeederTypeEntry = z.infer<typeof feederTypeSchema>;

export function feederTypeOf(elements: Elements, mark: string): FeederTypeEntry | null {
  return catalogEntryOf(elements, "feeder_type", mark);
}

export const feederTypes = (model: Pick<ModelState, "elements">) => catalogRecords(model, "feeder_type");

/** Size token for print only. A stored "#2" already contains its prefix. */
export function feederSizeToken(size: string): string {
  return parseConductorSize(size) ?? size.replace(/^#(?=.)/, "");
}

/** As drawings write sizes: "#4/0", "250 kcmil". */
function wire(value: string): string {
  const size = feederSizeToken(value);
  return /^\d+$/.test(size) && Number(size) >= 250 ? `${size} kcmil` : `#${size}`;
}

/** Conductors as a feeder schedule prints them: "(2) sets of 4-#350, 1-#2 EGC Cu THHN". `hots` is how many hot conductors (poles). */
export function conductorText(c: ConductorSet, hots: number, insulation?: string): string {
  const neutral = c.neutralSize ? `, 1-${wire(c.neutralSize)} N` : "";
  const ground = c.groundSize ? `, 1-${wire(c.groundSize)} ${c.groundRole === "ssbj" ? "SSBJ" : "EGC"}` : "";
  return `${c.sets > 1 ? `(${c.sets}) sets of ` : ""}${hots}-${wire(c.phaseSize)}${neutral}${ground} ${c.material === "cu" ? "Cu" : "Al"}${insulation ? ` ${insulation}` : ""}`;
}

const CONDUIT_LABELS: Readonly<Record<string, string>> = { emt: "EMT", pvc40: "PVC Sch 40", pvc80: "PVC Sch 80" };

/** "2-1/2 in EMT". */
export function racewayText(r: { readonly type: string; readonly tradeSize: string }): string {
  return `${r.tradeSize} in ${CONDUIT_LABELS[r.type.toLowerCase()] ?? r.type}`;
}

/** A feeder type as one schedule line: "225 A 3P; 4-#4/0, 1-#4 EGC Cu THHN in 2-1/2 in EMT (each); below grade 3 in PVC Sch 40". */
export function feederTypeText(entry: FeederTypeEntry): string {
  const each = entry.conductors.sets > 1 ? " each" : "";
  const above = entry.conduit ? ` in ${racewayText(entry.conduit)}${each}` : "";
  const below = entry.conduitBelowGrade ? `; below grade ${racewayText(entry.conduitBelowGrade)}${each}` : "";
  return `${entry.ratingA} A ${entry.poles}P; ${conductorText(entry.conductors, entry.poles, entry.insulation)}${above}${below}`;
}

/** A feeder type as schedules, tags and the one-line read it (the shape a link-type catalog row returns). */
export interface FeederTypeScheduleRecord {
  readonly mark: string;
  readonly description?: string;
  readonly conductors?: ConductorSet;
  /** "3 in PVC Sch 40". */
  readonly conduitBelowGrade?: string;
  readonly conduitAboveGrade?: string;
  readonly ratingA: number;
  readonly poles: 1 | 2 | 3;
  readonly insulation: string;
  /** `feederTypeText`: the whole line. */
  readonly text: string;
}

const scheduleCache = new WeakMap<object, readonly FeederTypeScheduleRecord[]>();

/** Every feeder type in the catalog, in mark order, as schedules print it. Cached per model state. */
export function feederTypeScheduleRecords(elements: Elements): readonly FeederTypeScheduleRecord[] {
  const known = scheduleCache.get(elements);
  if (known) return known;
  const out = feederTypes({ elements }).map(({ entry: e }) => ({
    mark: e.mark,
    ...(e.description ? { description: e.description } : {}),
    conductors: e.conductors,
    ...(e.conduitBelowGrade ? { conduitBelowGrade: racewayText(e.conduitBelowGrade) } : {}),
    ...(e.conduit ? { conduitAboveGrade: racewayText(e.conduit) } : {}),
    ratingA: e.ratingA,
    poles: e.poles,
    insulation: e.insulation,
    text: feederTypeText(e),
  }));
  scheduleCache.set(elements, out);
  return out;
}

/** What a feeder or circuit is built with: its own conductors, else its feeder type's. */
export interface LinkConstruction {
  readonly conductors: ConductorSet | null;
  /** Where the conductors came from. */
  readonly conductorsFrom: "link" | "feeder_type" | null;
  /** The feeder type the link names, when the catalog has it. */
  readonly feederType: FeederTypeEntry | null;
  /** A mark the link names that the catalog doesn't have. */
  readonly missingFeederType: string | null;
}

/** The limits a link edit has (kernel `edit_service_link`), for records that skipped it. */
const inRange = (n: unknown, max: number) => n === undefined || (typeof n === "number" && n > 0 && n <= max);

/** Electrical adapter data supersedes the original fields, including after a clear.
 * Load estimates can also supply just a design, without a stored link. */
export function electricalLinkDesign(link: ServiceLink | Pick<ServiceLink, "electrical" | "design">): ElectricalLinkDesign | undefined {
  if ("trade" in link && linkAdapterId(link) !== "electrical") return undefined;
  const raw = linkDesign(link, "electrical");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  // Adapter records are open. Ignore unreadable values independently so an invalid
  // mark cannot reach catalogKey or hide an otherwise valid breaker and conductors.
  const e = raw as ElectricalLinkDesign;
  const mark = e.feederType;
  const cls = e.loadClass;
  const validMark = mark === undefined || (typeof mark === "string" && mark.trim() !== "");
  const validClass = cls === undefined || typeof cls === "string";
  const validRating = inRange(e.ratingA, 10_000);
  const validFrame = inRange(e.frameA, 10_000);
  const validLength = inRange(e.lengthFt, 100_000);
  if (validMark && validClass && validRating && validFrame && validLength) return e;
  const clean = { ...e };
  if (!validMark) delete clean.feederType;
  if (!validClass) delete clean.loadClass;
  if (!validRating) delete clean.ratingA;
  if (!validFrame) delete clean.frameA;
  if (!validLength) delete clean.lengthFt;
  return clean;
}

export function linkConstruction(elements: Elements, link: ServiceLink): LinkConstruction {
  const e = electricalLinkDesign(link);
  const mark = e?.feederType ?? null;
  const ft = mark ? feederTypeOf(elements, mark) : null;
  const own = e?.conductors ?? null;
  return {
    conductors: own ?? ft?.conductors ?? null,
    conductorsFrom: own ? "link" : ft ? "feeder_type" : null,
    feederType: ft,
    missingFeederType: mark && !ft ? mark : null,
  };
}

/** Resolve the role before replacing a complete conductor set. A new link
 * inherits from its named type. An edit starts from the active construction,
 * including instance overrides. Changing types must not silently change a bond. */
export function resolveConductorReplacement(
  elements: Elements, link: ServiceLink | undefined, mark: string | null | undefined, next: ConductorSet,
): { conductors: ConductorSet } | { missingType: string } | { conflictingRole: true } | { missingJumper: string | undefined } {
  if (next.groundRole) return { conductors: next };
  const current = link && linkConstruction(elements, link);
  const type = mark ? feederTypeOf(elements, mark) : null;
  if (mark && !type) return { missingType: mark };
  if (current?.missingFeederType && !current.conductors) return { missingType: current.missingFeederType };
  const saved = current ? current.conductors : type?.conductors;
  if (current && type && (type.conductors.groundRole === "ssbj") !== (saved?.groundRole === "ssbj")) {
    return { conflictingRole: true };
  }
  if (next.groundSize && saved?.groundRole) return { conductors: { ...next, groundRole: saved.groundRole } };
  if (saved?.groundRole === "ssbj") return { missingJumper: saved.groundSize };
  return { conductors: next };
}

/** Feeders name a feeder type by mark on the link. */
function feedersNaming(elements: Elements, key: string): CatalogEntryUse[] {
  const out: CatalogEntryUse[] = [];
  for (const el of elementValues(elements)) {
    if (el.kind !== "service_link") continue;
    const mark = electricalLinkDesign(el)?.feederType;
    if (mark && catalogKey(mark) === key) out.push({ id: el.id, name: serviceLinkName(elements, el) });
  }
  return out;
}

export const FEEDER_TYPE_ROW: CatalogEntryTypeRow = {
  type: "feeder_type",
  idPrefix: "feeder",
  label: "Feeder type",
  schema: feederTypeSchema,
  nameOf: (entry) => {
    const mark = (entry as { readonly mark?: unknown }).mark;
    return typeof mark === "string" ? mark : "";
  },
  summary: (entry) => {
    const parsed = feederTypeSchema.safeParse(entry);
    return parsed.success ? feederTypeText(parsed.data) : "";
  },
  trade: () => "electrical",
  references: {
    plural: "feeders",
    find: feedersNaming,
    rename: (el, name) => {
      if (el.kind !== "service_link") return null;
      // Patch the stored record so renaming a mark preserves every other field.
      const raw = linkDesign(el, "electrical");
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const electrical = { ...raw, feederType: name };
      return el.design?.["electrical"] !== undefined
        ? { element: { ...el, design: { ...el.design, electrical } } }
        : { element: { ...el, electrical } };
    },
  },
};
