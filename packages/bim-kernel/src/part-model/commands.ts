import { z } from "zod";
import { canonicalJson } from "../canonical";
import { unitSystemOf } from "../display-units";
import { finish, refuse, type ExecuteResult, type IntentPredicate } from "../command-core";
import { TrackedReader, requireKind } from "../model";
import { GLOBAL_PARTITION } from "../partition";
import { checkParamValue, partTypeDefinitionSchema, partTypeIssues, retiredInstanceParams, type PartTypeDefinition } from "../parts";
import { linkPortRules } from "../connections/model";
import { strandedPartRun } from "./reload-impact";
import { draftElements, elementsOfKind } from "../store";
import { asElementId, type ElementId, type ModelState, type PartTypeElement } from "../types";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";

/**
 * The project library: part types in the model. `save_part_types` writes one
 * or more types (usually every size of one part definition) in one change.
 * Placed parts follow their type at once. It refuses when a placed part has a
 * run connected to a connector the new definition would remove or move, so a
 * library edit never leaves a duct pointing at nothing.
 */

export const MAX_TYPES_PER_SAVE = 200;

export const partModelCommandSchemas = [
  z.object({
    type: z.literal("save_part_types"),
    /** What the save does, in words, for the approval card and history. */
    label: z.string().trim().min(1).max(160).optional(),
    /** Keep omitted instance parameters and carry shared values onto existing units when a parameter becomes per-unit. */
    preserveInstanceParams: z.boolean().optional(),
    /** Explicitly remove retired instance parameters and their stored values from placed parts in this undoable change. */
    allowDropInstanceParams: z.boolean().optional(),
    types: z
      .array(z.object({ typeId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH), definition: partTypeDefinitionSchema }))
      .min(1)
      .max(MAX_TYPES_PER_SAVE),
  }),
] as const;

export type PartModelCommand = z.infer<(typeof partModelCommandSchemas)[number]>;

export function isPartModelCommand(command: { readonly type: string }): command is PartModelCommand {
  return command.type === "save_part_types";
}

const NO_INTENTS = (): IntentPredicate[] => [];

function mergePreservedInstanceParams(
  existing: PartTypeDefinition,
  replacement: PartTypeDefinition,
): PartTypeDefinition {
  if (existing.instanceParams.length === 0) return replacement;
  const declared = new Set([
    ...replacement.typeParams.map((p) => p.name),
    ...replacement.instanceParams.map((p) => p.name),
  ]);
  const kept = existing.instanceParams.filter((p) => !declared.has(p.name));
  if (kept.length === 0) return replacement;
  return { ...replacement, instanceParams: [...replacement.instanceParams, ...kept] };
}

/** Carry stored type values only to existing placements, never to future
 * ones. Resolve each move once per type, alongside retired parameters. */
function instanceTransfers(before: PartTypeDefinition, after: PartTypeDefinition) {
  return after.instanceParams.flatMap((param) => {
    const value = before.typeValues[param.name];
    if (value === undefined || value === "") return [];
    const source = before.typeParams.find((p) => p.name === param.name);
    if (!source) return [];
    const problem = param.formula || source.kind !== param.kind || source.unit !== param.unit
      ? "the new parameter has a different kind, unit or formula"
      : checkParamValue(param, value);
    return [{ name: param.name, value, problem }];
  });
}

