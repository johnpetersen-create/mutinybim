import { asRevision, readModelSettings, type ModelState } from "@permitzip/bim-kernel";
import { PlainError } from "./options";

/**
 * A model file: one model as JSON, the head a model server holds (what
 * `npm run example -- <name> --out <dir>` writes as `<name>.model.json`).
 * The name `<anything>.model.json` is the convention; any path is read.
 */

export class ModelFileError extends PlainError {
  constructor(message: string) {
    super(message);
    this.name = "ModelFileError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads a model from a file's text; throws a ModelFileError that says what is wrong and what to do. */
export function parseModelFile(text: string, path: string): ModelState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ModelFileError(`${path} isn't JSON (${err instanceof Error ? err.message : String(err)}). A model file is the JSON a model server holds; make one with \`mutiny new ${path}\`.`);
  }
  if (!isRecord(raw)) throw new ModelFileError(`${path} isn't a model: it holds no JSON object. Make one with \`mutiny new ${path}\`.`);
  if (isRecord(raw.main) && isRecord(raw.main.head)) {
    throw new ModelFileError(`${path} is a saved model server (with its history and branches), not one model. Save the head as its own file first.`);
  }
  const missing = [
    typeof raw.modelId === "string" && raw.modelId.length > 0 ? null : "modelId",
    typeof raw.revision === "number" && Number.isInteger(raw.revision) && raw.revision >= 0 ? null : "revision",
    isRecord(raw.elements) ? null : "elements",
    Array.isArray(raw.connections) ? null : "connections",
    isRecord(raw.settings) ? null : "settings",
  ].filter((k): k is string => k !== null);
  if (missing.length > 0) throw new ModelFileError(`${path} isn't a model: it has no ${missing.join(", ")}. Make one with \`mutiny new ${path}\`.`);
  let settings: ModelState["settings"];
  try {
    settings = readModelSettings(raw.settings);
  } catch (err) {
    throw new ModelFileError(`${path}: ${err instanceof Error ? err.message : String(err)}.`);
  }
  return { ...(raw as unknown as ModelState), revision: asRevision(raw.revision as number), settings };
}

/** A model as its file holds it: indented JSON and a final newline, as `npm run example` writes it. */
export function modelFileText(model: ModelState): string {
  return `${JSON.stringify(model, null, 2)}\n`;
}

/** The model id a new file gets from its name: `small-office.model.json` → `small-office`. */
export function modelIdForPath(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? "model";
  const stem = base.replace(/\.model\.json$/i, "").replace(/\.json$/i, "");
  const id = stem.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return id || "model";
}
