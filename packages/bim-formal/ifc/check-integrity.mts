import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { danglingReferences, isIfcGuid, readStep } from "@permitzip/bim-ifc";
import { IFC4X3, IfcLineObject } from "web-ifc";

const SCHEMA = "IFC4X3_ADD2";
const INPUT_LIMIT = 32 * 1024 * 1024;
const MAX_NESTING = 128;

// This is the generated metadata already present in npm's locked web-ifc.
// It does not initialize its WASM reader. A resource's first string can
// happen to look like a GUID, but only an IfcRoot subtype owns a GlobalId.
const entityKinds = new Map<string, boolean>();
for (const [name, definition] of Object.entries(IFC4X3)) {
  if (typeof definition === "function" && definition.prototype instanceof IfcLineObject) {
    entityKinds.set(name.toUpperCase(), definition === IFC4X3.IfcRoot || definition.prototype instanceof IFC4X3.IfcRoot);
  }
}

/** Check the scoped Part 21 envelope that readStep intentionally reads permissively. */
function preflight(text: string): number {
  const tokens = /\s+|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|#[0-9]+|[+-]?[0-9]+\.?[0-9]*(?:E[+-]?[0-9]+)?|\.[A-Z][A-Z0-9_]*\.|[A-Z][A-Z0-9_-]*|[=(),;*$]/iy;
  let next = "";
  let offset = 0;
  let tokenOffset = 0;

  function invalid(reason: string): never {
    throw new Error("Unsupported or malformed STEP at offset " + tokenOffset + ": " + reason);
  }

  function advance() {
    while (offset < text.length) {
      tokens.lastIndex = tokenOffset = offset;
      const match = tokens.exec(text);
      if (!match) invalid("unrecognized token");
      next = match[0];
      offset = tokens.lastIndex;
      if (!/^\s/.test(next) && !next.startsWith("/*")) return;
    }
    tokenOffset = offset;
    next = "";
  }
  function take(want: string) {
    if (next !== want) invalid("expected " + want);
    advance();
  }
  function handle(): number {
    if (!next.startsWith("#")) invalid("expected a local entity number");
    const id = Number(next.slice(1));
    if (!Number.isSafeInteger(id) || id < 1) invalid("invalid local entity number");
    advance();
    return id;
  }
  function list(depth: number) {
    take("(");
    if (next !== ")") {
      value(depth + 1);
      while (next === ",") {
        advance();
        value(depth + 1);
      }
    }
    take(")");
  }
  function value(depth: number) {
    if (depth > MAX_NESTING) invalid("argument nesting exceeds the supported limit");
    if (next === "(") list(depth);
    else if (next.startsWith("#")) handle();
    else if (/^[A-Z]/i.test(next)) {
      if (!/^IFC[A-Z0-9_]+$/i.test(next)) invalid("expected an IFC typed value");
      advance();
      take("(");
      value(depth + 1);
      take(")");
    } else if (next.startsWith("'") || next.startsWith(".") || next === "$" || next === "*") advance();
    else if (/^[+-]?\d/.test(next) && Number.isFinite(Number(next))) advance();
    else invalid("expected an argument");
  }

  advance();
  take("ISO-10303-21");
  take(";");
  take("HEADER");
  take(";");
  for (const header of ["FILE_DESCRIPTION", "FILE_NAME"]) {
    take(header);
    list(0);
    take(";");
  }
  take("FILE_SCHEMA");
  take("(");
  take("(");
  take("'" + SCHEMA + "'");
  take(")");
  take(")");
  take(";");
  take("ENDSEC");
  take(";");
  take("DATA");
  take(";");
  const handles = new Set<number>();
  while (next.startsWith("#")) {
    const id = handle();
    if (handles.has(id)) invalid("duplicate STEP instance #" + id);
    handles.add(id);
    take("=");
    if (!entityKinds.has(next.toUpperCase())) invalid("unknown IFC4X3 entity " + next);
    advance();
    list(0);
    take(";");
  }
  take("ENDSEC");
  take(";");
  take("END-ISO-10303-21");
  take(";");
  if (next) invalid("unexpected content after the file terminator");
  return handles.size;
}

interface Occurrence {
  readonly stepId: number;
  readonly type: string;
}

export function checkIfcIntegrity(bytes: Uint8Array) {
  if (bytes.byteLength > INPUT_LIMIT) throw new Error("IFC file exceeds 32 MiB");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const records = preflight(source);
  const file = readStep(source);
  if (file.schemas.length !== 1 || file.schemas[0] !== SCHEMA || file.entities.size !== records) {
    throw new Error("STEP parser did not read the intended schema and all instance records");
  }

  const byGuid = new Map<string, Occurrence[]>();
  const invalidGlobalIds: Occurrence[] = [];
  let roots = 0;
  for (const entity of file.entities.values()) {
    if (!entityKinds.get(entity.type)) continue;
    roots++;
    const occurrence = { stepId: entity.id, type: entity.type };
    const guid = entity.args[0];
    if (guid?.kind !== "string" || !isIfcGuid(guid.value)) {
      invalidGlobalIds.push(occurrence);
      continue;
    }
    const group = byGuid.get(guid.value);
    if (group) group.push(occurrence);
    else byGuid.set(guid.value, [occurrence]);
  }
  if (!roots) throw new Error("No IfcRoot occurrences were available for the integrity check");

  invalidGlobalIds.sort((a, b) => a.stepId - b.stepId);
  const duplicateGlobalIds = [...byGuid]
    .filter(([, occurrences]) => occurrences.length > 1)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([globalId, occurrences]) => ({ globalId, occurrences: occurrences.sort((a, b) => a.stepId - b.stepId) }));
  const missingStepTargets = danglingReferences(file);
  return {
    format: "mutiny-formal-ifc-integrity/1",
    schema: SCHEMA,
    ifcSha256: createHash("sha256").update(bytes).digest("hex"),
    entities: records,
    rootedEntities: roots,
    invalidGlobalIds,
    duplicateGlobalIds,
    missingStepTargets,
    pass: !invalidGlobalIds.length && !duplicateGlobalIds.length && !missingStepTargets.length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = process.argv[2];
    if (process.argv.length !== 3 || !input || statSync(input).size > INPUT_LIMIT) {
      throw new Error("Expected one IFC file of at most 32 MiB");
    }
    const result = checkIfcIntegrity(readFileSync(input));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.pass ? 0 : 1;
  } catch (error) {
    console.error("IFC integrity check could not run: " + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 2;
  }
}
