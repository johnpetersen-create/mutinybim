/** Mount states come from a trusted host's exact read probes, not a path or name guess. */
export type SourceCandidateStatus = "available" | "read-only" | "missing" | "disconnected" | "wrong" | "not-checked";
export type SourceMountStatus = SourceCandidateStatus | "ambiguous";

export interface SourceCandidateWitness {
  /** Opaque configuration ID, never a physical path. */
  readonly id: string;
  readonly status: SourceCandidateStatus;
}

export interface SourceMountWitness {
  readonly id: string;
  readonly candidates: readonly SourceCandidateWitness[];
  /** Stable IDs of the files covered by the exact read probes. */
  readonly pinnedFileIds: readonly string[];
}

export interface SourceAliasRequest {
  readonly id: string;
  readonly mountId: string;
  readonly fileId: string;
  readonly destination: string;
  readonly transfer: "copy" | "link";
}

export interface SourceIntakeInput {
  readonly mounts: readonly SourceMountWitness[];
  readonly requests: readonly SourceAliasRequest[];
  readonly occupiedAliases: readonly string[];
}

export interface SourceMountReview {
  readonly id: string;
  readonly status: SourceMountStatus;
  readonly candidateId?: string;
  readonly candidates: readonly SourceCandidateWitness[];
}

export interface SourceAliasReview {
  readonly id: string;
  readonly mountId: string;
  readonly fileId: string;
  readonly destination: string;
  readonly transfer: "copy" | "link";
  readonly status: "ready" | "collision" | "invalid-destination" | "source-unavailable" | "file-not-pinned";
}

export interface SourceIntakeReview {
  readonly status: "ready" | "partial" | "blocked" | "no-actions";
  readonly mounts: readonly SourceMountReview[];
  readonly rows: readonly SourceAliasReview[];
}

const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const INVALID_SEGMENT = /[<>:"|?*\\]/;
const CONTROL_CHARACTERS = /[\p{Cc}]/u;

/** Project-relative name shared across platforms, independent of the original path. */
export function sourceAliasKey(name: string): string | undefined {
  if (typeof name !== "string" || name.length === 0 || name.length > 240) return undefined;
  const normal = name.normalize("NFC");
  if (normal.split("/").some((part) => !part || part.length > 120 || part.startsWith(" ") || /[ .]$/.test(part)
    || DEVICE_NAME.test(part) || INVALID_SEGMENT.test(part) || CONTROL_CHARACTERS.test(part))) return undefined;
  return normal.toLowerCase().normalize("NFC");
}

const states: ReadonlySet<SourceCandidateStatus> = new Set(["available", "read-only", "missing", "disconnected", "wrong", "not-checked"]);

function uniqueIds(values: readonly string[], label: string): Set<string> {
  const ids = new Set<string>();
  for (const id of values) {
    if (typeof id !== "string" || !id.trim() || id.trim() !== id || ids.has(id)) throw new Error(`Give each ${label} its own identifier.`);
    ids.add(id);
  }
  return ids;
}

function selectMount(mount: SourceMountWitness): SourceMountReview {
  uniqueIds(mount.candidates.map(({ id }) => id), "source candidate");
  const candidates = mount.candidates.map(({ id, status }) => {
    if (!states.has(status)) throw new Error("A source candidate has an unknown probe status.");
    return { id, status };
  });
  const verified = candidates.filter(({ status }) => status === "available" || status === "read-only");
  if (verified.length > 1) return { id: mount.id, candidates, status: "ambiguous" };
  // An unexamined candidate could also match the pins. A known match is not a unique one.
  if (candidates.some(({ status }) => status === "not-checked")) return { id: mount.id, candidates, status: "not-checked" };
  const proven = verified[0];
  if (proven) return { id: mount.id, candidates, status: proven.status, candidateId: proven.id };
  return { id: mount.id, candidates,
    status: candidates.some(({ status }) => status === "wrong") ? "wrong"
      : candidates.some(({ status }) => status === "disconnected") ? "disconnected" : "missing" };
}

/**
 * Review declared source mount probes and normalize logical aliases. This is
 * report-only: no file reads, permissions, mount selection writes or aliases
 * are performed by the script. Private paths are not part of this contract.
 */
export function reviewSourceIntake(input: SourceIntakeInput): SourceIntakeReview {
  uniqueIds(input.mounts.map(({ id }) => id), "logical mount");
  uniqueIds(input.requests.map(({ id }) => id), "intake row");
  const mounts = input.mounts.map(selectMount);
  const selected = new Map(mounts.map((mount) => [mount.id, mount.candidateId]));
  const files = new Map(input.mounts.map(({ id, pinnedFileIds }) => [id, uniqueIds(pinnedFileIds, "pinned file")]));
  const counts = new Map<string, number>();
  const occupied = new Set(input.occupiedAliases.flatMap((name) => {
    const key = sourceAliasKey(name);
    if (!key) throw new Error("An existing source alias has an invalid destination.");
    return [key];
  }));
  const keys = input.requests.map(({ destination }) => {
    const key = sourceAliasKey(destination);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    return key;
  });
  // An alias represents a file. A file cannot also be the parent of another alias.
  const prefixes = new Set<string>();
  const addPrefixes = (key: string) => {
    for (let at = key.indexOf("/"); at >= 0; at = key.indexOf("/", at + 1)) prefixes.add(key.slice(0, at));
  };
  for (const key of occupied) addPrefixes(key);
  for (const key of counts.keys()) addPrefixes(key);
  const collides = (key: string) => {
    if (occupied.has(key) || (counts.get(key) ?? 0) > 1 || prefixes.has(key)) return true;
    for (let at = key.indexOf("/"); at >= 0; at = key.indexOf("/", at + 1)) {
      const parent = key.slice(0, at);
      if (occupied.has(parent) || counts.has(parent)) return true;
    }
    return false;
  };
  const rows = input.requests.map(({ id, mountId, fileId, destination, transfer }, i): SourceAliasReview => {
    if (transfer !== "copy" && transfer !== "link") throw new Error("Choose copy or link for each intake row.");
    const key = keys[i];
    return { id, mountId, fileId, destination, transfer,
      status: !key ? "invalid-destination" : collides(key) ? "collision" : !selected.get(mountId) ? "source-unavailable"
        : !files.get(mountId)?.has(fileId) ? "file-not-pinned" : "ready" };
  });
  const ready = rows.filter(({ status }) => status === "ready").length;
  return { mounts, rows, status: rows.length === 0 ? "no-actions" : ready === 0 ? "blocked" : ready === rows.length ? "ready" : "partial" };
}
