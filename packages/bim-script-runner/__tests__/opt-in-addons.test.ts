/**
 * @jest-environment node
 *
 * The opt-in add-on list (#447): the runner's build reads and checks it, the
 * child carries those add-ons beside the first-party ones, and a run loads
 * and installs only the add-ons its slice pins. Carrying isn't switching on,
 * and it isn't loading either: an unpinned add-on's code never runs.
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FIRST_PARTY_ADDONS, installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, type ModelState } from "@permitzip/bim-kernel";
import { sliceModel, type ModelSlice, type ScriptRunResult } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { buildScriptRunner } from "../src/build";
import { OPT_IN_ADDONS_ENV, OPT_IN_INVENTORY_FILE, checkOptInProbe, optInAddOnNames } from "../src/opt-in";
import { OPT_IN_ANSWER, OPT_IN_READ_ID, addOnPack } from "./fixtures/opt-in-addon";

const REPO_ROOT = resolve(__dirname, "../../..");
const FIXTURES = "./packages/bim-script-runner/__tests__/fixtures";
const FIXTURE = `${FIXTURES}/opt-in-addon.ts`;
const THROWING = `${FIXTURES}/opt-in-addon-throws.ts`;
const THROWING_WORDS = "The throwing test add-on was loaded in the script child";
const LIMITS = { memoryMb: 512, wallMs: 20_000, outputBytes: 2 * 1024 * 1024 };
const PIN = { id: addOnPack.manifest.id, version: addOnPack.manifest.version };

describe("optInAddOnNames", () => {
  it("is empty when the variable is unset or blank", () => {
    expect(optInAddOnNames({})).toEqual([]);
    expect(optInAddOnNames({ [OPT_IN_ADDONS_ENV]: " , ," })).toEqual([]);
  });

  it("trims spaces and drops repeats, keeping the order", () => {
    expect(optInAddOnNames({ [OPT_IN_ADDONS_ENV]: " @acme/bim-pack-garden , bim-pack-fence,@acme/bim-pack-garden " })).toEqual(["@acme/bim-pack-garden", "bim-pack-fence"]);
  });

  it("refuses an entry that isn't a package name, in words", () => {
    expect(() => optInAddOnNames({ [OPT_IN_ADDONS_ENV]: "bim-pack-fence, ../escape" })).toThrow(`${OPT_IN_ADDONS_ENV} lists add-on packages by name, separated by commas. Not a package name: ../escape.`);
  });
});

describe("checkOptInProbe", () => {
  const firstPartyIds = FIRST_PARTY_ADDONS.map((p) => p.manifest.id);
  const good = { package: "@acme/bim-pack-garden", hasPack: true, id: "garden", version: "1.0.0", firstParty: false };

  it("keeps the add-ons in list order", () => {
    expect(checkOptInProbe({ firstPartyIds, entries: [good, { ...good, package: "bim-pack-fence", id: "fence" }] })).toEqual([
      { package: "@acme/bim-pack-garden", id: "garden", version: "1.0.0" },
      { package: "bim-pack-fence", id: "fence", version: "1.0.0" },
    ]);
  });

  it("names every problem at once", () => {
    const first = firstPartyIds[0]!;
    const entries = [good, { package: "a", loadError: "boom" }, { package: "b", hasPack: false }, { ...good, package: "c", firstParty: true, id: "c1" }, { ...good, package: "d", id: first }, { ...good, package: "e" }];
    expect(() => checkOptInProbe({ firstPartyIds, entries })).toThrow(
      `The script machine's opt-in add-on list is wrong: a threw while loading (boom); b has no add-on (its package needs an addOnPack export); c's add-on c1 is first-party, and every host already carries it; d's add-on uses the id ${first}, which a first-party add-on has; e's add-on uses the id garden, as @acme/bim-pack-garden does.`,
    );
  });
});

describe("building with a bad list", () => {
  const out = (): string => join(realpathSync(mkdtempSync(join(tmpdir(), "mutinybim-opt-in-build-"))), "lib");
  const buildWith = (optInAddOns: readonly string[], dir = out()) => buildScriptRunner(dir, REPO_ROOT, { optInAddOns });

  it("fails on an id listed twice, and writes nothing", async () => {
    const dir = out();
    await expect(buildWith([FIXTURE, `${FIXTURES}/opt-in-addon`], dir)).rejects.toThrow(`${FIXTURES}/opt-in-addon's add-on uses the id optintest, as ${FIXTURE} does`);
    expect(existsSync(dir)).toBe(false);
  }, 120_000);

  it("fails on an id a first-party add-on has", async () => {
    await expect(buildWith([`${FIXTURES}/first-party-id-addon.ts`])).rejects.toThrow(`first-party-id-addon.ts's add-on uses the id ${FIRST_PARTY_ADDONS[0]!.manifest.id}, which a first-party add-on has`);
  }, 120_000);

  it("fails on a module with no addOnPack", async () => {
    await expect(buildWith(["./packages/bim-script-runner/src/protocol.ts"])).rejects.toThrow("./packages/bim-script-runner/src/protocol.ts has no add-on (its package needs an addOnPack export)");
  }, 120_000);
});

describe("building with a module that prints while it loads", () => {
  it("still reads its add-on: what a listed module prints can't reach the probe's result", async () => {
    const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "mutinybim-opt-in-build-"))), "lib");
    const built = await buildScriptRunner(dir, REPO_ROOT, { optInAddOns: [`${FIXTURES}/opt-in-addon-logs.ts`] });
    expect(built.optInAddOns.map((a) => a.id)).toEqual(["optinlogs"]);
  }, 120_000);
});

const script = [
  'import { defineScript } from "@permitzip/bim-script";',
  "export default defineScript({",
  '  kind: "layout",',
  "  reads: { levels: true },",
  "  parameters: {},",
  "  run(ctx) {",
  `    const answer = ctx.read(${JSON.stringify(OPT_IN_READ_ID)});`,
  '    ctx.edit({ type: "create_level", levelId: "L2", name: answer.name, elevationMm: 3000 });',
  "  },",
  "});",
  "",
].join("\n");

function oneLevel(): ModelState {
  const empty: ModelState = { modelId: "runner-opt-in", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

const THROWING_PIN = { id: "optinthrows", version: "0.1.0" };

/** The model's slice; `pinned` adds these to the add-ons it pins (the first-party ones are always there). */
function slice(pinned: boolean | readonly { id: string; version: string }[]): ModelSlice {
  const base = sliceModel(oneLevel(), { levels: true });
  const pins = pinned === true ? [PIN] : pinned === false ? [] : pinned;
  return { ...base, addOns: [...(base.addOns ?? []), ...pins] };
}

