// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, CanonicalJsonError, contentDigestOfSync, payloadDigest, utf8Bytes } from "@permitzip/bim-kernel";
import { validateEpJsonDocument } from "../epjson/schema-check";
import { nativeDesignDayReceipt, type NativeDesignDayReceipt } from "./native-design-day";

type Receipt = Extract<NativeDesignDayReceipt, { state: "read_back" }>;
type ReadyZone = Receipt["zones"][number];
type RecordOf = Readonly<Record<string, unknown>>;
type Origin = "retained_native_artifact" | "synthetic_fixture";
type DriftKey = "weather" | "envelope" | "loads" | "schedules" | "other";
const DRIFT_KEYS: readonly DriftKey[] = ["weather", "envelope", "loads", "schedules", "other"];
// Existing native receipt pins use the legacy payload format. New comparison
// evidence uses the archival content digest.
const receiptPin = (s: string) => payloadDigest(utf8Bytes(s));
const digest = (v: unknown) => contentDigestOfSync(canonicalBytes(v), "sha384");
const isRecord = (value: unknown): value is RecordOf => typeof value === "object" && value !== null && !Array.isArray(value);
const string = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const hash = (v: unknown): v is string => typeof v === "string" && /^sha256:[0-9a-f]{64}$/.test(v);
const isList = (value: unknown): boolean => Array.isArray(value);
const ordinal = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

// These are the exact rows covered by the version 1 receipt. An unknown
// field would also change the pinned row, so reject it before canonicalization.
const power = z.strictObject({ kind: z.literal("thermal_power"), value: z.number(), unit: z.literal("W") });
const flow = z.strictObject({ kind: z.literal("flow_air"), value: z.number(), unit: z.literal("m3/s") });
const sizingRow = z.strictObject({
  calculatedSensible: power, userSensible: power, calculatedAirflow: flow, userAirflow: flow,
  designDayName: z.string().nullable(),
});
const receiptZones: z.ZodType<Receipt["zones"]> = z.array(z.strictObject({
  spaceId: z.string(), zoneName: z.string(), heating: sizingRow, cooling: sizingRow,
}));

/** Source is caller-declared, never an identity or signature. */
export interface SavedNativeDesignDayRun {
  readonly declaredOrigin: Origin;
  readonly receipt: NativeDesignDayReceipt;
  readonly epJsonText: string;
  readonly nativeCsv: string;
  readonly nativeErr: string;
}

interface Verified {
  readonly declaredOrigin: Origin;
  readonly receipt: Receipt;
  readonly doc: RecordOf;
  readonly observedErrDigest: string;
}

type Checked = { readonly ok: true; readonly run: Verified } | { readonly ok: false; readonly reason: string };
const invalid = (reason: string): Checked => ({ ok: false, reason });
const oneObject = (value: unknown): RecordOf | null => {
  if (!isRecord(value)) return null;
  const entries = Object.values(value);
  return entries.length === 1 && isRecord(entries[0]) ? entries[0] : null;
};

