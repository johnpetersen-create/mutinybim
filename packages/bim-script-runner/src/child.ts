/**
 * One script run, in its own process (bundled with the kit into
 * `script-child.cjs.bundle`). Started by the supervisor with `childNodeArgs`: the
 * permission model lets it read only the loader, bundle and code cache, so the kit and the script
 * live in this bundle and the request arrives on stdin.
 *
 * The script's source is evaluated in a fresh `vm` context that holds only the
 * kit's exports: no `require`, `process`, `fetch` or dynamic `import`. That is
 * a convenience layer, not the boundary; the boundary is this process's
 * permissions and caps and the sandbox's deny-all network.
 */
import { scriptDefaultExport } from "@permitzip/bim-library";
import * as kit from "@permitzip/bim-script";
// The IFC and CAD writers register on the kernel's export point as they load, so `ifc.exportReport` and
// `documents.exportReport` in a script read the same writers a host's export runs. They load with the kit (before any request), not per run.
import "@permitzip/bim-ifc";
import "@permitzip/bim-cad/export";
import { addImportedBodyFallback, isStoredFile, meshFileBodies, meshFileDigestsOf, readSkinFile, shapeFileDigestsIn, type SkinFile } from "@permitzip/bim-kernel";
import { z } from "zod";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { answerOnce, scriptErrorWords, scriptLineOf } from "./answer-once";
import { OPT_IN_ADDONS } from "./opt-in-packs";
import { CATALOG_LINE, CTX_ENTRIES_LINE, type ChildLine } from "./protocol";

const KIT_MODULE = "@permitzip/bim-script";

/** A script module as a plain script: the kit import bound to the kit, `export default` to a slot. */
export function scriptAsPlainCode(source: string): string {
  const stripped = stripTypeScriptTypes(source, { mode: "strip" });
  const importRe = new RegExp(String.raw`^[ \t]*import\s+([^;]*?)\s+from\s+["']${KIT_MODULE.replace("/", "\\/")}["'];?`, "gm");
  const bound = stripped.replace(importRe, (all: string, clause: string) => `${bindKit(clause)}${"\n".repeat(all.split("\n").length - 1)}`);
  const binding = scriptDefaultExport(bound);
  const script = binding
    ? bound.slice(0, binding.exportAt) + "__exports.default" + bound.slice(binding.exportAt + "export".length, binding.defaultAt) + "=" + bound.slice(binding.defaultAt + "default".length)
    : bound;
  return script.replace(/^([ \t]*)export\s+(?=(?:const|let|var|function|class|async)\b)/gm, "$1");
}

/** One kit import as a binding to the kit (kept on one line, so the script's lines don't move). */
function bindKit(clause: string): string {
  const c = clause.trim();
  const star = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(c);
  if (star) return `const ${star[1]} = __kit;`;
  const named = /^\{([^}]*)\}$/.exec(c);
  if (!named) throw new Error(`The script imports ${KIT_MODULE} as "${c}"; import its names in braces (import { defineScript } from "@permitzip/bim-script").`);
  const names = (named[1] ?? "")
    .split(",")
    .map((n) => n.trim())
    .filter((n) => n.length > 0)
    .map((n) => n.replace(/\s+as\s+/, ": "));
  return `const { ${names.join(", ")} } = __kit;`;
}

function isDefinition(value: unknown): value is kit.ScriptDefinition {
  return typeof value === "object" && value !== null && "manifest" in value && "runWith" in value && typeof (value as { runWith: unknown }).runWith === "function";
}

