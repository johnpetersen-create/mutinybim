import {
  asElementId, draftElements, finish, guard, packElementRecord, refuse, TrackedReader,
  type ExecuteResult, type ModelState, type PackCommand,
} from "@permitzip/bim-kernel";
import type { PackCommandDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { boringRecords, decodeBoring, GEOTECH_ELEMENT_KINDS, type BoringRecord } from "./elements";
import { GEOTECH_CLASS, GEOTECH_COMMAND, GEOTECH_KIND } from "./ids";
import { boringLogProblems, nameKey, type BoringLog } from "./log";
import { boringLogSchema } from "./schema";

const id = z.string().trim().min(1).max(120);

const placeSchema = z.strictObject({
  type: z.literal(GEOTECH_COMMAND.placeBoring),
  id,
  levelId: id,
  /** The collar in plan, model mm. */
  position: z.strictObject({ x: z.number().finite(), y: z.number().finite() }),
  log: boringLogSchema,
});
const reviseSchema = z.strictObject({ type: z.literal(GEOTECH_COMMAND.reviseBoring), id, log: boringLogSchema });

const wrong = (type: string, error: z.ZodError): never =>
  refuse("invalid_value", `${type}: ${error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")}.`);

/** The log checked, with no other boring of its name in the model. */
function checkLog(model: ModelState, log: BoringLog, own: string): void {
  const problems = boringLogProblems(log);
  if (problems.length > 0) refuse("invalid_value", problems.join(" "), [asElementId(own)]);
  const same = nameKey(log.name);
  for (const el of boringRecords(model.elements)) {
    const read = el.id === own ? null : decodeBoring(el);
    if (read?.ok && nameKey(read.boring.boring.name) === same) refuse("already_exists", `A boring named ${log.name} is already in the model (${el.id}). Give this one its own name, or revise that one.`, [el.id]);
  }
}

function executePlace(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeSchema.safeParse(command);
  if (!parsed.success) return wrong(GEOTECH_COMMAND.placeBoring, parsed.error);
  const { levelId, position, log } = parsed.data;
  const own = asElementId(parsed.data.id);
  const reader = new TrackedReader(model);
  if (reader.find(own)) refuse("already_exists", `The id ${own} is already in use.`, [own]);
  if (reader.find(asElementId(levelId))?.kind !== "level") refuse("element_not_found", `Level ${levelId} does not exist.`, [asElementId(levelId)]);
  checkLog(model, log, own);
  const record: BoringRecord = { id: own, kind: GEOTECH_KIND.boring, version: 1, authoredRev: {}, levelId, classId: GEOTECH_CLASS.boring, position, boring: log };
  const working = draftElements(model.elements);
  working[own] = packElementRecord(GEOTECH_ELEMENT_KINDS, record);
  return finish(reader, working, [own], [], () => [], { summary: [`Placed boring ${log.name}, ${log.totalDepth} ${log.depthUnit} deep, with ${log.layers.length} logged layers.`] });
}

function executeRevise(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = reviseSchema.safeParse(command);
  if (!parsed.success) return wrong(GEOTECH_COMMAND.reviseBoring, parsed.error);
  const { log } = parsed.data;
  const own = asElementId(parsed.data.id);
  const reader = new TrackedReader(model);
  const saved = decodeBoring(reader.find(own) ?? undefined);
  if (!saved.ok) refuse("element_not_found", `${own} isn't a boring that can be revised. ${saved.reason}`, [own]);
  // The new log takes the old one's place, so anything only a newer version understands would be gone.
  const known = boringLogSchema.safeParse(saved.boring.boring);
  if (!known.success) {
    const what = known.error.issues.map((i) => (i.code === "unrecognized_keys" ? [...i.path, i.keys.join(", ")] : i.path).join(".")).join("; ");
    refuse("invalid_value", `The log of boring ${saved.boring.boring.name} was saved by a newer version of the geotechnical add-on, and revising it here would lose ${what}. Update the add-on, then revise it.`, [own]);
  }
  checkLog(model, log, own);
  const working = draftElements(model.elements);
  working[own] = packElementRecord(GEOTECH_ELEMENT_KINDS, { ...saved.boring, version: saved.boring.version + 1, boring: log });
  return finish(reader, working, [own], [{ elementId: own, field: "boring", value: JSON.stringify(log) }], () => [], { summary: [`Revised the log of boring ${log.name}.`] });
}

export const GEOTECH_COMMANDS: readonly PackCommandDef[] = [
  { type: GEOTECH_COMMAND.placeBoring, schema: placeSchema, execute: (m, c) => guard(() => executePlace(m, c)) },
  { type: GEOTECH_COMMAND.reviseBoring, schema: reviseSchema, execute: (m, c) => guard(() => executeRevise(m, c)) },
];
