import type { MutinyIo } from "./cli";
import { parseFlags, UsageError } from "./options";

/**
 * `mutiny doctor`: why the local CLI or a model file won't open, read only. A fixed list of checks: the CLI and its
 * loader, the opt-in add-on list, the model file and its folder. Each gives an id, a status and one sentence that says
 * what to do. It starts no server, runs no script, reads no credentials and writes nothing. A message never repeats a
 * path, the opt-in list's text or a loader's error: any of them can hold something private.
 */

export interface DoctorCheck {
  readonly id: "cli" | "opt-in-addons" | "model" | "folder";
  readonly status: "ok" | "warning" | "failed" | "skipped";
  readonly message: string;
  /** For an opt-in add-on: the package named in the list (a package name, never a path). */
  readonly package?: string;
  /** For a failed opt-in add-on: not installed, broke while loading, or loaded and refused by the hosts. */
  readonly cause?: "missing" | "load_error" | "denied";
}

/** What the folder holding a file says about new files, asked without writing one. */
export type FolderAccess = "permitted" | "denied" | "read_only" | "unknown";

/** How the doctor reaches the opt-in add-on list and the packages it names. */
export interface DoctorOptIn {
  /** The environment the hosts read the list from. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Present only for `--probe-opt-in-addons`. A plain doctor run never loads an add-on. */
  readonly load?: (name: string) => Promise<unknown>;
}

export const DOCTOR_USAGE = "doctor [<file>] [--probe-opt-in-addons] [--json]";

/** The single-machine web app's saved model file: Main, its copies and history, under this format tag. */
const HOSTED_FILE_FORMAT = "mutinybim-web/model@2";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const countOf = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function isNotInstalled(error: unknown, name: string): boolean {
  const code = isRecord(error) ? error.code : undefined;
  if (code !== "ERR_MODULE_NOT_FOUND" && code !== "MODULE_NOT_FOUND") return false;
  // Only the listed package itself is missing; a package it imports that is missing is a load error.
  const message = error instanceof Error ? error.message : "";
  return /^Cannot find (?:package|module) ['"]([^'"]+)['"]/.exec(message)?.[1] === name;
}

type Kernel = typeof import("@permitzip/bim-kernel/packs");

/** One check per listed opt-in add-on: carried, not installed, broke while loading, or refused by the hosts' own rules. */
async function optInChecks(optIn: DoctorOptIn, packs: Kernel, firstPartyIds: readonly string[]): Promise<DoctorCheck[]> {
  const { OPT_IN_ADDONS_ENV, checkOptInList, optInAddOnNames, optInProbeEntry } = packs;
  let names: readonly string[];
  try {
    names = optInAddOnNames(optIn.env);
  } catch {
    // The bad list may hold a private path or a credential pasted by mistake: never echo it.
    return [{ id: "opt-in-addons", status: "failed", message: `Correct ${OPT_IN_ADDONS_ENV}: give comma-separated package names, not paths or other values.` }];
  }
  if (names.length === 0) return [{ id: "opt-in-addons", status: "skipped", message: `${OPT_IN_ADDONS_ENV} lists no opt-in add-ons. The first-party add-ons are always on.` }];
  const load = optIn.load;
  if (!load) {
    return [{ id: "opt-in-addons", status: "ok", message: `${OPT_IN_ADDONS_ENV} holds ${countOf(names.length, "package name")}. To load packages you trust and check them as the local hosts do, run mutiny doctor --probe-opt-in-addons. Probing runs their code, as host startup does.` }];
  }
  const carried: ReturnType<Kernel["optInProbeEntry"]>[] = [];
  const checks: DoctorCheck[] = [];
  for (const name of names) {
    let entry: ReturnType<Kernel["optInProbeEntry"]>;
    try {
      entry = optInProbeEntry(name, await load(name));
    } catch (error) {
      checks.push(isNotInstalled(error, name)
        ? { id: "opt-in-addons", package: name, status: "failed", cause: "missing", message: `${name} is listed in ${OPT_IN_ADDONS_ENV} but is not installed. Install it beside MutinyBIM, or take it off the list.` }
        : { id: "opt-in-addons", package: name, status: "failed", cause: "load_error", message: `${name} is installed but broke while loading. Reinstall it, or a version that matches this MutinyBIM, or take it off the list.` });
      continue;
    }
    // The hosts' own rules, against the add-ons that passed before this one: any problem is this one's.
    const problem = checkOptInList({ firstPartyIds, entries: [...carried, entry] }).problems[0];
    if (problem) {
      // The manifest is the package's own text: name the reason, never copy its ids, versions or errors.
      const duplicate = carried.find((p) => p.id === entry.id);
      const reason = !entry.hasPack ? "it has no add-on pack export"
        : typeof entry.id !== "string" || typeof entry.version !== "string" ? "its add-on pack has no id or version"
        : entry.firstParty || firstPartyIds.includes(entry.id) ? "it claims to be a first-party add-on"
        : duplicate ? `it uses the same add-on id as ${duplicate.package}`
        : "it does not meet the local opt-in rules";
      checks.push({ id: "opt-in-addons", package: name, status: "failed", cause: "denied", message: `${name} loaded, but the local hosts refuse it: ${reason}. Take it off ${OPT_IN_ADDONS_ENV} or use a corrected package.` });
      continue;
    }
    carried.push(entry);
    checks.push({ id: "opt-in-addons", package: name, status: "ok", message: `${name} loaded and passed the local opt-in checks. No tools were enabled and no model pins changed.` });
  }
  return checks;
}

