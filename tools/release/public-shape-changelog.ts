/**
 * Diffs the committed public-shape golden snapshots (script kit, sync protocol,
 * and pack extension points) and renders a deterministic Markdown release
 * changelog section (`### Public surface changes`).
 *
 * CLI usage:
 *   node --import tsx tools/release/public-shape-changelog.ts --base <ref> [--head <ref>] [--cwd <dir>]
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

export const SNAPSHOT_PATHS = {
  kit: "packages/bim-script/__tests__/golden/kit-shape.txt",
  protocol: "packages/bim-sync/__tests__/golden/protocol-shape.txt",
  extensionPoints: "packages/bim-pack/__tests__/golden/extension-points-shape.txt",
} as const;

export type SnapshotKey = keyof typeof SNAPSHOT_PATHS;

export type CompatibilityImpact = "compatible" | "potential_breaking" | "breaking";

export interface ShapeChangeEntry {
  readonly kind: string;
  readonly id: string;
  readonly before?: string;
  readonly after?: string;
  readonly breaking: boolean;
  readonly impact: CompatibilityImpact;
  readonly note?: string;
}

export interface SurfaceDiff {
  readonly added: readonly ShapeChangeEntry[];
  readonly changed: readonly ShapeChangeEntry[];
  readonly removed: readonly ShapeChangeEntry[];
}

export interface PublicShapeDiff {
  readonly kit: SurfaceDiff;
  readonly protocol: SurfaceDiff;
  readonly extensionPoints: SurfaceDiff;
}

export interface SnapshotInputs {
  readonly kit?: { readonly before?: string | null; readonly after?: string | null };
  readonly protocol?: { readonly before?: string | null; readonly after?: string | null };
  readonly extensionPoints?: { readonly before?: string | null; readonly after?: string | null };
}

export interface KitShapeSnapshot {
  readonly functions: ReadonlyMap<string, string>;
  readonly commands: ReadonlyMap<string, string>;
}

export interface ProtocolShapeSnapshot {
  readonly version: string | null;
  readonly named: ReadonlyMap<string, string>;
  readonly served: ReadonlySet<string>;
  readonly read: ReadonlySet<string>;
  readonly retired: ReadonlySet<string>;
}

export interface ExtensionPointEntry {
  readonly version: number;
  readonly label: string;
}

export interface ExtensionPointsShapeSnapshot {
  readonly contractVersion: string | null;
  readonly points: ReadonlyMap<string, ExtensionPointEntry>;
}

const KIT_SECTIONS = {
  functions: "## Kit functions (name :: signature)",
  commands: "## Edit commands (type (from))",
} as const;

const PROTOCOL_SECTIONS = {
  named: "## Named features (PROTOCOL_FEATURES, key = wire value)",
  served: "## Advertised by a model server of this release (serverProtocol())",
  read: "## Read by a client of this release (clientProtocol())",
  retired: "## Retired (RETIRED_SERVER_FEATURES)",
} as const;

const EXTENSION_POINT_SECTIONS = {
  points: "## Extension points (id @ v<version> :: label)",
} as const;

const asciiCompare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareEntries(a: ShapeChangeEntry, b: ShapeChangeEntry): number {
  return asciiCompare(a.kind, b.kind) || asciiCompare(a.id, b.id);
}

function linesOf(text: string | null | undefined): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

function majorVersionOf(semver: string): number | null {
  const match = /^(\d+)\.\d+\.\d+/.exec(semver.trim());
  return match?.[1] !== undefined ? Number(match[1]) : null;
}

/** Parse `packages/bim-script/__tests__/golden/kit-shape.txt`. */
export function parseKitShape(text: string | null | undefined): KitShapeSnapshot {
  const functions = new Map<string, string>();
  const commands = new Map<string, string>();
  let section = "";

  for (const raw of linesOf(text)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("## ")) {
      section = line;
      continue;
    }
    if (line.startsWith("#")) continue;
    if (section === KIT_SECTIONS.functions) {
      const sep = line.indexOf(" :: ");
      if (sep === -1) {
        throw new Error(`Invalid kit function line in kit-shape.txt: "${line}"`);
      }
      const name = line.slice(0, sep).trim();
      const signature = line.slice(sep + 4).trim();
      functions.set(name, signature);
    } else if (section === KIT_SECTIONS.commands) {
      const match = /^(.+?)\s+\(([^()]+)\)$/.exec(line);
      if (match?.[1] !== undefined && match[2] !== undefined) {
        commands.set(match[1].trim(), match[2].trim());
      } else {
        commands.set(line, "");
      }
    }
  }

  return { functions, commands };
}