describe("opt-in add-ons through the runner", () => {
  beforeAll(() => installFirstPartyAddOns());
  const outRoot = realpathSync(mkdtempSync(join(tmpdir(), "mutinybim-opt-in-carrying-")));
  const outDir = join(outRoot, "lib");
  // Carries both fixtures: the good one and the initializer control that throws when the child loads it.
  const carrying = new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: LIMITS, outDir, optInAddOns: [FIXTURE, THROWING] });
  const plain = new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: LIMITS, optInAddOns: [] });
  afterAll(() => {
    carrying.dispose();
    plain.dispose();
    rmSync(outRoot, { recursive: true, force: true });
  });
  const run = (runner: LocalScriptRunner, pinned: Parameters<typeof slice>[0], source = script): Promise<ScriptRunResult> => runner.run({ source, scriptHash: "sha256:runner-opt-in", values: {}, slice: slice(pinned) });
  const levelScript = script.replace(`const answer = ctx.read(${JSON.stringify(OPT_IN_READ_ID)});`, 'const answer = { name: "Plain level" };');

  it("a model that pins the carried add-on reads from it", async () => {
    const result = await run(carrying, true);
    expect(result).toMatchObject({ ok: true, output: { kind: "edits", steps: 1 } });
    const made = result.ok ? (result.output as { batches: { commands: { name: string }[] }[] }).batches[0]?.commands[0]?.name : "";
    expect(made).toBe(OPT_IN_ANSWER);
  }, 120_000);

  it("a model that doesn't pin it doesn't get it, though the runner carries it", async () => {
    const result = await run(carrying, false);
    expect(result).toMatchObject({ ok: false, code: "script_error" });
    expect(!result.ok && result.message).toContain(`No add-on read "${OPT_IN_READ_ID}"`);
  }, 120_000);

  it("writes the inventory of what it carries beside the bundle", async () => {
    await run(carrying, false, levelScript);
    expect(JSON.parse(readFileSync(join(outDir, OPT_IN_INVENTORY_FILE), "utf8"))).toEqual([
      { package: FIXTURE, id: "optintest", version: "0.1.0" },
      { package: THROWING, id: "optinthrows", version: "0.1.0" },
    ]);
  }, 120_000);

  it("an ordinary run that pins neither succeeds: the throwing add-on is never loaded", async () => {
    const result = await run(carrying, false, levelScript);
    expect(result).toMatchObject({ ok: true, output: { kind: "edits", steps: 1 } });
  }, 120_000);

  it("a run that pins only the good add-on succeeds: the throwing one is never loaded", async () => {
    expect(await run(carrying, true)).toMatchObject({ ok: true, output: { kind: "edits", steps: 1 } });
  }, 120_000);

  it("a run that pins the throwing add-on stops, in its words", async () => {
    const result = await run(carrying, [THROWING_PIN], levelScript);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain(`optinthrows 0.1.0 (its package ${THROWING} failed to load: ${THROWING_WORDS})`);
  }, 120_000);

  it("a pinned version the runner doesn't carry is refused without loading the add-on", async () => {
    const result = await run(carrying, [{ id: "optinthrows", version: "0.2.0" }], levelScript);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain("optinthrows 0.2.0 (this script machine carries 0.1.0; it needs the current development image)");
  }, 120_000);

  it("a runner built without the list refuses a model that pins it", async () => {
    const result = await run(plain, true);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain("optintest 0.1.0 (this script machine doesn't carry it)");
  }, 120_000);
});