async function runOnce(raw: string): Promise<ChildLine> {
  const request: unknown = JSON.parse(raw);
  if (typeof request !== "object" || request === null) throw new Error("The run request isn't an object.");
  const { source, scriptHash, values, slice } = request as { source?: unknown; scriptHash?: unknown; values?: unknown; slice?: unknown };
  if (typeof source !== "string" || typeof scriptHash !== "string") throw new Error("The run request needs source and scriptHash.");
  const parsedSlice = kit.modelSliceSchema.safeParse(slice);
  if (!parsedSlice.success) throw new Error(`The run request's slice isn't a model slice: ${parsedSlice.error.issues.map((i) => `${i.path.join(".") || "(top)"} ${i.message}`).join("; ")}.`);
  const surfaces = new Map<string, SkinFile>();
  if ("modelMeshes" in request || "modelSurfaces" in request) {
    const model = parsedSlice.data as kit.ModelSlice;
    if (!model.complete || model.areaOnly) throw new Error("Mesh files require the complete model.");
    const names = new Set(meshFileDigestsOf(model.elements));
    const files = z.array(z.tuple([z.string(), z.string()])).parse("modelMeshes" in request ? request.modelMeshes : []);
    for (const [digest, bytes] of files) {
      if (!names.delete(digest)) throw new Error("Unexpected or duplicate mesh file.");
      const problem = meshFileBodies.add(model.modelId, digest, Buffer.from(bytes, "base64"));
      if (problem || !meshFileBodies.exactMesh(model.modelId, digest)) throw new Error("Invalid model mesh file.");
    }
    if ("modelSurfaces" in request) {
      const used = new Set(Object.values(model.elements).flatMap((el) => el.kind === "part_type" ? shapeFileDigestsIn(el.definition) : []));
      for (const [original, digest, encoded] of z.array(z.tuple([z.string(), z.string(), z.string()])).parse(request.modelSurfaces)) {
        if (!names.delete(original) || !used.has(original)) throw new Error("Unexpected or duplicate model surface.");
        const bytes = Buffer.from(encoded, "base64");
        if (!await isStoredFile(digest, bytes)) throw new Error("Invalid surface digest.");
        const file = readSkinFile(digest, bytes);
        if (typeof file === "string" || file.pictures.length) throw new Error("Invalid surface geometry.");
        surfaces.set(original, file);
      }
    }
  }
  const addOns = parsedSlice.data.addOns;
  // The add-ons load only for a run whose slice names them: a run with none starts without their code in the heap the cap limits, and an opt-in add-on loads only when the slice pins it.
  const packs = addOns ? await (await import("./addons")).installRunAddOns(addOns) : undefined;
  // Before any script text runs: the checks in a script then read modeled parts as the host's checks do.
  await (await import("./part-geometry")).loadPartGeometry();
  const exportsSlot: { default?: unknown } = {};
  runInNewContext(scriptAsPlainCode(source), { __kit: kit, __exports: exportsSlot }, { filename: "script.ts" });
  const definition = exportsSlot.default;
  if (!isDefinition(definition)) throw new Error("The script's default export isn't defineScript(...).");
  // A part script makes no edits, so no add-on decides it; every other kind's edits are decided under the model's add-ons.
  if (!addOns && definition.manifest.kind !== "part") throw new Error("The run request doesn't say which add-ons the model uses, so the script's edits can't be decided as the model server would. The host sending it needs the current MutinyBIM version.");
  const given = typeof values === "object" && values !== null ? (values as Record<string, string | number | boolean>) : {};
  let resolved;
  try {
    resolved = kit.resolveValues(definition.manifest, given);
  } catch (err) {
    // A form needs the declared input fields even when a required value is missing.
    if (definition.manifest.kind !== "part") throw err;
    return { ok: false, message: scriptErrorWords(err), manifest: definition.manifest };
  }
  // What this machine carries (ids and versions only; nothing loads): a refused add-on switch says it can be switched on outside the script only for these.
  const carriedAddOns = OPT_IN_ADDONS.map(({ id, version }) => ({ id, version }));
  // One process serves one script. Keep the projection out of the persisted file store.
  const release = surfaces.size ? addImportedBodyFallback({ body: () => null, skin: (digest) => surfaces.get(digest) ?? null }) : undefined;
  try {
    const output = await kit.runScript(definition, { slice: parsedSlice.data as kit.ModelSlice, values: resolved, scriptHash, ...(packs ? { packs } : {}), carriedAddOns });
    return { ok: true, output, manifest: definition.manifest };
  } finally {
    release?.();
  }
}

/** A stopped run's line, with the kernel's details when it refused an edit. */
export function stoppedLine(err: unknown, words = scriptErrorWords(err)): Extract<ChildLine, { ok: false }> {
  const { repair_hint, ...refusal } = kit.scriptRefusalOf(err, { repairHint: true }) ?? {};
  const ids = repair_hint?.element_ids.slice(0, 8);
  return { ok: false, message: words, ...refusal,
    ...(repair_hint && ids?.length ? { repair: { action: repair_hint.action, element_ids: ids } } : {}) };
}

export { scriptErrorWords, scriptLineOf };

// Run as the bundled CommonJS entry only; an ES module import has no `require`.
if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
  if (process.argv[2] === "--catalog") {
    const ctxCalls = kit.ctxFirstKitCalls();
    const ctxEntries = kit.KIT_ENTRIES.filter((entry) => ctxCalls.has(entry.name)).map(({ name, signature }) => ({ name, signature }));
    void import("./addons").then(async ({ lookupCatalog }) => {
      process.stdout.write(`\n${CTX_ENTRIES_LINE}${JSON.stringify(ctxEntries)}\n${CATALOG_LINE}${JSON.stringify(await lookupCatalog())}\n`);
    });
  } else if (process.argv[2] !== "--warm-cache") answerOnce(runOnce, stoppedLine);
}
