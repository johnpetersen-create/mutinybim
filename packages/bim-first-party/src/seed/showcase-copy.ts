import { meshFileBodies, meshFileDigestsOf, modelEnvelopeSchema, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../index";
import { createShowcaseDemoModel } from "./showcase";

/** The id the cached build is made under. A copy whose text contains it is rebuilt under its own id instead. */
const TEMPLATE_ID = "showcase-template-copy-source";

let template: string | null | undefined;
let templateFiles: ReadonlyMap<string, Uint8Array> = new Map();

/** A built Showcase as another process can keep it: a build also loads the mesh files its parts are drawn from, so they go with it. */
export interface ShowcaseTemplate {
  /** The model as JSON, without its id. */
  readonly contents: string;
  /** Each mesh file's digest and bytes (`MeshFileBodies.file`). */
  readonly meshFiles: ReadonlyArray<readonly [digest: string, bytes: Uint8Array]>;
}

/** Whether a parsed copy has a model's envelope. The copy itself is returned, with its keys in the order they were built. */
const isModel = (value: unknown): value is ModelState => modelEnvelopeSchema.safeParse(value).success;

/**
 * A fresh, independent `createShowcaseDemoModel()` under `modelId`. The first
 * call builds the Showcase (several seconds, growing with every Showcase
 * sheet) and keeps it as text; each call after that parses a new copy, so no
 * caller can change another's records or share nested objects with it.
 *
 * If the built Showcase ever names its own model id, a copy would keep the
 * wrong one: then every call builds afresh under the id asked for.
 */
export function copyOfShowcase(modelId = "showcase-demo"): ModelState {
  const text = showcaseTemplate();
  if (text === null) return createShowcaseDemoModel(modelId);
  const contents: unknown = JSON.parse(text);
  const copy: unknown = typeof contents === "object" ? { ...contents, modelId } : contents;
  if (!isModel(copy)) throw new Error("The Showcase template isn't a model. Build it again.");
  return copy;
}

/** Build the Showcase that copies are made from, if this process hasn't yet, without making a copy. */
export function prepareShowcaseCopies(): void {
  showcaseTemplate();
}

/** Build the Showcase for another process to copy (`adoptShowcaseTemplate`). */
export function buildShowcaseTemplate(): ShowcaseTemplate {
  const { modelId, ...contents } = createShowcaseDemoModel(TEMPLATE_ID);
  const text = JSON.stringify(contents);
  if (text.includes(modelId)) throw new Error("The Showcase now stores its own model id, so it can't be kept as a template. Take the id out.");
  return { contents: text, meshFiles: filesOf(contents.elements) };
}

/** The mesh files a build loaded for the parts it made. */
function filesOf(elements: ModelState["elements"]): ShowcaseTemplate["meshFiles"] {
  return meshFileDigestsOf(elements).map((digest) => {
    const bytes = meshFileBodies.file(null, digest);
    if (!bytes) throw new Error(`The Showcase names a mesh file its build didn't load: ${digest}`);
    return [digest, bytes] as const;
  });
}

/**
 * One of the Showcase's own mesh files, or null when this digest isn't one of them, whatever else this process has
 * loaded. Every copy has the same files, so a host serves them without keeping any. It never starts a build: before
 * this process has a Showcase to copy, there are none.
 */
export function showcaseMeshFile(digest: string): Uint8Array | null {
  return templateFiles.get(digest) ?? null;
}

/** Copy the Showcase from a template built earlier by the same code, instead of building it. Leaves this process as a build does. */
export function adoptShowcaseTemplate({ contents, meshFiles }: ShowcaseTemplate): void {
  installFirstPartyAddOns();
  for (const [digest, bytes] of meshFiles) {
    // Checked against its digest and the size limits even when this process already has that file: these bytes are served.
    const refused = meshFileBodies.share(digest, bytes);
    if (refused) throw new Error(`The Showcase's mesh file ${digest} wasn't loaded: ${refused}`);
  }
  template = contents;
  templateFiles = new Map(meshFiles);
}

/** The built Showcase as text without its id, or null when that text names the id (copies are then built afresh). */
function showcaseTemplate(): string | null {
  if (template === undefined) {
    const { modelId: builtId, ...contents } = createShowcaseDemoModel(TEMPLATE_ID);
    const text = JSON.stringify(contents);
    template = text.includes(builtId) ? null : text;
    templateFiles = new Map(filesOf(contents.elements));
  }
  return template;
}
