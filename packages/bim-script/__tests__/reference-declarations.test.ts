/**
 * Upstream guardrail mirroring the host app's `d15-kit-reference`:
 * every entry/recipe example in `@permitzip/bim-script` must pass `lintScript`,
 * type-check cleanly against `kitDeclarations()` with strict TypeScript, and
 * execute + pass `checkScriptOutput` with current protocol and record features.
 */
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import * as kit from "@permitzip/bim-script";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";

const { KIT_ENTRIES, KIT_RECIPES, kitDeclarations, lintScript } = kit;

const NEEDS_MODEL_CONTENT = new Set([
  "routes.atConnector",
  "routes.connectInto",
  "equipment.place",
  "documents.editSchedule",
  "documents.keynote",
  "civil.terrainWallContact",
]);

function head(): ModelState {
  const els = [
    { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    { id: "L2", version: 1, authoredRev: {}, kind: "level", name: "Level 2", elevationMm: 4000 },
  ] as unknown as BimElement[];
  return {
    modelId: "kit-ref-guard",
    revision: 4 as Revision,
    elements: Object.fromEntries(els.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function scriptAsPlainCode(source: string): string {
  const js = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText;
  return `const require = (id) => { if (id === "@permitzip/bim-script") return __kit; throw new Error("unexpected import: " + id); };\nconst exports = __exports;\n${js}`;
}

function typeCheck(files: ReadonlyMap<string, string>): Map<string, string[]> {
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts"],
    types: [],
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) =>
    files.has(name) ? ts.createSourceFile(name, files.get(name) ?? "", version) : read(name, version);
  host.fileExists = ((exists) => (name: string) => files.has(name) || exists(name))(host.fileExists.bind(host));
  host.readFile = ((readFile) => (name: string) => files.get(name) ?? readFile(name))(host.readFile.bind(host));
  const program = ts.createProgram([...files.keys()], options, host);
  const out = new Map<string, string[]>();
  for (const d of ts.getPreEmitDiagnostics(program)) {
    const file = d.file?.fileName ?? "(global)";
    const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
    out.set(file, [...(out.get(file) ?? []), `line ${line}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`]);
  }
  return out;
}

describe("kit reference declarations and examples", () => {
  it("every example passes lintScript", () => {
    const failing = [...KIT_ENTRIES, ...KIT_RECIPES]
      .map((e) => ({ name: e.name, findings: lintScript(e.example) }))
      .filter((r) => r.findings.length > 0);
    expect(failing).toEqual([]);
  });

  it("every example type-checks against kitDeclarations()", () => {
    const files = new Map<string, string>([["/kit/bim-script.d.ts", kitDeclarations()]]);
    [...KIT_ENTRIES, ...KIT_RECIPES].forEach((e, i) =>
      files.set(`/ex/${i}-${e.name.replace(/\W/g, "_")}.ts`, e.example),
    );
    const errors = typeCheck(files);
    expect(Object.fromEntries(errors)).toEqual({});
  }, 120_000);

  it("every standalone example runs and passes checkScriptOutput with current protocol and record features", async () => {
    const m = head();
    // Include registered record gates as well as the protocol flags used by older examples.
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
    const failures: { name: string; error: string }[] = [];
    for (const e of [...KIT_ENTRIES, ...KIT_RECIPES]) {
      if (NEEDS_MODEL_CONTENT.has(e.name) || ("needsModelContent" in e && e.needsModelContent)) continue;
      try {
        const slot: { default?: kit.ScriptDefinition } = {};
        runInNewContext(scriptAsPlainCode(e.example), { __kit: kit, __exports: slot }, { filename: "script.ts" });
        const definition = slot.default;
        if (!definition) throw new Error("no default export");
        const output = await kit.runScript(definition, {
          slice: kit.sliceModel(m, definition.manifest.reads, [], features),
          values: kit.resolveValues(definition.manifest),
          scriptHash: "sha256:ref-guard",
        });
        const check = kit.checkScriptOutput(m, output, { features, pictures: false });
        if (!check.ok) {
          failures.push({
            name: e.name,
            error: JSON.stringify(
              check.kind === "edits"
                ? check.batches.map((b) => b.message)
                : check.kind === "part_types"
                  ? check.types.map((t) => t.problems)
                  : check.problems,
            ),
          });
        }
      } catch (err) {
        failures.push({ name: e.name, error: err instanceof Error ? err.message : String(err) });
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);
});
