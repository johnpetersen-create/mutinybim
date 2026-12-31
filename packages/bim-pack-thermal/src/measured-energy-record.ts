// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId,
  draftElements,
  finish,
  GLOBAL_PARTITION,
  guard,
  isLiveElement,
  refuse,
  TrackedReader,
  type BimElement,
  type ElementKindItem,
  type ModelElementBase,
} from "@permitzip/bim-kernel";
import type { PackClass, PackCommandDef } from "@permitzip/bim-pack/runtime";
import {
  MEASURED_ENERGY_FUELS,
  MEASURED_ENERGY_RECORD_KIND,
  MEASURED_ENERGY_UNIT_KWH,
  measuredSeriesDigest,
  meterLookup,
  readMeasuredEnergyRecord,
  readMeasuredSeries,
  type MeasuredEnergyFuel,
  type MeasuredEnergyRevisionEntry,
  type MeasuredEnergyUnit,
  type MeasuredSeries,
} from "./measured-energy";

/**
 * Versioned model record for measured energy series (`mechanical.measured_energy`,
 * #2297 Later Step 1).
 *
 * Stored as an add-on record (`nature: "record"`, `upgrade: { newForOlderPeers: true }`),
 * leaving `bim-kernel` completely trade-free. Every update increments
 * `recordVersion`, appends a compact digest entry to `revisionHistory`, preserves
 * explicit `null` missing months (never converting them to zero), and preserves
 * every monthly reading's source pointer.
 */

export const SAVE_MEASURED_ENERGY_COMMAND_TYPE = "mechanical.save_measured_energy";

const MAX_REVISION_HISTORY = 24;
const UNITS = Object.keys(MEASURED_ENERGY_UNIT_KWH) as [MeasuredEnergyUnit, ...MeasuredEnergyUnit[]];

const sourceSchema = z.union([
  z.string().trim().min(1).max(400),
  z
    .object({
      ref: z.string().trim().min(1).max(400),
      digest: z.string().trim().min(1).max(200).optional(),
    })
    .strict(),
]);

const readingSchema = z.union([
  z.number().finite().nullable(),
  z
    .object({
      value: z.number().finite().nullable(),
      source: sourceSchema.optional(),
    })
    .strict(),
]);

const meterSchema = z.union([
  z.string().trim().min(1).max(400),
  z.object({ element: z.string().trim().min(1).max(120) }).strict(),
]);

const seriesSchema = z
  .object({
    meter: meterSchema,
    fuel: z.enum(MEASURED_ENERGY_FUELS),
    unit: z.enum(UNITS),
    scope: z.string().trim().min(1).max(400).optional(),
    source: sourceSchema.optional(),
    systemIds: z.array(z.string().trim().min(1).max(120)).max(32).optional(),
    months: z.record(z.string(), readingSchema),
  })
  .strict();

export const saveMeasuredEnergySchema = z
  .object({
    type: z.literal(SAVE_MEASURED_ENERGY_COMMAND_TYPE),
    id: z.string().trim().min(1).max(120),
    /** Optimistic concurrency guard: null expects a new record; integer >= 0 expects the current element version. */
    expectedVersion: z.number().int().nonnegative().nullable().optional(),
    series: seriesSchema,
    note: z.string().trim().min(1).max(400).optional(),
    recordedAt: z.string().trim().min(4).max(40).optional(),
  })
  .strict();

export type SaveMeasuredEnergyCommand = z.infer<typeof saveMeasuredEnergySchema>;

declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes {
    "mechanical.save_measured_energy": SaveMeasuredEnergyCommand;
  }
}

export interface StoredMeasuredEnergyElement extends ModelElementBase {
  readonly kind: typeof MEASURED_ENERGY_RECORD_KIND;
  readonly recordVersion: number;
  readonly digest: string;
  readonly year: number;
  readonly meter: string | { readonly element: string };
  readonly fuel: MeasuredEnergyFuel;
  readonly unit: MeasuredEnergyUnit;
  readonly scope: string;
  readonly source?: { readonly ref: string; readonly digest?: string };
  readonly systemIds?: readonly string[];
  readonly months: Readonly<Record<string, number | null | { readonly value: number | null; readonly source?: { readonly ref: string; readonly digest?: string } }>>;
  readonly recordedAt?: string;
  readonly note?: string;
  readonly revisionHistory: readonly MeasuredEnergyRevisionEntry[];
}