function verify(saved: SavedNativeDesignDayRun): Checked {
  if (!saved || (saved.declaredOrigin !== "retained_native_artifact" && saved.declaredOrigin !== "synthetic_fixture"))
    return invalid("Declare whether these are retained native artifacts or synthetic fixtures.");
  if (!string(saved.epJsonText) || !string(saved.nativeCsv) || !string(saved.nativeErr))
    return invalid("Provide the original epJSON, sizing CSV and EnergyPlus log.");
  const r = saved.receipt;
  if (!isRecord(r) || r.schema !== "native-design-day-receipt/1" || r.state !== "read_back")
    return invalid("The saved native design-day receipt is absent, unresolved or not a readback.");
  if (r.engine !== "energyplus_native" || !string(r.engineBuild) || !hash(r.csvDigest) || !hash(r.normalizedDigest))
    return invalid("The saved native receipt is missing its engine, output pins or zone rows.");
  const rows = receiptZones.safeParse(r.zones);
  if (!rows.success) return invalid("The saved native receipt contains invalid zone rows. Check the quantities and their units.");
  const b = r.basis;
  if (!isRecord(b) || b.schema !== "thermal-design-day-basis/1" || b.method !== "energyplus_design_day_zone_sensible_sizing" ||
      !string(b.modelId) || !ordinal(b.modelRevision) || !string(b.epJsonVersion) || !hash(b.epJsonDigest) ||
      !Array.isArray(b.schemaErrors) || b.schemaErrors.length !== 0 ||
      !isList(b.expectedZones) || !b.expectedZones.length || b.expectedZones.some((zone) =>
        !isRecord(zone) || !string(zone.spaceId) || !string(zone.zoneName)) ||
      new Set(b.expectedZones.map((zone) => zone.spaceId)).size !== b.expectedZones.length)
    return invalid("The model, revision, valid epJSON and unique native space IDs must be recorded.");
  if (receiptPin(saved.epJsonText) !== b.epJsonDigest) return invalid("Saved epJSON bytes differ from the run's input pin.");
  if (receiptPin(saved.nativeCsv) !== r.csvDigest) return invalid("Saved sizing CSV bytes differ from the run's output pin.");
  let doc: unknown;
  try {
    doc = JSON.parse(saved.epJsonText, (_key, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw new RangeError("Nonfinite epJSON value");
      return value;
    });
  }
  catch { return invalid("The pinned epJSON text is not JSON."); }
  if (!isRecord(doc)) return invalid("The pinned epJSON is not an object.");
  if (validateEpJsonDocument(doc).errors.length !== 0)
    return invalid("The pinned epJSON failed the native schema check.");
  const control = oneObject(doc.SimulationControl);
  const version = oneObject(doc.Version);
  if (control?.run_simulation_for_sizing_periods !== "Yes" || control.run_simulation_for_weather_file_run_periods !== "No" || version?.version_identifier !== b.epJsonVersion)
    return invalid("The pinned epJSON does not describe the declared design-day-only EnergyPlus version and run mode.");
  // Exhaust-only rooms have a Zone but deliberately no Sizing:Zone or load row.
  const zones = doc.Zone;
  const sizing = doc["Sizing:Zone"];
  if (!isRecord(zones) || !isRecord(sizing)) return invalid("The pinned epJSON has no sizing zones.");
  const zoneNames: string[] = [];
  for (const row of Object.values(sizing)) {
    if (!isRecord(row) || !string(row.zone_or_zonelist_name) || !Object.hasOwn(zones, row.zone_or_zonelist_name))
      return invalid("A sizing row does not name a compiled room.");
    zoneNames.push(row.zone_or_zonelist_name);
  }
  zoneNames.sort();
  const declaredNames = b.expectedZones.map((zone) => zone.zoneName).sort();
  if (zoneNames.length !== declaredNames.length || zoneNames.some((zone, i) => zone !== declaredNames[i]))
    return invalid("The receipt's zone names differ from the exact epJSON sizing zones.");
  if (!isRecord(doc["SizingPeriod:DesignDay"]) || !Object.keys(doc["SizingPeriod:DesignDay"]).length)
    return invalid("The pinned epJSON has no design-day inputs.");
  let replay: ReturnType<typeof nativeDesignDayReceipt>;
  try {
    replay = nativeDesignDayReceipt(b, {
      inputDigest: b.epJsonDigest, runMode: "design_day", engineVersion: r.engineBuild.split("-")[0] ?? "",
      errText: saved.nativeErr, tabularCsv: saved.nativeCsv,
    });
  } catch (error) {
    // The saved basis also contains quantities outside the sizing rows.
    if (error instanceof CanonicalJsonError) return invalid("The saved run basis contains invalid data. Check its quantities and text.");
    throw error;
  }
  if (replay.state !== "read_back") return invalid(replay.problems.join(" "));
  if (replay.engineBuild !== r.engineBuild || replay.normalizedDigest !== r.normalizedDigest ||
      digest(replay.zones) !== digest(rows.data))
    return invalid("The printed native sizing tables and engine log do not reproduce the saved receipt.");
  return { ok: true, run: { declaredOrigin: saved.declaredOrigin, receipt: replay, doc, observedErrDigest: contentDigestOfSync(utf8Bytes(saved.nativeErr), "sha384") } };
}

function group(section: string): DriftKey {
  if (/^(?:Site:|SizingPeriod:|WeatherProperty:)/.test(section)) return "weather";
  if (/^(?:BuildingSurface:|FenestrationSurface:|Shading:|Material(?::|$)|WindowMaterial(?::|$)|Construction(?::|$)|GlobalGeometryRules$)/.test(section)) return "envelope";
  if (/^(?:People$|Lights$|ElectricEquipment$|GasEquipment$|OtherEquipment$|HotWaterEquipment$|SteamEquipment$|ZoneInfiltration:|DesignSpecification:OutdoorAir(?:$|:))/.test(section)) return "loads";
  if (/^(?:Schedule(?::|TypeLimits$)|ThermostatSetpoint:|ZoneControl:Thermostat$)/.test(section)) return "schedules";
  return "other";
}