/** A saved model server (Main with its history and copies) or the web app's saved file; null when the JSON is neither. */
function savedServer(raw: unknown): { readonly kind: string; readonly head: unknown; readonly history: number; readonly copies: number; readonly recognized: boolean } | null {
  if (!isRecord(raw)) return null;
  if (raw.format !== undefined && raw.format !== HOSTED_FILE_FORMAT) return null;
  const host = raw.format === HOSTED_FILE_FORMAT ? raw.host : raw;
  if (!isRecord(host) || !isRecord(host.main) || !isRecord(host.main.head)) return null;
  const history = Array.isArray(host.main.history) ? host.main.history.length : -1;
  const copies = isRecord(host.copies) && Object.values(host.copies).every(Array.isArray) ? Object.keys(host.copies).length : -1;
  return { kind: host === raw ? "a saved model server" : "a web app's saved model", head: host.main.head, history, copies, recognized: history >= 0 && copies >= 0 && isRecord(host.registry) };
}

export interface DoctorOptions {
  /** Absent: the opt-in add-on list is not checked. */
  readonly optIn?: DoctorOptIn;
  /** Whether the folder holding the file can take a new file, asked without writing one. Absent: not checked. */
  readonly folderAccess?: (file: string) => Promise<FolderAccess>;
}

