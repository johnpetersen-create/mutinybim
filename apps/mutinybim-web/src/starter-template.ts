/**
 * The sample starter (the Showcase) built ahead of time. Building it takes most
 * of a start, and one machine serves everyone, so each restart kept people
 * waiting for it. The container image builds it once into a file, and the
 * server reads that file instead.
 *
 * The file says which sources built it. A file from other sources, or a damaged
 * one, is never used: the server builds the starter itself, as it does without
 * a file, and logs why.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { buildShowcaseTemplate, adoptShowcaseTemplate, type ShowcaseTemplate } from "@permitzip/bim-first-party/seed";

const FORMAT = "mutinybim-web/starter-template@2";
const REPO = fileURLToPath(new URL("../../..", import.meta.url));

interface TemplateHeader {
  readonly format: typeof FORMAT;
  /** `sourcesDigest()` of the code that built it. */
  readonly sources: string;
  /** Digest of the mesh files and the model text after this line. */
  readonly contents: string;
  readonly revision: number;
  readonly elements: number;
  /** Each mesh file's digest and base64 bytes. */
  readonly meshFiles: ReadonlyArray<readonly [string, string]>;
}
const templateHeader: z.ZodType<TemplateHeader> = z.looseObject({
  format: z.literal(FORMAT),
  sources: z.string(),
  contents: z.string(),
  revision: z.number().int(),
  elements: z.number().int().positive(),
  meshFiles: z.array(z.tuple([z.string(), z.string()])),
});
const modelEnvelope = z.looseObject({
  revision: z.number().int(),
  elements: z.record(z.string(), z.unknown()),
  connections: z.array(z.unknown()),
}).refine((model) => !("modelId" in model), "the starter names a model id");

const sha384 = (data: string | Uint8Array) => `sha384:${createHash("sha384").update(data).digest("hex")}`;

// Check the complete list before adoption. Loading each supplied file cannot detect a missing file.
const templateDigest = (contents: string, meshFiles: TemplateHeader["meshFiles"]) =>
  `sha384:${createHash("sha384").update(JSON.stringify(meshFiles)).update("\n").update(contents).digest("hex")}`;

/** One digest over the lock file and every package source file, by path and content: the code and libraries a starter is built by. */
export function sourcesDigest(root = REPO): string {
  const hash = createHash("sha384");
  const addFile = (file: string) => { hash.update(path.relative(root, file)).update("\0").update(sha384(readFileSync(file))).update("\0"); };
  const add = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) add(file);
      else if (entry.isFile()) addFile(file);
    }
  };
  addFile(path.join(root, "package-lock.json"));
  add(path.join(root, "packages"));
  return `sha384:${hash.digest("hex")}`;
}

/** Write a template to `file`. The rename means a reader never sees half of one. */
export function writeStarterTemplate(file: string, template: ShowcaseTemplate = buildShowcaseTemplate(), sources = sourcesDigest()): void {
  const model = modelEnvelope.parse(JSON.parse(template.contents));
  const meshFiles = template.meshFiles.map(([digest, bytes]) => [digest, Buffer.from(bytes).toString("base64")] as const);
  const header: TemplateHeader = {
    format: FORMAT,
    sources,
    contents: templateDigest(template.contents, meshFiles),
    revision: model.revision,
    elements: Object.keys(model.elements).length,
    meshFiles,
  };
  const partial = `${file}.${process.pid}`;
  writeFileSync(partial, `${JSON.stringify(templateHeader.parse(header))}\n${template.contents}`);
  renameSync(partial, file);
}

/** The template in `file`, or an error that says why it can't be used here. */
export function readStarterTemplate(file: string, sources = sourcesDigest()): ShowcaseTemplate {
  const text = readFileSync(file, "utf8");
  const end = text.indexOf("\n");
  if (end < 0) throw new Error("the file is cut short");
  const header = templateHeader.parse(JSON.parse(text.slice(0, end)));
  if (header.sources !== sources) throw new Error("it was built by other code");
  const contents = text.slice(end + 1);
  if (header.contents !== templateDigest(contents, header.meshFiles)) throw new Error("its contents don't match their digest");
  const model = modelEnvelope.parse(JSON.parse(contents));
  if (model.revision !== header.revision || Object.keys(model.elements).length !== header.elements) throw new Error("its model isn't the one its first line describes");
  return { contents, meshFiles: header.meshFiles.map(([digest, bytes]) => [digest, Buffer.from(bytes, "base64")]) };
}

/** Use the template in `file` for the sample starter. False, with a log line, when it can't be: the caller builds the starter. */
export function adoptStarterTemplate(file: string): boolean {
  try {
    adoptShowcaseTemplate(readStarterTemplate(file));
    return true;
  } catch (err) {
    console.warn("[mutinybim-web] the stored sample starter can't be used, so it is built now", { file, why: err instanceof Error ? err.message : String(err) });
    return false;
  }
}