function inputDrift(baseline: Verified, candidate: Verified) {
  const groups = DRIFT_KEYS.map((scope) => {
    const select = (doc: RecordOf) => Object.fromEntries(Object.entries(doc).filter(([key]) => group(key) === scope));
    const a = select(baseline.doc), b = select(candidate.doc);
    const changedSections = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
      .filter((key) => !(Object.hasOwn(a, key) && Object.hasOwn(b, key)) || digest(a[key]) !== digest(b[key]));
    return { scope, baselineDigest: digest(a), candidateDigest: digest(b), changedSections };
  });
  return {
    exactInputBytesChanged: baseline.receipt.basis.epJsonDigest !== candidate.receipt.basis.epJsonDigest,
    compilerVersionChanged: baseline.receipt.basis.epJsonVersion !== candidate.receipt.basis.epJsonVersion,
    engineBuildChanged: baseline.receipt.engineBuild !== candidate.receipt.engineBuild,
    groups,
  };
}

function side(checked: Checked) {
  if (!checked.ok) return { state: "unresolved" as const, reason: checked.reason };
  const { receipt: r, declaredOrigin, observedErrDigest } = checked.run;
  const { modelId, modelRevision, epJsonDigest } = r.basis;
  return { state: "artifact_readback" as const, modelId, modelRevision, epJsonDigest, engineBuild: r.engineBuild,
    csvDigest: r.csvDigest, receiptDigest: r.normalizedDigest, observedErrDigest, declaredOrigin };
}

const delta = <U extends "W" | "m3/s">(unit: U, baseline: number, candidate: number) => ({ unit, baseline, candidate, delta: candidate - baseline });
function measurements(a: ReadyZone["heating"], b: ReadyZone["heating"]) {
  return {
    calculatedSensible: delta("W", a.calculatedSensible.value, b.calculatedSensible.value),
    userSensible: delta("W", a.userSensible.value, b.userSensible.value),
    calculatedAirflow: delta("m3/s", a.calculatedAirflow.value, b.calculatedAirflow.value),
    userAirflow: delta("m3/s", a.userAirflow.value, b.userAirflow.value),
    baselineDesignDay: a.designDayName,
    candidateDesignDay: b.designDayName,
  };
}

/** Offline comparison of two saved artifacts. No fetch, run, recompile or model write. */
export function compareNativeDesignDayRuns(a: SavedNativeDesignDayRun, b: SavedNativeDesignDayRun) {
  const left = verify(a), right = verify(b);
  const baseline = side(left), candidate = side(right);
  const header = { schema: "native-design-day-comparison/1" as const, basis: "descriptive_design_day_sensible_only" as const, baseline, candidate };
  if (!left.ok || !right.ok) return { ...header, status: "blocked" as const, reasons: [left, right].flatMap((run) => run.ok ? [] : [run.reason]), drift: null, rooms: [] };
  const drift = inputDrift(left.run, right.run);
  const bySpace = (r: Verified) => new Map(r.receipt.zones.map((zone) => [zone.spaceId, zone]));
  const l = bySpace(left.run), r = bySpace(right.run);
  const addedSpaceIds = [...r.keys()].filter((id) => !l.has(id)).sort();
  const removedSpaceIds = [...l.keys()].filter((id) => !r.has(id)).sort();
  const reasons = [
    ...(a.declaredOrigin !== b.declaredOrigin ? ["Synthetic fixtures and retained native artifacts are not compared."] : []),
    ...(left.run.receipt.basis.modelId !== right.run.receipt.basis.modelId ? ["The runs are from different models."] : []),
    ...(left.run.receipt.basis.modelRevision === right.run.receipt.basis.modelRevision && drift.exactInputBytesChanged ? ["The runs claim one revision but different input bytes."] : []),
    ...(drift.engineBuildChanged || drift.compilerVersionChanged ? ["Engine build or epJSON version differs."] : []),
    ...(drift.groups.some((g) => g.scope === "weather" && g.changedSections.length > 0) ? ["Design-day weather or site inputs differ."] : []),
    ...(addedSpaceIds.length || removedSpaceIds.length ? ["Native space IDs differ."] : []),
    ...(drift.groups.some((g) => g.scope === "other" && g.changedSections.length > 0) ? ["Other compiled input sections changed and are outside the scoped comparison."] : []),
  ];
  const evidence = { ...header, drift: { ...drift, addedSpaceIds, removedSpaceIds } };
  if (reasons.length) return { ...evidence, status: "blocked" as const, reasons, rooms: [] };
  const rooms = [...l.values()].sort((a, b) => a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0).map((before) => {
    const id = before.spaceId;
    const after = r.get(id);
    if (!after) throw new Error("Missing verified room " + id);
    return { spaceId: id, baselineZoneName: before.zoneName, candidateZoneName: after.zoneName,
      heating: measurements(before.heating, after.heating), cooling: measurements(before.cooling, after.cooling) };
  });
  return { ...evidence, status: "compared" as const, reasons, rooms };
}