/** Parse `packages/bim-sync/__tests__/golden/protocol-shape.txt`. */
export function parseProtocolShape(text: string | null | undefined): ProtocolShapeSnapshot {
  let version: string | null = null;
  const named = new Map<string, string>();
  const served = new Set<string>();
  const read = new Set<string>();
  const retired = new Set<string>();
  let section = "";

  for (const raw of linesOf(text)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("## ")) {
      section = line;
      continue;
    }
    if (line.startsWith("#")) continue;
    if (!section) {
      const match = /^PROTOCOL_VERSION\s*=\s*(.+)$/.exec(line);
      if (match?.[1] !== undefined) {
        version = match[1].trim();
      }
      continue;
    }
    if (section === PROTOCOL_SECTIONS.named) {
      const sep = line.indexOf(" = ");
      if (sep === -1) {
        throw new Error(`Invalid named feature line in protocol-shape.txt: "${line}"`);
      }
      named.set(line.slice(0, sep).trim(), line.slice(sep + 3).trim());
    } else if (section === PROTOCOL_SECTIONS.served) {
      served.add(line);
    } else if (section === PROTOCOL_SECTIONS.read) {
      read.add(line);
    } else if (section === PROTOCOL_SECTIONS.retired) {
      retired.add(line);
    }
  }

  return { version, named, served, read, retired };
}

/** Parse `packages/bim-pack/__tests__/golden/extension-points-shape.txt`. */
export function parseExtensionPointsShape(text: string | null | undefined): ExtensionPointsShapeSnapshot {
  let contractVersion: string | null = null;
  const points = new Map<string, ExtensionPointEntry>();
  let section = "";

  for (const raw of linesOf(text)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("## ")) {
      section = line;
      continue;
    }
    if (line.startsWith("#")) continue;
    if (!section) {
      const match = /^PACK_CONTRACT_VERSION\s*=\s*(.+)$/.exec(line);
      if (match?.[1] !== undefined) {
        contractVersion = match[1].trim();
      }
      continue;
    }
    if (section === EXTENSION_POINT_SECTIONS.points) {
      const match = /^([^\s@]+)\s+@\s+v(\d+)\s+::\s+(.+)$/.exec(line);
      if (!match?.[1] || !match[2] || !match[3]) {
        throw new Error(`Invalid extension point line in extension-points-shape.txt: "${line}"`);
      }
      points.set(match[1], { version: Number(match[2]), label: match[3].trim() });
    }
  }

  return { contractVersion, points };
}

function finalizeDiff(
  added: ShapeChangeEntry[],
  changed: ShapeChangeEntry[],
  removed: ShapeChangeEntry[],
): SurfaceDiff {
  return {
    added: [...added].sort(compareEntries),
    changed: [...changed].sort(compareEntries),
    removed: [...removed].sort(compareEntries),
  };
}

/** Diff two `kit-shape.txt` snapshots. */
export function diffKitShape(
  beforeText: string | null | undefined,
  afterText: string | null | undefined,
): SurfaceDiff {
  const before = parseKitShape(beforeText);
  const after = parseKitShape(afterText);
  const added: ShapeChangeEntry[] = [];
  const changed: ShapeChangeEntry[] = [];
  const removed: ShapeChangeEntry[] = [];

  for (const [name, afterSig] of after.functions) {
    const beforeSig = before.functions.get(name);
    if (beforeSig === undefined) {
      added.push({ kind: "kit function", id: name, after: afterSig, breaking: false, impact: "compatible" });
    } else if (beforeSig !== afterSig) {
      changed.push({
        kind: "kit function",
        id: name,
        before: beforeSig,
        after: afterSig,
        breaking: true,
        impact: "potential_breaking",
      });
    }
  }
  for (const [name, beforeSig] of before.functions) {
    if (!after.functions.has(name)) {
      removed.push({ kind: "kit function", id: name, before: beforeSig, breaking: true, impact: "breaking" });
    }
  }

  for (const [cmd, afterFrom] of after.commands) {
    const beforeFrom = before.commands.get(cmd);
    if (beforeFrom === undefined) {
      added.push({ kind: "edit command", id: cmd, after: afterFrom || undefined, breaking: false, impact: "compatible" });
    } else if (beforeFrom !== afterFrom) {
      changed.push({
        kind: "edit command",
        id: cmd,
        before: beforeFrom,
        after: afterFrom,
        breaking: true,
        impact: "potential_breaking",
      });
    }
  }
  for (const [cmd, beforeFrom] of before.commands) {
    if (!after.commands.has(cmd)) {
      removed.push({ kind: "edit command", id: cmd, before: beforeFrom || undefined, breaking: true, impact: "breaking" });
    }
  }

  return finalizeDiff(added, changed, removed);
}

