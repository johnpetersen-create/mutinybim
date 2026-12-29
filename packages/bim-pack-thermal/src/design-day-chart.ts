// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  ELEMENT_ID_MAX_LENGTH, TABLE_CHART_SOURCE, analysisInputDigest, analysisResultId, analysisResultOf,
  analysisResultStatus, canonicalJson, defineChartSource, isLiveElement, payloadDigest, utf8Bytes,
  type Command, type ModelState,
} from "@permitzip/bim-kernel";

const SOURCE = "thermal.design_day";
const id = z.string().trim().min(1).max(ELEMENT_ID_MAX_LENGTH);
const word = z.string().trim().min(1).max(80).regex(/^[^\r\n]+$/);
const params = z.strictObject({ equipmentId: id, controllerId: id, sequenceId: id, seriesId: word });
const request = params.extend({
  controllerId: id.optional(), runId: word, engineVersion: word, ranAt: z.iso.datetime(), csv: z.string().max(32768),
});
/** Option names for readers that check input before accessing model data. */
export const designDayImportKeys = Object.freeze(Object.keys(request.shape));
export type DesignDayImport = z.input<typeof request>;
type Binding = z.infer<typeof params>;
const analysis = (b: Binding) => SOURCE + "." + payloadDigest(utf8Bytes(canonicalJson(b))).split(":").pop();
const units = new Map([["W", "W"], ["C", "degC"], ["m3/s", "m3/s"], ["%", "%"], ["", "1"]]);
const count = 96;

/** One unquoted Date/Time + variable projection of eplusout.csv. Never interpolate, sort or fill gaps. */
function parseDay(csv: string) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const match = /^Date\/Time\s*,\s*([^,"]{1,200}):([^,"]{1,120})\s+\[([^\]]*)\]\(TimeStep\)$/i.exec(header?.trim() ?? "");
  const objectName = match?.[1]?.trim(), objectType = match?.[2]?.trim(), unit = units.get(match?.[3] ?? "?");
  if (!objectName || !objectType || !unit) throw Error("Keep Date/Time and one KEY:Variable [W, C, m3/s, % or empty](TimeStep) column from eplusout.csv.");
  if (lines.length !== count) throw Error("Give exactly 96 quarter hours from one design day.");
  let date = "";
  const values = lines.map((line, i) => {
    const row = /^(\d\d\/\d\d)\s+(\d\d):(\d\d):00\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?)$/.exec(line.trim());
    const value = Number(row?.[4]), minute = (i + 1) * 15;
    if (!row?.[1] || !Number.isFinite(value) || Number(row[2]) !== Math.floor(minute / 60) || Number(row[3]) !== minute % 60 ||
        (i ? date !== row[1] : !z.iso.date().safeParse("2000-" + row[1].replace("/", "-")).success)) {
      throw Error(`Check row ${i + 2}: expected the same MM/DD, quarter hours ending at 00:15 through 24:00 and one finite number.`);
    }
    date = row[1];
    return { key: String(minute), mode: "design_day", quantity: "value", value, unit };
  });
  return { date, values, part: { sectionId: null, objectType, objectName } };
}

/** The caller resolves the sequence owner and its named references through the mechanical pack. */
export function designDayImport(model: ModelState, input: DesignDayImport, refs: readonly string[]) {
  const { equipmentId, controllerId = equipmentId, sequenceId, seriesId, engineVersion, ranAt, runId, csv } = request.parse(input);
  const binding = { equipmentId, controllerId, sequenceId, seriesId };
  const tag = analysis(binding);
  const { date, values, part } = parseDay(csv);
  const prior = analysisResultOf(model.elements, equipmentId, tag);
  if (prior && (prior.parts[0]?.objectName !== part.objectName || prior.parts[0]?.objectType !== part.objectType || prior.values[0]?.unit !== values[0]?.unit)) {
    throw Error("This series already reads a different object, variable or unit. Use another seriesId.");
  }
  if (prior && Date.parse(ranAt) < Date.parse(prior.ranAt)) {
    throw Error("A newer run is already on the sheet. Use another seriesId for an older comparison.");
  }
  const watchedIds = [sequenceId, ...refs];
  for (const key of new Set([equipmentId, controllerId])) {
    const el = model.elements[key];
    if (el?.kind !== "part" || !isLiveElement(el) || el.planned) throw Error(`Place the equipment or controller ${key} before importing results.`);
    watchedIds.push(key, el.typeId);
  }
  const command: Command = {
    type: "save_analysis_result", subjectId: equipmentId, analysis: tag, source: "simulation",
    engine: "External EnergyPlus", engineVersion, ranAt, watchedIds, ranOnInputs: analysisInputDigest(model, { watchedIds }),
    values, parts: [part], notes: [
      `${seriesId} · ${date} · run ${runId}`, `Extraction ${payloadDigest(utf8Bytes(csv))}`,
      `Sequence ${sequenceId} on ${controllerId}. Linked inputs checked since import only.`,
    ],
  };
  return { command, data: { source: SOURCE, params: binding } };
}

export const DESIGN_DAY_SOURCE = defineChartSource({
  id: SOURCE, label: "EnergyPlus design day (imported)", params,
  read(model, b) {
    const tag = analysis(b);
    const record = analysisResultOf(model.elements, b.equipmentId, tag);
    const reads = { ids: [analysisResultId(b.equipmentId, tag), ...(record?.watchedIds ?? [])] };
    const unit = record?.values[0]?.unit, part = record?.parts[0];
    if (!record || !unit || !part || record.subjectId !== b.equipmentId || record.analysis !== tag ||
        record.source !== "simulation" || record.engine !== "External EnergyPlus" || record.values.length !== count ||
        ![b.equipmentId, b.controllerId, b.sequenceId].every(k => record.watchedIds.some(id => id === k)) ||
        ![...units.values()].includes(unit) || record.values.some(v => v.unit !== unit || v.mode !== "design_day" || v.quantity !== "value")) {
      return { refused: "Import a complete EnergyPlus design day for this equipment and sequence.", reads };
    }
    const byMinute = new Map(record.values.map(v => [v.key, v.value]));
    const rows = Array.from({ length: count }, (_, i) => [(i + 1) / 4, byMinute.get(String((i + 1) * 15))]);
    if (rows.some(row => row[1] == null)) return { refused: "Reimport the missing design-day quarter hours.", reads };
    const table = TABLE_CHART_SOURCE.read(model, {
      columns: [{ id: "hour", label: "Hour ending", unit: "h" }, { id: "value", label: part.objectType, unit }], rows,
    });
    if ("refused" in table) return { ...table, reads };
    return {
      ...table, reads, elementIds: rows.map(() => b.equipmentId),
      status: { kind: analysisResultStatus(model, record) === "current" ? "saved" : "out_of_date", from: record.engine },
      // Keep the full digest and element ids in the saved result instead of printing them on every sheet.
      notes: [`${record.engineVersion}, ${record.ranAt} · ${part.objectName}`, record.notes[0] ?? b.seriesId,
        "Linked inputs checked since import only."],
    };
  },
});