export const MEASURED_ENERGY_RECORD_CLASS: PackClass = {
  id: MEASURED_ENERGY_RECORD_KIND,
  label: "Measured energy series",
  discipline: "mechanical",
  recognize: { elementKinds: [MEASURED_ENERGY_RECORD_KIND] },
  description: "Versioned monthly measured energy readings with per-reading source pointers and explicit null missing months",
};

export const MEASURED_ENERGY_RECORD_KIND_ROW: ElementKindItem = {
  kind: MEASURED_ENERGY_RECORD_KIND,
  label: "Measured energy series",
  nature: "record",
  upgrade: { newForOlderPeers: true },
  read: (record) => (readMeasuredEnergyRecord(record) ? { ok: true } : { ok: false, reason: "A measured energy series record requires a valid meter, fuel, unit, calendar year, readings, version, and digest." }),
  tagText: (el) => {
    const rec = readMeasuredEnergyRecord(el);
    if (!rec) return null;
    const label = typeof rec.series.meter === "string" ? rec.series.meter : rec.series.meter.element;
    return `${label} ${rec.series.fuel} ${rec.year} (v${rec.recordVersion})`;
  },
  describes: (el) => {
    const rec = readMeasuredEnergyRecord(el);
    if (!rec) return [];
    const ids: string[] = [];
    if (typeof rec.series.meter !== "string") ids.push(rec.series.meter.element);
    if (rec.series.systemIds) ids.push(...rec.series.systemIds);
    return ids;
  },
  validateValues: () => "Measured energy records are updated with mechanical.save_measured_energy (thermal.saveMeasuredSeries) so version history and reading sources stay valid.",
};