/** Diff two `protocol-shape.txt` snapshots. */
export function diffProtocolShape(
  beforeText: string | null | undefined,
  afterText: string | null | undefined,
): SurfaceDiff {
  const before = parseProtocolShape(beforeText);
  const after = parseProtocolShape(afterText);
  const added: ShapeChangeEntry[] = [];
  const changed: ShapeChangeEntry[] = [];
  const removed: ShapeChangeEntry[] = [];

  if (before.version === null && after.version !== null) {
    added.push({ kind: "protocol version", id: "PROTOCOL_VERSION", after: after.version, breaking: false, impact: "compatible" });
  } else if (before.version !== null && after.version === null) {
    removed.push({ kind: "protocol version", id: "PROTOCOL_VERSION", before: before.version, breaking: true, impact: "breaking" });
  } else if (before.version !== null && after.version !== null && before.version !== after.version) {
    changed.push({
      kind: "protocol version",
      id: "PROTOCOL_VERSION",
      before: before.version,
      after: after.version,
      breaking: true,
      impact: "breaking",
    });
  }

  for (const [key, afterWire] of after.named) {
    const beforeWire = before.named.get(key);
    if (beforeWire === undefined) {
      added.push({ kind: "named feature", id: key, after: afterWire, breaking: false, impact: "compatible" });
    } else if (beforeWire !== afterWire) {
      changed.push({
        kind: "named feature",
        id: key,
        before: beforeWire,
        after: afterWire,
        breaking: true,
        impact: "breaking",
      });
    }
  }
  for (const [key, beforeWire] of before.named) {
    if (!after.named.has(key)) {
      removed.push({
        kind: "named feature",
        id: key,
        before: beforeWire,
        breaking: true,
        impact: "breaking",
        note: after.retired.has(beforeWire) ? "retired in RETIRED_SERVER_FEATURES" : undefined,
      });
    }
  }

  for (const feature of after.served) {
    if (!before.served.has(feature)) {
      added.push({ kind: "server feature", id: feature, breaking: false, impact: "compatible" });
    }
  }
  for (const feature of before.served) {
    if (!after.served.has(feature)) {
      removed.push({
        kind: "server feature",
        id: feature,
        breaking: true,
        impact: "breaking",
        note: after.retired.has(feature) ? "retired in RETIRED_SERVER_FEATURES" : undefined,
      });
    }
  }

  for (const feature of after.read) {
    if (!before.read.has(feature)) {
      added.push({ kind: "client feature", id: feature, breaking: false, impact: "compatible" });
    }
  }
  for (const feature of before.read) {
    if (!after.read.has(feature)) {
      removed.push({ kind: "client feature", id: feature, breaking: true, impact: "breaking" });
    }
  }

  for (const feature of after.retired) {
    if (!before.retired.has(feature)) {
      added.push({ kind: "retired feature", id: feature, breaking: false, impact: "compatible" });
    }
  }
  for (const feature of before.retired) {
    if (!after.retired.has(feature)) {
      removed.push({ kind: "retired feature", id: feature, breaking: true, impact: "potential_breaking" });
    }
  }

  return finalizeDiff(added, changed, removed);
}

function formatPointValue(entry: ExtensionPointEntry): string {
  return `v${entry.version} (${entry.label})`;
}

