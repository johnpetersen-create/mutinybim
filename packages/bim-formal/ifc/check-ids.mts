import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { isIfcGuid, readStep, type ReadEntity, type StepToken } from "@permitzip/bim-ifc";

const INPUT_LIMIT = 32 * 1024 * 1024;
const requestSchema = z.strictObject({
  idsSha256: z.string().regex(/^[0-9a-f]{64}$/),
  rules: z.array(z.strictObject({ id: z.string().min(1), entity: z.enum(["IFCWALL", "IFCDOOR", "IFCWINDOW", "IFCSLAB"]),
    pset: z.string().min(1), property: z.string().min(1) })).min(1),
});
type Request = z.infer<typeof requestSchema>;

function ref(token: StepToken | undefined): number {
  if (token?.kind !== "ref") throw new Error("Expected an IFC reference");
  return token.id;
}

function refs(token: StepToken | undefined): number[] {
  if (token?.kind !== "list") throw new Error("Expected an IFC reference list");
  return token.items.map(ref);
}

function text(token: StepToken | undefined): string | undefined {
  return token?.kind === "string" ? token.value : undefined;
}

function propertySetIds(token: StepToken | undefined): number[] {
  return token?.kind === "typed" && token.type === "IFCPROPERTYSETDEFINITIONSET" ? refs(token.value) : [ref(token)];
}

export function checkIds(bytes: Buffer, request: Request) {
  const file = readStep(bytes.toString("utf8"));
  if (file.schemas.length !== 1 || file.schemas[0] !== "IFC4X3_ADD2") throw new Error("Only IFC4X3_ADD2 is supported");
  const targets = new Set(request.rules.map((rule) => rule.entity));
  const occurrences = [...file.entities.values()].filter((ent) => targets.has(ent.type as Request["rules"][number]["entity"]));
  const targetIds = new Set(occurrences.map((ent) => ent.id));
  const guids = new Set<string>();
  for (const entity of occurrences) {
    const guid = text(entity.args[0]);
    if (!guid || !isIfcGuid(guid) || guids.has(guid)) throw new Error(`Missing, invalid or duplicate GlobalId on applicable occurrence #${entity.id}`);
    guids.add(guid);
  }
  const ownSets = new Map<number, number[]>();
  const types = new Map<number, number>();
  for (const entity of file.entities.values()) {
    if (entity.type !== "IFCRELDEFINESBYPROPERTIES" && entity.type !== "IFCRELDEFINESBYTYPE") continue;
    const related = refs(entity.args[4]).filter((id) => targetIds.has(id));
    if (!related.length) continue;
    if (entity.type === "IFCRELDEFINESBYPROPERTIES") {
      const sets = propertySetIds(entity.args[5]);
      for (const id of related) ownSets.set(id, [...(ownSets.get(id) ?? []), ...sets]);
    } else {
      const type = ref(entity.args[5]);
      for (const id of related) {
        if (types.has(id)) throw new Error(`More than one type relation for applicable occurrence #${id}`);
        types.set(id, type);
      }
    }
  }

  function lookup(sets: readonly number[], pset: string, property: string): ReadEntity | undefined {
    let candidate: ReadEntity | undefined;
    const seen = new Set(sets);
    for (const id of seen) {
      const set = file.entities.get(id);
      if (!set) throw new Error(`Dangling property set reference #${id}`);
      if (text(set.args[2]) !== pset) continue;
      if (set.type !== "IFCPROPERTYSET") throw new Error(`Unsupported property definition ${set.type} for ${pset}`);
      for (const propertyId of refs(set.args[4])) {
        const prop = file.entities.get(propertyId);
        if (!prop) throw new Error(`Dangling property reference #${propertyId}`);
        if (text(prop.args[0]) !== property) continue;
        if (candidate) throw new Error(`Ambiguous matches for ${pset}.${property}`);
        if (prop.type !== "IFCPROPERTYSINGLEVALUE") throw new Error(`Unsupported ${prop.type} for ${pset}.${property}`);
        candidate = prop;
      }
    }
    return candidate;
  }

  function valueOf(element: ReadEntity, pset: string, property: string) {
    const own = lookup(ownSets.get(element.id) ?? [], pset, property);
    if (own) return { token: own.args[2], from: "occurrence" };
    const typeId = types.get(element.id);
    if (typeId === undefined) return { token: undefined, from: null };
    const elementType = file.entities.get(typeId);
    if (elementType?.type !== element.type + "TYPE") throw new Error(`Unsupported type on applicable occurrence #${element.id}`);
    const typeSets = elementType.args[5];
    const prop = lookup(typeSets?.kind === "null" ? [] : refs(typeSets), pset, property);
    return { token: prop?.args[2], from: prop ? "type" : null };
  }

  const checks = request.rules.map((rule) => {
    const targetsForRule = occurrences.filter((ent) => ent.type === rule.entity);
    const results = targetsForRule.map((ent) => {
      const { token, from } = valueOf(ent, rule.pset, rule.property);
      const value = token?.kind === "typed" && token.type === "IFCBOOLEAN" && token.value.kind === "enum"
        ? (token.value.value === "T" ? true : token.value.value === "F" ? false : null)
        : null;
      const outcome = value !== null ? "pass" : !token || token.kind === "null" ? "missing" : "not-boolean";
      return { globalId: text(ent.args[0])!, outcome, value, from };
    });
    const pass = results.length > 0 && results.every((result) => result.outcome === "pass");
    return { ...rule, applicable: results.length, pass, results };
  });
  return {
    format: "mutiny-formal-ids/1", scope: "exact IFC4X3_ADD2 occurrence class, required single Boolean property",
    node: process.version, ifcSha256: createHash("sha256").update(bytes).digest("hex"),
    idsSha256: request.idsSha256, pass: checks.every((check) => check.pass), checks,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = process.argv[2];
    if (process.argv.length !== 3 || !input || statSync(input).size > INPUT_LIMIT) {
      throw new Error("Expected one IFC file of at most 32 MiB");
    }
    const result = checkIds(readFileSync(input), requestSchema.parse(JSON.parse(readFileSync(0, "utf8"))));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.pass ? 0 : 1;
  } catch (error) {
    console.error(`IDS check could not run: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