export const SAVE_MEASURED_ENERGY_COMMAND: PackCommandDef = {
  type: SAVE_MEASURED_ENERGY_COMMAND_TYPE,
  schema: saveMeasuredEnergySchema,
  execute(model, command) {
    return guard(() => {
      const parsed = saveMeasuredEnergySchema.safeParse(command);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        refuse(
          "invalid_value",
          `Invalid measured energy record command${issue ? ` (${issue.path.join(".")}: ${issue.message})` : ""}`,
        );
      }
      const input = parsed.data;
      const reader = new TrackedReader(model);
      const recordId = asElementId(input.id);

      let seriesData: ReturnType<typeof readMeasuredSeries>;
      try {
        seriesData = readMeasuredSeries(input.series, "series");
      } catch (err) {
        refuse("invalid_value", err instanceof Error ? err.message : String(err));
      }
      if (seriesData.year === undefined) {
        refuse("invalid_value", 'A stored measured energy series needs at least one calendar month key (such as "2026-01": null or a number) so its year is recorded.');
      }

      const priorEl = reader.find(recordId);
      let priorRec: ReturnType<typeof readMeasuredEnergyRecord> = null;
      if (priorEl) {
        if (!isLiveElement(priorEl) || String(priorEl.kind) !== MEASURED_ENERGY_RECORD_KIND) {
          refuse("already_exists", `${input.id} is already used by another element.`, [recordId]);
        }
        priorRec = readMeasuredEnergyRecord(priorEl);
      }

      if (input.expectedVersion !== undefined) {
        const currentVer = priorEl ? priorEl.version : null;
        if (input.expectedVersion !== currentVer) {
          refuse(
            "invalid_value",
            currentVer === null
              ? `Measured energy record "${input.id}" does not exist yet (expected version ${input.expectedVersion}).`
              : input.expectedVersion === null
                ? `Measured energy record "${input.id}" already exists at version ${currentVer}. Pass expectedVersion: ${currentVer} to update it.`
                : `Measured energy record "${input.id}" changed since you read it (expected version ${input.expectedVersion}, current version ${currentVer}). Read it again before updating.`,
            [recordId],
          );
        }
      }

      // Resolve meter element when referencing a model element so deletes/edits track concurrency cleanly.
      let canonicalMeter: string | { readonly element: string } = seriesData.label;
      let partition = priorEl?.partition ?? GLOBAL_PARTITION;
      if (seriesData.element !== undefined) {
        let found: ReturnType<ReturnType<typeof meterLookup>>;
        try {
          found = meterLookup(model)(seriesData.element);
        } catch (err) {
          refuse("invalid_value", err instanceof Error ? err.message : String(err));
        }
        if (!found) {
          refuse("element_not_found", `Meter element "${seriesData.element}" is not in the model. Place the meter first or save the series with a text meter label.`, [asElementId(seriesData.element)]);
        }
        const meterEl = reader.get(asElementId(found.id));
        if (meterEl.partition) partition = meterEl.partition;
        canonicalMeter = { element: found.id };
      }

      // Validate explicit systemIds against live mep_system elements.
      const canonicalSystemIds: string[] = [];
      for (const sid of seriesData.systemIds ?? []) {
        const sysEl = reader.find(asElementId(sid));
        if (!sysEl || !isLiveElement(sysEl) || sysEl.kind !== "mep_system") {
          refuse("invalid_value", `System "${sid}" is not a live mep_system in the model.`, [asElementId(sid)]);
        }
        reader.get(sysEl.id);
        canonicalSystemIds.push(sysEl.id);
      }

      const canonicalMonths: Record<string, number | null | { readonly value: number | null; readonly source?: { readonly ref: string; readonly digest?: string } }> = {};
      let readingsCount = 0;
      let missingCount = 0;
      for (const [mIdx, entry] of [...seriesData.months.entries()].sort((a, b) => a[0] - b[0])) {
        const key = `${seriesData.year}-${String(mIdx + 1).padStart(2, "0")}`;
        if (entry.raw === null) {
          missingCount += 1;
          canonicalMonths[key] = entry.source ? { value: null, source: entry.source } : null;
        } else if (typeof entry.raw === "number" && Number.isFinite(entry.raw)) {
          readingsCount += 1;
          canonicalMonths[key] = entry.source ? { value: entry.raw, source: entry.source } : entry.raw;
        } else {
          refuse("invalid_value", `Month ${key} must be a finite number or null.`);
        }
      }

      const canonicalSeries: MeasuredSeries = {
        meter: canonicalMeter,
        fuel: seriesData.fuel,
        unit: seriesData.unit,
        scope: seriesData.scope,
        ...(seriesData.source ? { source: seriesData.source } : {}),
        ...(canonicalSystemIds.length > 0 ? { systemIds: canonicalSystemIds } : {}),
        months: canonicalMonths,
      };
      const digest = measuredSeriesDigest(canonicalSeries);
      const nextRecordVersion = (priorRec?.recordVersion ?? 0) + 1;
      const historyEntry: MeasuredEnergyRevisionEntry = {
        recordVersion: nextRecordVersion,
        digest,
        readingsCount,
        missingCount,
        ...(input.recordedAt ? { recordedAt: input.recordedAt } : {}),
        ...(input.note ? { note: input.note } : {}),
      };
      const revisionHistory = [...(priorRec?.revisionHistory ?? []), historyEntry].slice(-MAX_REVISION_HISTORY);

      const nextRecord: StoredMeasuredEnergyElement = {
        id: recordId,
        kind: MEASURED_ENERGY_RECORD_KIND,
        version: priorEl?.version ?? 0,
        authoredRev: priorEl?.authoredRev ?? {},
        partition,
        recordVersion: nextRecordVersion,
        digest,
        year: seriesData.year,
        meter: canonicalMeter,
        fuel: seriesData.fuel,
        unit: seriesData.unit,
        scope: seriesData.scope,
        ...(seriesData.source ? { source: seriesData.source } : {}),
        ...(canonicalSystemIds.length > 0 ? { systemIds: canonicalSystemIds } : {}),
        months: canonicalMonths,
        ...(input.recordedAt ? { recordedAt: input.recordedAt } : {}),
        ...(input.note ? { note: input.note } : {}),
        revisionHistory,
      };

      const working: Record<string, BimElement | StoredMeasuredEnergyElement> = draftElements(model.elements);
      working[recordId] = nextRecord;
      const verb = priorRec ? `Updated measured energy record "${input.id}" to v${nextRecordVersion}` : `Saved measured energy record "${input.id}" (v${nextRecordVersion})`;
      return finish(reader, working as Record<string, BimElement>, [recordId], [], () => [], {
        summary: [`${verb} (${seriesData.fuel}, ${seriesData.year}, ${readingsCount} readings, ${missingCount} missing)`],
      });
    });
  },
};