function savePartTypes(model: ModelState, command: PartModelCommand): ExecuteResult {
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const touched: ElementId[] = [];
  const seen = new Set<string>();
  const replaced = new Map<string, { before: PartTypeDefinition; after: PartTypeDefinition; retired: ReadonlySet<string>; transfers: ReturnType<typeof instanceTransfers> }>();
  let created = 0;
  for (const { typeId, definition: rawDefinition } of command.types) {
    const id = asElementId(typeId);
    if (seen.has(typeId)) refuse("invalid_value", `${typeId} is listed twice in this save`, [id]);
    seen.add(typeId);
    const existing = reader.find(id);
    const existingType = existing ? requireKind(existing, "part_type") : null;
    const definition =
      existingType && command.preserveInstanceParams === true
        ? mergePreservedInstanceParams(existingType.definition, rawDefinition)
        : rawDefinition;
    const first = partTypeIssues(definition, unitSystemOf(model))[0];
    if (first) refuse("invalid_value", `${definition.typeName}: ${first.message}`, [id]);
    if (existingType) {
      if (canonicalJson(existingType.definition) === canonicalJson(definition)) continue;
      const before = existingType.definition;
      replaced.set(typeId, {
        before, after: definition, retired: retiredInstanceParams(before, definition),
        transfers: command.preserveInstanceParams ? instanceTransfers(before, definition) : [],
      });
      working[id] = { ...existingType, definition };
    } else {
      const type: PartTypeElement = { id, kind: "part_type", version: 0, authoredRev: {}, partition: GLOBAL_PARTITION, definition };
      working[id] = type;
      created++;
    }
    touched.push(id);
  }
  if (touched.length === 0) refuse("invalid_value", "Nothing to change: the project library already has these types exactly");
  let affected = 0;
  let removedValues = 0;
  if (replaced.size > 0) {
    const linked = new Set<ElementId>();
    const droppedByType = new Map<string, { readonly names: Set<string>; readonly partIds: ElementId[] }>();
    for (const part of elementsOfKind(model.elements, "part")) {
      const change = replaced.get(part.typeId);
      if (!change) continue;
      reader.get(part.id);
      affected++;
      const why = strandedPartRun(part, change.before, change.after);
      if (why) refuse("has_dependents", `Nothing saved: ${why.reason}. Disconnect the run or keep that connector where it is.`, [part.id, asElementId(part.typeId)]);
      for (const id of part.feeds ?? []) linked.add(id);
      for (const id of Object.values(part.served ?? {})) linked.add(id);
      if (!change.retired.size && !change.transfers.length) continue;
      const dropped = change.retired.size ? Object.keys(part.values).filter((name) => change.retired.has(name)) : [];
      const transfers = change.transfers.filter(({ name }) => !Object.hasOwn(part.values, name));
      if (!dropped.length && !transfers.length) continue;
      if (!dropped.length || command.allowDropInstanceParams) {
        // Write only the affected placements so validation, locks, replicas
        // and undo see the same atomic edit as the library definition.
        const values = { ...part.values };
        for (const name of dropped) delete values[name];
        for (const { name, value, problem } of transfers) {
          if (problem) refuse("invalid_value", `Nothing saved: cannot keep ${name} on ${part.id} because ${problem}. Keep the type parameter or use a compatible instance parameter.`, [part.id, asElementId(part.typeId)]);
          values[name] = value;
        }
        working[part.id] = { ...part, values };
        touched.push(part.id);
        removedValues += dropped.length;
        continue;
      }
      let entry = droppedByType.get(part.typeId);
      if (!entry) {
        entry = { names: new Set<string>(), partIds: [] };
        droppedByType.set(part.typeId, entry);
      }
      for (const name of dropped) entry.names.add(name);
      entry.partIds.push(part.id);
    }
    // Check each affected logical link once, after staging all definitions and instance values.
    // A planned part can have a served connector or feed without any physical run.
    for (const id of linked) {
      const link = reader.find(id);
      if (link?.kind !== "service_link") continue;
      const source = reader.find(link.source.elementId);
      if (source?.kind !== "part") continue;
      reader.find(source.typeId);
      const prior = linkPortRules(model.elements, link);
      const next = linkPortRules(working, link);
      if (prior && next?.service !== prior.service) {
        refuse("has_dependents", `Nothing saved: ${source.mark || source.id} cannot supply ${prior.service} at ${link.source.port}. Disconnect it first.`, [source.id, link.id]);
      }
      if (!next) continue;
      if (next.refusal) refuse("has_dependents", next.refusal, [source.id, link.id]);
      for (const { elementId, connector } of link.members) {
        const member = working[elementId];
        if (member?.kind !== "part" || (!replaced.has(source.typeId) && !replaced.has(member.typeId))) continue;
        reader.get(elementId);
        reader.find(member.typeId);
        if (!next.connectors(member).includes(connector)) {
          refuse("has_dependents", `Nothing saved: ${member.mark || member.id} cannot receive ${next.service} at ${connector}. Disconnect it first.`, [member.id, link.id]);
        }
      }
    }
    for (const [typeId, { names, partIds }] of droppedByType) {
      const sorted = [...names].sort();
      const n = partIds.length;
      refuse(
        "has_dependents",
        `Nothing saved: updating ${typeId} drops instance parameter${sorted.length === 1 ? "" : "s"} ${sorted.join(", ")} stored on ${n} placed part${n === 1 ? "" : "s"}. Pass preserveInstanceParams: true to keep them, copy them onto the builder, or pass allowDropInstanceParams: true to drop them.`,
        [asElementId(typeId), ...partIds],
      );
    }
  }
  const summary = [
    created > 0 ? `Added ${created} type${created === 1 ? "" : "s"} to the project library` : "",
    replaced.size > 0 ? `Updated ${replaced.size} type${replaced.size === 1 ? "" : "s"}${affected > 0 ? `; ${affected} placed part${affected === 1 ? "" : "s"} redraw` : ""}` : "",
    removedValues > 0 ? `Removed ${removedValues} retired instance value${removedValues === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return finish(reader, working, touched, [], NO_INTENTS, { summary });
}

export function executePartModelCommand(model: ModelState, command: PartModelCommand): ExecuteResult {
  return savePartTypes(model, command);
}