/** Diff two `extension-points-shape.txt` snapshots. */
export function diffExtensionPointsShape(
  beforeText: string | null | undefined,
  afterText: string | null | undefined,
): SurfaceDiff {
  const before = parseExtensionPointsShape(beforeText);
  const after = parseExtensionPointsShape(afterText);
  const added: ShapeChangeEntry[] = [];
  const changed: ShapeChangeEntry[] = [];
  const removed: ShapeChangeEntry[] = [];

  if (before.contractVersion === null && after.contractVersion !== null) {
    added.push({
      kind: "contract version",
      id: "PACK_CONTRACT_VERSION",
      after: after.contractVersion,
      breaking: false,
      impact: "compatible",
    });
  } else if (before.contractVersion !== null && after.contractVersion === null) {
    removed.push({
      kind: "contract version",
      id: "PACK_CONTRACT_VERSION",
      before: before.contractVersion,
      breaking: true,
      impact: "breaking",
    });
  } else if (
    before.contractVersion !== null &&
    after.contractVersion !== null &&
    before.contractVersion !== after.contractVersion
  ) {
    const beforeMajor = majorVersionOf(before.contractVersion);
    const afterMajor = majorVersionOf(after.contractVersion);
    const isMajorBump = beforeMajor !== null && afterMajor !== null && beforeMajor !== afterMajor;
    changed.push({
      kind: "contract version",
      id: "PACK_CONTRACT_VERSION",
      before: before.contractVersion,
      after: after.contractVersion,
      breaking: isMajorBump,
      impact: isMajorBump ? "breaking" : "compatible",
    });
  }

  for (const [id, afterPoint] of after.points) {
    const beforePoint = before.points.get(id);
    if (beforePoint === undefined) {
      added.push({
        kind: "extension point",
        id,
        after: formatPointValue(afterPoint),
        breaking: false,
        impact: "compatible",
      });
    } else if (beforePoint.version !== afterPoint.version) {
      changed.push({
        kind: "extension point",
        id,
        before: formatPointValue(beforePoint),
        after: formatPointValue(afterPoint),
        breaking: true,
        impact: "breaking",
      });
    } else if (beforePoint.label !== afterPoint.label) {
      changed.push({
        kind: "extension point",
        id,
        before: formatPointValue(beforePoint),
        after: formatPointValue(afterPoint),
        breaking: false,
        impact: "compatible",
      });
    }
  }
  for (const [id, beforePoint] of before.points) {
    if (!after.points.has(id)) {
      removed.push({
        kind: "extension point",
        id,
        before: formatPointValue(beforePoint),
        breaking: true,
        impact: "breaking",
      });
    }
  }

  return finalizeDiff(added, changed, removed);
}

/** Diff all three public-shape snapshots at once. */
export function diffPublicShapes(inputs: SnapshotInputs): PublicShapeDiff {
  return {
    kit: diffKitShape(inputs.kit?.before, inputs.kit?.after),
    protocol: diffProtocolShape(inputs.protocol?.before, inputs.protocol?.after),
    extensionPoints: diffExtensionPointsShape(inputs.extensionPoints?.before, inputs.extensionPoints?.after),
  };
}

export function isSurfaceEmpty(diff: SurfaceDiff): boolean {
  return diff.added.length === 0 && diff.changed.length === 0 && diff.removed.length === 0;
}

export function hasPublicShapeChanges(diff: PublicShapeDiff): boolean {
  return !isSurfaceEmpty(diff.kit) || !isSurfaceEmpty(diff.protocol) || !isSurfaceEmpty(diff.extensionPoints);
}

function impactPrefix(entry: ShapeChangeEntry): string {
  if (entry.impact === "breaking") return "**[breaking]** ";
  if (entry.impact === "potential_breaking") return "**[potential breaking change]** ";
  return "";
}

function formatEntryBullet(entry: ShapeChangeEntry): string {
  const prefix = impactPrefix(entry);
  const note = entry.note ? ` (${entry.note})` : "";
  if (entry.before !== undefined && entry.after !== undefined) {
    return `- ${prefix}\`${entry.kind}\` \`${entry.id}\`: \`${entry.before}\` -> \`${entry.after}\`${note}`;
  }
  if (entry.after !== undefined) {
    return `- ${prefix}\`${entry.kind}\` \`${entry.id}\`: \`${entry.after}\`${note}`;
  }
  if (entry.before !== undefined) {
    return `- ${prefix}\`${entry.kind}\` \`${entry.id}\`: \`${entry.before}\`${note}`;
  }
  return `- ${prefix}\`${entry.kind}\` \`${entry.id}\`${note}`;
}

function renderSurfaceSection(title: string, diff: SurfaceDiff): string[] {
  if (isSurfaceEmpty(diff)) return [];
  const lines: string[] = [`#### ${title}`];
  const groups: readonly { readonly heading: string; readonly items: readonly ShapeChangeEntry[] }[] = [
    { heading: "Added", items: diff.added },
    { heading: "Changed", items: diff.changed },
    { heading: "Removed", items: diff.removed },
  ];
  for (const group of groups) {
    if (group.items.length === 0) continue;
    lines.push("", `**${group.heading}**`);
    for (const item of group.items) {
      lines.push(formatEntryBullet(item));
    }
  }
  return lines;
}

