import { encodeMeshFile, meshFileBodies, meshFileDigestsOf, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../index";
import { createShowcaseDemoModel } from "./showcase";

/** The id the cached build is made under. A copy whose text contains it is rebuilt under its own id instead. */
const TEMPLATE_ID = "showcase-template-copy-source";

let template: string | null | undefined;

/** A built Showcase as another process can keep it: a build also loads the mesh files its parts are drawn from, so they go with it. */
export interface ShowcaseTemplate {
  /** The model as JSON, without its id. */
  readonly contents: string;
  /** Each mesh file's digest and bytes (`encodeMeshFile`). */
  readonly meshFiles: ReadonlyArray<readonly [digest: string, bytes: Uint8Array]>;
}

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
  return { ...(JSON.parse(text) as Omit<ModelState, "modelId">), modelId };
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
  const meshFiles = meshFileDigestsOf(contents.elements).map((digest) => {
    const mesh = meshFileBodies.exactMesh(digest);
    if (!mesh) throw new Error(`The Showcase names a mesh file its build didn't load: ${digest}`);
    return [digest, encodeMeshFile(mesh.positions, mesh.indices)] as const;
  });
  return { contents: text, meshFiles };
}

/** Copy the Showcase from a template built earlier by the same code, instead of building it. Leaves this process as a build does. */
export function adoptShowcaseTemplate({ contents, meshFiles }: ShowcaseTemplate): void {
  installFirstPartyAddOns();
  for (const [digest, bytes] of meshFiles) {
    const refused = meshFileBodies.has(digest) ? null : meshFileBodies.add(digest, bytes);
    if (refused) throw new Error(`The Showcase's mesh file ${digest} wasn't loaded: ${refused}`);
  }
  template = contents;
}

/** The built Showcase as text without its id, or null when that text names the id (copies are then built afresh). */
function showcaseTemplate(): string | null {
  if (template === undefined) {
    const { modelId: builtId, ...contents } = createShowcaseDemoModel(TEMPLATE_ID);
    const text = JSON.stringify(contents);
    template = text.includes(builtId) ? null : text;
  }
  return template;
}