/** Runs the checks. Reads the file once with `read`; never writes, starts a host, or loads a script. */
export async function inspectLocalInstall(read: (file: string) => Promise<Uint8Array | null>, modelFile: string | undefined, options: DoctorOptions = {}): Promise<readonly DoctorCheck[]> {
  let packs: Kernel;
  let firstPartyIds: readonly string[];
  let readModel: (text: string) => { readonly revision: number; readonly elementCount: number };
  try {
    const [firstParty, kernelPacks, sync, file] = await Promise.all([
      import("@permitzip/bim-first-party"), import("@permitzip/bim-kernel/packs"), import("@permitzip/bim-sync"), import("./model-file"),
    ]);
    firstParty.installFirstPartyAddOns();
    packs = kernelPacks;
    firstPartyIds = firstParty.FIRST_PARTY_ADDONS.map((p) => p.manifest.id);
    readModel = (text) => sync.summarizeModel(file.parseModelFile(text, "The file"));
  } catch {
    // Loader errors can include private paths. Report only which check failed.
    return [
      { id: "cli", status: "failed", message: "The CLI's packages or the built-in add-ons did not load. Reinstall matching MutinyBIM package versions." },
      { id: "model", status: "skipped", message: "The CLI could not start, so no file was read." },
    ];
  }
  const checks: DoctorCheck[] = [
    { id: "cli", status: "ok", message: `The local CLI, its TypeScript loader and the built-in add-ons loaded on Node ${process.versions.node}.` },
    ...(options.optIn ? await optInChecks(options.optIn, packs, firstPartyIds) : []),
  ];
  const modelCheck = async (): Promise<DoctorCheck> => {
    if (!modelFile) return { id: "model", status: "skipped", message: "No file was given. Run mutiny doctor <file> to check a model file." };
    let bytes: Uint8Array | null;
    try {
      bytes = await read(modelFile);
    } catch {
      return { id: "model", status: "failed", message: "The file could not be read. Check the file's or the drive's permissions, then try again." };
    }
    if (!bytes) return { id: "model", status: "failed", message: "There is no file at that path. Check the path, then try again." };
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { id: "model", status: "failed", message: "The file is not a readable single-model snapshot. Open it with the version that saved it." };
    }
    let saved: ReturnType<typeof savedServer> = null;
    try {
      saved = savedServer(JSON.parse(text));
    } catch {
      // Not JSON: the snapshot reader below says so.
    }
    if (saved) {
      if (!saved.recognized) return { id: "model", status: "failed", message: "This looks like a saved model server, but its Main, history or copies are incomplete. Open it with the version that saved it." };
      try {
        const { revision, elementCount } = readModel(JSON.stringify(saved.head));
        return { id: "model", status: "ok", message: `This is ${saved.kind}: Main is at revision ${revision} with ${countOf(elementCount, "element")}, ${countOf(saved.history, "saved change")} and ${countOf(saved.copies, "copy", "copies")}. Main was read and the rest counted; nothing was restored. Other mutiny commands open one model: export Main's head to a model file to use them. This does not check the design.` };
      } catch {
        return { id: "model", status: "failed", message: `This is ${saved.kind}, but its Main is not a readable model. Open it with the version that saved it.` };
      }
    }
    try {
      const { revision, elementCount } = readModel(text);
      return { id: "model", status: "ok", message: `Opened revision ${revision} with ${countOf(elementCount, "element")}. This does not check the design.` };
    } catch {
      return { id: "model", status: "failed", message: "The file is not a readable single-model snapshot. Open it with the version that saved it." };
    }
  };
  const model = await modelCheck();
  const folder = async (): Promise<DoctorCheck[]> => {
    if (!modelFile || model.status !== "ok" || !options.folderAccess) return [];
    const access = await options.folderAccess(modelFile).catch((): FolderAccess => "unknown");
    if (access === "permitted") return [{ id: "folder", status: "ok", message: "The system did not refuse a write-access check on the file's folder. Nothing was written, so a save is not guaranteed." }];
    if (access === "denied") return [{ id: "folder", status: "warning", message: "The system denied write access to the file's folder. The file can be read; to edit, save a copy somewhere you can write." }];
    if (access === "read_only") return [{ id: "folder", status: "warning", message: "The file's folder is on a read-only drive. The file can be read; to edit, save a copy somewhere you can write." }];
    return [{ id: "folder", status: "skipped", message: "This system gave no reliable write-access answer for the file's folder. Nothing was written." }];
  };
  return [...checks, model, ...(await folder())];
}

/** `mutiny doctor [<file>] [--probe-opt-in-addons] [--json]`: exit 1 on a failed check, 2 on bad usage. */
export async function runDoctor(args: readonly string[], io: MutinyIo): Promise<number> {
  const p = parseFlags(args);
  if (p.positional.length > 1 || p.named.size > 0 || [...p.on].some((flag) => flag !== "json" && flag !== "probe-opt-in-addons")) {
    throw new UsageError(`Use mutiny ${DOCTOR_USAGE}.`);
  }
  const checks = await inspectLocalInstall((file) => io.readFileIfExists(file), p.positional[0], {
    optIn: {
      // Only the opt-in list is read from the environment: never a key or another setting.
      env: { MUTINYBIM_OPT_IN_ADDONS: (io.env ?? process.env).MUTINYBIM_OPT_IN_ADDONS },
      ...(p.on.has("probe-opt-in-addons") ? { load: (name: string) => (io.importModule ? io.importModule(name) : import(name)) } : {}),
    },
    ...(io.folderAccess ? { folderAccess: io.folderAccess.bind(io) } : {}),
  });
  io.stdout(p.on.has("json") ? JSON.stringify({ checks }, null, 2) : checks.map((check) => `${check.status}: ${check.message}`).join("\n"));
  return checks.some((check) => check.status === "failed") ? 1 : 0;
}