/** Render a deterministic Markdown changelog section for all public-shape diffs. */
export function formatPublicShapeChangelog(diff: PublicShapeDiff): string {
  if (!hasPublicShapeChanges(diff)) {
    return ["### Public surface changes", "", "No public surface changes.", ""].join("\n");
  }

  const sections: string[][] = [
    renderSurfaceSection("Script Kit", diff.kit),
    renderSurfaceSection("Sync Protocol", diff.protocol),
    renderSurfaceSection("Pack Extension Points", diff.extensionPoints),
  ].filter((section) => section.length > 0);

  const lines: string[] = ["### Public surface changes"];
  for (const section of sections) {
    lines.push("", ...section);
  }
  lines.push("");
  return lines.join("\n");
}

function runGit(args: readonly string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Read a snapshot blob from a git ref, returning `null` if the file did not exist at that ref. */
export function readGitSnapshot(ref: string, repoRelativePath: string, cwd = process.cwd()): string | null {
  const normalizedPath = repoRelativePath.split(path.sep).join("/");
  runGit(["rev-parse", "--verify", `${ref}^{commit}`], cwd);
  const listed = runGit(["ls-tree", "--name-only", ref, "--", normalizedPath], cwd).trim();
  if (!listed) return null;
  return runGit(["cat-file", "blob", `${ref}:${normalizedPath}`], cwd);
}

/** Diff all three committed public-shape snapshots between two git refs. */
export function diffGitRefs(baseRef: string, headRef: string, cwd = process.cwd()): PublicShapeDiff {
  return diffPublicShapes({
    kit: {
      before: readGitSnapshot(baseRef, SNAPSHOT_PATHS.kit, cwd),
      after: readGitSnapshot(headRef, SNAPSHOT_PATHS.kit, cwd),
    },
    protocol: {
      before: readGitSnapshot(baseRef, SNAPSHOT_PATHS.protocol, cwd),
      after: readGitSnapshot(headRef, SNAPSHOT_PATHS.protocol, cwd),
    },
    extensionPoints: {
      before: readGitSnapshot(baseRef, SNAPSHOT_PATHS.extensionPoints, cwd),
      after: readGitSnapshot(headRef, SNAPSHOT_PATHS.extensionPoints, cwd),
    },
  });
}

export interface CliArgs {
  readonly base: string;
  readonly head: string;
  readonly cwd: string;
}

export function parseCliArgs(argv: readonly string[], defaultCwd = process.cwd()): CliArgs {
  let base: string | undefined;
  let head = "HEAD";
  let cwd = defaultCwd;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base") {
      base = argv[++i];
    } else if (arg?.startsWith("--base=")) {
      base = arg.slice("--base=".length);
    } else if (arg === "--head") {
      head = argv[++i] ?? "";
    } else if (arg?.startsWith("--head=")) {
      head = arg.slice("--head=".length);
    } else if (arg === "--cwd") {
      cwd = argv[++i] ?? "";
    } else if (arg?.startsWith("--cwd=")) {
      cwd = arg.slice("--cwd=".length);
    } else if (arg === "--help" || arg === "-h") {
      throw new Error(
        "Usage: node --import tsx tools/release/public-shape-changelog.ts --base <ref> [--head <ref>] [--cwd <dir>]",
      );
    } else {
      throw new Error(`Unknown argument: ${arg ?? ""}`);
    }
  }

  if (!base?.trim()) {
    throw new Error(
      "Missing required --base <ref>. Usage: node --import tsx tools/release/public-shape-changelog.ts --base <ref> [--head <ref>] [--cwd <dir>]",
    );
  }
  if (!head.trim()) {
    throw new Error("Missing value for --head.");
  }
  if (!cwd.trim()) {
    throw new Error("Missing value for --cwd.");
  }

  return { base: base.trim(), head: head.trim(), cwd: path.resolve(cwd) };
}

export function runCli(
  argv: readonly string[],
  io: {
    readonly stdout?: (text: string) => void;
    readonly stderr?: (text: string) => void;
    readonly defaultCwd?: string;
  } = {},
): number {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text));
  try {
    const { base, head, cwd } = parseCliArgs(argv, io.defaultCwd);
    const diff = diffGitRefs(base, head, cwd);
    stdout(formatPublicShapeChangelog(diff));
    return 0;
  } catch (err) {
    stderr(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

if (typeof require !== "undefined" && require.main === module) {
  process.exitCode = runCli(process.argv.slice(2));
}
