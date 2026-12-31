/**
 * @jest-environment node
 *
 * Tests for tools/release/public-shape-changelog.ts: parsing and diffing all
 * three committed public-shape snapshots (script kit, sync protocol, pack
 * extension points), Markdown rendering, and the git-ref CLI entrypoint.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  SNAPSHOT_PATHS,
  diffExtensionPointsShape,
  diffGitRefs,
  diffKitShape,
  diffProtocolShape,
  diffPublicShapes,
  formatPublicShapeChangelog,
  hasPublicShapeChanges,
  parseCliArgs,
  parseExtensionPointsShape,
  parseKitShape,
  parseProtocolShape,
  runCli,
} from "../public-shape-changelog";

const GIT_ENV = {
  PATH: process.env.PATH ?? "",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

const KIT_BEFORE = [
  "# Script kit public shape.",
  "",
  "## Kit functions (name :: signature)",
  "acoustics.decay :: decay(csv: string): OctaveDecay[]",
  "acoustics.oldFn :: oldFn(): void",
  "parts.place :: place(ctx: ScriptContext): void",
  "",
  "## Edit commands (type (from))",
  "add_wall (kernel)",
  "legacy_cmd (add-on)",
  "move_node (add-on)",
  "",
].join("\n");

const KIT_AFTER = [
  "# Script kit public shape.",
  "",
  "## Kit functions (name :: signature)",
  "acoustics.decay :: decay(csv: string, opts?: DecayOpts): OctaveDecay[]",
  "parts.place :: place(ctx: ScriptContext): void",
  "zebra.measure :: measure(ctx: ScriptContext): number",
  "",
  "## Edit commands (type (from))",
  "add_planter (add-on)",
  "add_wall (kernel)",
  "move_node (kernel)",
  "",
].join("\n");

const PROTOCOL_BEFORE = [
  "# Sync protocol public shape.",
  "",
  "PROTOCOL_VERSION = 2",
  "",
  "## Named features (PROTOCOL_FEATURES, key = wire value)",
  "alphaOne = alpha:one",
  "betaTwo = beta:two",
  "gammaOld = gamma:old",
  "",
  "## Advertised by a model server of this release (serverProtocol())",
  "alpha:one",
  "beta:two",
  "gamma:old",
  "",
  "## Read by a client of this release (clientProtocol())",
  "alpha:one",
  "beta:two",
  "",
  "## Retired (RETIRED_SERVER_FEATURES)",
  "",
].join("\n");

const PROTOCOL_AFTER = [
  "# Sync protocol public shape.",
  "",
  "PROTOCOL_VERSION = 3",
  "",
  "## Named features (PROTOCOL_FEATURES, key = wire value)",
  "alphaOne = alpha:one",
  "betaTwo = beta:two_v2",
  "deltaNew = delta:new",
  "",
  "## Advertised by a model server of this release (serverProtocol())",
  "alpha:one",
  "delta:new",
  "",
  "## Read by a client of this release (clientProtocol())",
  "alpha:one",
  "delta:new",
  "",
  "## Retired (RETIRED_SERVER_FEATURES)",
  "gamma:old",
  "",
].join("\n");

const EXT_POINTS_BEFORE = [
  "# Pack extension points public shape.",
  "",
  "PACK_CONTRACT_VERSION = 1.47.0",
  "",
  "## Extension points (id @ v<version> :: label)",
  "calc.calc @ v1 :: Calculations",
  "kernel.class @ v1 :: Element classes",
  "kernel.old_point @ v1 :: Legacy hook",
  "kernel.service @ v1 :: Services",
  "",
].join("\n");

const EXT_POINTS_AFTER = [
  "# Pack extension points public shape.",
  "",
  "PACK_CONTRACT_VERSION = 1.48.0",
  "",
  "## Extension points (id @ v<version> :: label)",
  "calc.calc @ v1 :: Calculations",
  "kernel.class @ v2 :: Element classes",
  "kernel.new_point @ v1 :: New hook",
  "kernel.service @ v1 :: Building services",
  "",
].join("\n");

describe("public-shape-changelog parsers and differs", () => {
  it("parses and diffs script kit additions, signature changes and removals", () => {
    const parsed = parseKitShape(KIT_BEFORE);
    expect(parsed.functions.get("acoustics.decay")).toBe("decay(csv: string): OctaveDecay[]");
    expect(parsed.commands.get("add_wall")).toBe("kernel");

    const diff = diffKitShape(KIT_BEFORE, KIT_AFTER);
    expect(diff.added).toEqual([
      { kind: "edit command", id: "add_planter", after: "add-on", breaking: false, impact: "compatible" },
      { kind: "kit function", id: "zebra.measure", after: "measure(ctx: ScriptContext): number", breaking: false, impact: "compatible" },
    ]);
    expect(diff.changed).toEqual([
      { kind: "edit command", id: "move_node", before: "add-on", after: "kernel", breaking: true, impact: "potential_breaking" },
      {
        kind: "kit function",
        id: "acoustics.decay",
        before: "decay(csv: string): OctaveDecay[]",
        after: "decay(csv: string, opts?: DecayOpts): OctaveDecay[]",
        breaking: true,
        impact: "potential_breaking",
      },
    ]);
    expect(diff.removed).toEqual([
      { kind: "edit command", id: "legacy_cmd", before: "add-on", breaking: true, impact: "breaking" },
      { kind: "kit function", id: "acoustics.oldFn", before: "oldFn(): void", breaking: true, impact: "breaking" },
    ]);
  });

  it("parses and diffs sync protocol versions, features and retirements", () => {
    const parsed = parseProtocolShape(PROTOCOL_BEFORE);
    expect(parsed.version).toBe("2");
    expect(parsed.named.get("betaTwo")).toBe("beta:two");
    expect(parsed.served.has("gamma:old")).toBe(true);

    const diff = diffProtocolShape(PROTOCOL_BEFORE, PROTOCOL_AFTER);
    expect(diff.added).toEqual([
      { kind: "client feature", id: "delta:new", breaking: false, impact: "compatible" },
      { kind: "named feature", id: "deltaNew", after: "delta:new", breaking: false, impact: "compatible" },
      { kind: "retired feature", id: "gamma:old", breaking: false, impact: "compatible" },
      { kind: "server feature", id: "delta:new", breaking: false, impact: "compatible" },
    ]);
    expect(diff.changed).toEqual([
      { kind: "named feature", id: "betaTwo", before: "beta:two", after: "beta:two_v2", breaking: true, impact: "breaking" },
      { kind: "protocol version", id: "PROTOCOL_VERSION", before: "2", after: "3", breaking: true, impact: "breaking" },
    ]);
    expect(diff.removed).toEqual([
      { kind: "client feature", id: "beta:two", breaking: true, impact: "breaking" },
      { kind: "named feature", id: "gammaOld", before: "gamma:old", breaking: true, impact: "breaking", note: "retired in RETIRED_SERVER_FEATURES" },
      { kind: "server feature", id: "beta:two", breaking: true, impact: "breaking", note: undefined },
      { kind: "server feature", id: "gamma:old", breaking: true, impact: "breaking", note: "retired in RETIRED_SERVER_FEATURES" },
    ]);
  });

  it("parses and diffs pack extension points, distinguishing version bumps from label edits", () => {
    const parsed = parseExtensionPointsShape(EXT_POINTS_BEFORE);
    expect(parsed.contractVersion).toBe("1.47.0");
    expect(parsed.points.get("kernel.class")).toEqual({ version: 1, label: "Element classes" });

    const diff = diffExtensionPointsShape(EXT_POINTS_BEFORE, EXT_POINTS_AFTER);
    expect(diff.added).toEqual([
      { kind: "extension point", id: "kernel.new_point", after: "v1 (New hook)", breaking: false, impact: "compatible" },
    ]);
    expect(diff.changed).toEqual([
      { kind: "contract version", id: "PACK_CONTRACT_VERSION", before: "1.47.0", after: "1.48.0", breaking: false, impact: "compatible" },
      { kind: "extension point", id: "kernel.class", before: "v1 (Element classes)", after: "v2 (Element classes)", breaking: true, impact: "breaking" },
      { kind: "extension point", id: "kernel.service", before: "v1 (Services)", after: "v1 (Building services)", breaking: false, impact: "compatible" },
    ]);
    expect(diff.removed).toEqual([
      { kind: "extension point", id: "kernel.old_point", before: "v1 (Legacy hook)", breaking: true, impact: "breaking" },
    ]);

    const majorBump = diffExtensionPointsShape(
      "PACK_CONTRACT_VERSION = 1.47.0\n",
      "PACK_CONTRACT_VERSION = 2.0.0\n",
    );
    expect(majorBump.changed).toEqual([
      { kind: "contract version", id: "PACK_CONTRACT_VERSION", before: "1.47.0", after: "2.0.0", breaking: true, impact: "breaking" },
    ]);
  });

  it("returns empty diffs and renders 'No public surface changes.' when snapshots are unchanged", () => {
    const diff = diffPublicShapes({
      kit: { before: KIT_BEFORE, after: KIT_BEFORE.replace(/\n/g, "\r\n") },
      protocol: { before: PROTOCOL_BEFORE, after: PROTOCOL_BEFORE },
      extensionPoints: { before: EXT_POINTS_BEFORE, after: EXT_POINTS_BEFORE },
    });
    expect(hasPublicShapeChanges(diff)).toBe(false);
    expect(formatPublicShapeChangelog(diff)).toBe("### Public surface changes\n\nNo public surface changes.\n");
  });

  it("renders a deterministic Markdown changelog with explicit breaking markers", () => {
    const diff = diffPublicShapes({
      kit: { before: KIT_BEFORE, after: KIT_AFTER },
      protocol: { before: PROTOCOL_BEFORE, after: PROTOCOL_AFTER },
      extensionPoints: { before: EXT_POINTS_BEFORE, after: EXT_POINTS_AFTER },
    });
    expect(hasPublicShapeChanges(diff)).toBe(true);
    const md = formatPublicShapeChangelog(diff);

    expect(md).toBe([
      "### Public surface changes",
      "",
      "#### Script Kit",
      "",
      "**Added**",
      "- `edit command` `add_planter`: `add-on`",
      "- `kit function` `zebra.measure`: `measure(ctx: ScriptContext): number`",
      "",
      "**Changed**",
      "- **[potential breaking change]** `edit command` `move_node`: `add-on` -> `kernel`",
      "- **[potential breaking change]** `kit function` `acoustics.decay`: `decay(csv: string): OctaveDecay[]` -> `decay(csv: string, opts?: DecayOpts): OctaveDecay[]`",
      "",
      "**Removed**",
      "- **[breaking]** `edit command` `legacy_cmd`: `add-on`",
      "- **[breaking]** `kit function` `acoustics.oldFn`: `oldFn(): void`",
      "",
      "#### Sync Protocol",
      "",
      "**Added**",
      "- `client feature` `delta:new`",
      "- `named feature` `deltaNew`: `delta:new`",
      "- `retired feature` `gamma:old`",
      "- `server feature` `delta:new`",
      "",
      "**Changed**",
      "- **[breaking]** `named feature` `betaTwo`: `beta:two` -> `beta:two_v2`",
      "- **[breaking]** `protocol version` `PROTOCOL_VERSION`: `2` -> `3`",
      "",
      "**Removed**",
      "- **[breaking]** `client feature` `beta:two`",
      "- **[breaking]** `named feature` `gammaOld`: `gamma:old` (retired in RETIRED_SERVER_FEATURES)",
      "- **[breaking]** `server feature` `beta:two`",
      "- **[breaking]** `server feature` `gamma:old` (retired in RETIRED_SERVER_FEATURES)",
      "",
      "#### Pack Extension Points",
      "",
      "**Added**",
      "- `extension point` `kernel.new_point`: `v1 (New hook)`",
      "",
      "**Changed**",
      "- `contract version` `PACK_CONTRACT_VERSION`: `1.47.0` -> `1.48.0`",
      "- **[breaking]** `extension point` `kernel.class`: `v1 (Element classes)` -> `v2 (Element classes)`",
      "- `extension point` `kernel.service`: `v1 (Services)` -> `v1 (Building services)`",
      "",
      "**Removed**",
      "- **[breaking]** `extension point` `kernel.old_point`: `v1 (Legacy hook)`",
      "",
    ].join("\n"));
  });

  it("omits unchanged subsections from Markdown output", () => {
    const diff = diffPublicShapes({
      kit: { before: KIT_BEFORE, after: KIT_BEFORE },
      protocol: { before: PROTOCOL_BEFORE, after: PROTOCOL_BEFORE },
      extensionPoints: { before: EXT_POINTS_BEFORE, after: EXT_POINTS_AFTER },
    });
    const md = formatPublicShapeChangelog(diff);
    expect(md).not.toContain("#### Script Kit");
    expect(md).not.toContain("#### Sync Protocol");
    expect(md).toContain("#### Pack Extension Points");
  });

  it("sorts output deterministically regardless of input line order", () => {
    const unorderedAfter = [
      "## Extension points (id @ v<version> :: label)",
      "units.unit_kind @ v1 :: Quantity kinds",
      "calc.calc @ v1 :: Calculations",
      "kernel.class @ v1 :: Element classes",
      "",
    ].join("\n");
    const diff = diffExtensionPointsShape("", unorderedAfter);
    expect(diff.added.map((e) => e.id)).toEqual(["calc.calc", "kernel.class", "units.unit_kind"]);
  });

  it("rejects malformed lines in non-empty sections", () => {
    expect(() => parseKitShape("## Kit functions (name :: signature)\nmissing_separator\n")).toThrow(/Invalid kit function line/);
    expect(() => parseProtocolShape("## Named features (PROTOCOL_FEATURES, key = wire value)\nbad_line\n")).toThrow(/Invalid named feature line/);
    expect(() => parseExtensionPointsShape("## Extension points (id @ v<version> :: label)\nbad_point\n")).toThrow(/Invalid extension point line/);
  });

  it("parses all three committed golden snapshots cleanly with zero self-diff", () => {
    const repoRoot = path.resolve(__dirname, "../../..");
    const kitText = readFileSync(path.join(repoRoot, SNAPSHOT_PATHS.kit), "utf8");
    const protocolText = readFileSync(path.join(repoRoot, SNAPSHOT_PATHS.protocol), "utf8");
    const extensionPointsText = readFileSync(path.join(repoRoot, SNAPSHOT_PATHS.extensionPoints), "utf8");

    const kit = parseKitShape(kitText);
    const protocol = parseProtocolShape(protocolText);
    const extensionPoints = parseExtensionPointsShape(extensionPointsText);

    expect(kit.functions.size).toBeGreaterThan(50);
    expect(kit.commands.size).toBeGreaterThan(50);
    expect(protocol.version).not.toBeNull();
    expect(protocol.named.size).toBeGreaterThan(50);
    expect(protocol.served.size).toBeGreaterThan(50);
    expect(protocol.read.size).toBeGreaterThan(50);
    expect(extensionPoints.contractVersion).not.toBeNull();
    expect(extensionPoints.points.size).toBeGreaterThan(50);

    const selfDiff = diffPublicShapes({
      kit: { before: kitText, after: kitText },
      protocol: { before: protocolText, after: protocolText },
      extensionPoints: { before: extensionPointsText, after: extensionPointsText },
    });
    expect(hasPublicShapeChanges(selfDiff)).toBe(false);
    expect(formatPublicShapeChangelog(selfDiff)).toBe("### Public surface changes\n\nNo public surface changes.\n");
  });
});

describe("public-shape-changelog CLI and git refs", () => {
  let repoDir: string;

  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: repoDir, encoding: "utf8", env: GIT_ENV }).trim();

  const writeSnapshot = (relPath: string, content: string): void => {
    const full = path.join(repoDir, relPath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  };

  beforeEach(() => {
    repoDir = mkdtempSync(path.join(tmpdir(), "public-shape-changelog-"));
    git("init", "-q", "-b", "main");
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  it("parses CLI arguments and rejects missing --base or unknown flags", () => {
    expect(parseCliArgs(["--base", "v0.2.0", "--head", "main"], "/tmp")).toEqual({
      base: "v0.2.0",
      head: "main",
      cwd: path.resolve("/tmp"),
    });
    expect(parseCliArgs(["--base=HEAD~1"], "/tmp").head).toBe("HEAD");
    expect(() => parseCliArgs([], "/tmp")).toThrow(/Missing required --base/);
    expect(() => parseCliArgs(["--base", "HEAD", "--bogus"], "/tmp")).toThrow(/Unknown argument/);
  });

  it("diffs snapshots across git commits including newly introduced snapshot files", () => {
    writeSnapshot(SNAPSHOT_PATHS.kit, KIT_BEFORE);
    writeSnapshot(SNAPSHOT_PATHS.protocol, PROTOCOL_BEFORE);
    git("add", ".");
    git("commit", "-q", "-m", "base snapshots");
    const baseSha = git("rev-parse", "HEAD");

    writeSnapshot(SNAPSHOT_PATHS.kit, KIT_AFTER);
    writeSnapshot(SNAPSHOT_PATHS.extensionPoints, EXT_POINTS_AFTER);
    git("add", ".");
    git("commit", "-q", "-m", "head snapshots");
    const headSha = git("rev-parse", "HEAD");

    const diff = diffGitRefs(baseSha, headSha, repoDir);
    expect(diff.kit.added.map((e) => e.id)).toEqual(["add_planter", "zebra.measure"]);
    expect(diff.protocol.added).toEqual([]);
    expect(diff.extensionPoints.added.map((e) => e.id)).toEqual([
      "PACK_CONTRACT_VERSION",
      "calc.calc",
      "kernel.class",
      "kernel.new_point",
      "kernel.service",
    ]);

    let out = "";
    let err = "";
    const exitCode = runCli(["--base", baseSha, "--head", headSha, "--cwd", repoDir], {
      stdout: (text) => { out += text; },
      stderr: (text) => { err += text; },
    });
    expect(exitCode).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("### Public surface changes");
    expect(out).toContain("#### Script Kit");
    expect(out).not.toContain("#### Sync Protocol");
    expect(out).toContain("#### Pack Extension Points");
  });

  it("returns exit code 1 with an error message for an invalid git ref", () => {
    writeSnapshot(SNAPSHOT_PATHS.kit, KIT_BEFORE);
    git("add", ".");
    git("commit", "-q", "-m", "initial");

    let err = "";
    const exitCode = runCli(["--base", "nonexistent-ref", "--head", "HEAD", "--cwd", repoDir], {
      stdout: () => {},
      stderr: (text) => { err += text; },
    });
    expect(exitCode).toBe(1);
    expect(err.length).toBeGreaterThan(0);
  });
});
