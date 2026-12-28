/**
 * @jest-environment node
 *
 * A lookup answers from a catalog written when the runner is built. Its
 * answers must be the live kit's, for whichever add-ons the model uses.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import { COMMAND_POINT, type PackCommandDef } from "@permitzip/bim-kernel";
import { PACK_READ_POINT, withPackSet, type Pack } from "@permitzip/bim-kernel/packs";
import { DISCOVERY_CAPS, type ScriptAddOn } from "@permitzip/bim-script";
import { build } from "esbuild";
import { buildScriptRunner, prebuiltReferencePlugin } from "../src/build";
import { discover } from "../src/discovery";
import { installPinnedAddOns } from "../src/install-add-ons";
import { LOOKUP_MEMORY_MB, SCRIPT_RUNNER_CAPS, childEnv, childNodeArgs } from "../src/protocol";
import { THROWING_WORDS } from "./fixtures/opt-in-addon-throws";
import { addOnPack } from "../../bim-mcp/__tests__/fixtures/discovery-add-on";

const OPT_IN = "./packages/bim-mcp/__tests__/fixtures/discovery-add-on.ts";
const THROWING = "./packages/bim-script-runner/__tests__/fixtures/opt-in-addon-throws.ts";
const FIRST_PARTY: readonly ScriptAddOn[] = FIRST_PARTY_ADDONS.map(({ manifest: { id, version } }) => ({ id, version }));
const PIN: ScriptAddOn = { id: "optintest", version: "0.1.0" };

const dir = realpathSync(mkdtempSync(join(tmpdir(), "lookup-program-")));
let child: string;

beforeAll(async () => {
  ({ child } = await buildScriptRunner(join(dir, "lib"), resolve(__dirname, "../../.."), { optInAddOns: [OPT_IN, THROWING] }));
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function start(input: string, file = child, ...flags: readonly string[]) {
  return spawnSync(process.execPath, [...childNodeArgs({ ...SCRIPT_RUNNER_CAPS, memoryMb: LOOKUP_MEMORY_MB }, file), "--discovery", ...flags], { env: childEnv(), encoding: "utf8", input });
}

function lookUp(query: string, addOns: readonly ScriptAddOn[]): unknown {
  const { stdout } = start(JSON.stringify({ discover: query, offset: 0, addOns }));
  return JSON.parse(stdout.split("\n")[1] ?? "null");
}

/** The live kit's answer, with the add-ons' own code loaded. */
async function live(query: string, addOns: readonly ScriptAddOn[]): Promise<string> {
  const packs = await installPinnedAddOns(addOns, FIRST_PARTY_ADDONS, [{ ...PIN, package: OPT_IN, load: () => Promise.resolve(addOnPack) }]);
  return withPackSet(packs, () => discover(query, 0));
}

/** Each answer's size and checksum: whole answers don't fit on a page. */
const summed = (reads: string) => `kit => {
  const sum = value => { const text = JSON.stringify(value) ?? "none"; let n = 7; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) | 0; return [text.length, n]; };
  return ${reads}.map(sum);
}`;
const QUERIES = [
  summed('[kit.functions, kit.recipes, kit.examples, kit.list("electrical."), ...["e", "type:", "optintest_marker"].map(kit.lines)]'),
  summed('["Connector end types", "Connector system kinds", "lock categories", "electrical.loads", "optintest.answer", "RouteSpec", "create_level", "calc.runCalc"].map(kit.topic)'),
  summed('["duct", "route_run", "optintest", "optintest_edit", "cap_run_end", "lock elments", "panel schedule", "branches.*"].map(q => kit.search(q))'),
];

it.each<[string, readonly ScriptAddOn[]]>([
  ["the first-party add-ons", FIRST_PARTY],
  ["an opt-in add-on too", [...FIRST_PARTY, PIN]],
])("answers as the live kit does with %s", async (_, addOns) => {
  for (const query of QUERIES) expect(lookUp(query, addOns)).toEqual({ ok: true, output: await live(query, addOns) });
}, 120_000);

it("keeps the current catalog readable while two builders with different add-ons share its folder, then serves one of them whole", async () => {
  const output = join(dir, "lib");
  const root = resolve(__dirname, "../../..");
  const query = 'kit => kit.lines("optintest_marker").length';
  const rebuilding = buildScriptRunner(output, root, { optInAddOns: [OPT_IN, THROWING] });
  const stages = () => readdirSync(output).filter((name) => name.startsWith(".script-runner-build-"));
  let competing: Promise<unknown> = Promise.resolve();
  try {
    // Wait until the private child has actually been written.
    for (let i = 0; i < 3000 && !stages().some((stage) => existsSync(join(output, stage, "script-child.cjs.bundle"))); i++) await delay(20);
    expect(stages()).toHaveLength(1);
    competing = buildScriptRunner(output, root, { optInAddOns: [] });
    expect(lookUp(query, [...FIRST_PARTY, PIN])).toMatchObject({ output: JSON.stringify({ result: 1 }) });
  } finally {
    await Promise.all([rebuilding, competing]);
  }
  expect(stages()).toEqual([]);
  // Either may finish last. The catalog has the add-on only if that build carries it.
  const carried = readFileSync(join(output, "opt-in-addons.json"), "utf8").includes(`"${PIN.id}"`);
  expect(lookUp(query, [...FIRST_PARTY, PIN])).toMatchObject(carried ? { output: JSON.stringify({ result: 1 }) } : { ok: false, message: expect.stringContaining("doesn't carry it") });
  await buildScriptRunner(output, root, { optInAddOns: [OPT_IN, THROWING] });
}, 240_000);

it("knows only the reads and commands of the add-ons the model uses", () => {
  const firstAt = (pack: Pack, pointId: string, isOwn: (row: unknown) => boolean = () => true) => {
    const rows = pack.contributions.filter((c) => c.pointId === pointId).flatMap((c) => c.items.filter(isOwn).map((row) => c.idOf?.(row)));
    return rows[0] ?? null;
  };
  const own = FIRST_PARTY_ADDONS.map((pack) => ({ read: firstAt(pack, PACK_READ_POINT.id), command: firstAt(pack, COMMAND_POINT.id, (row) => !(row as PackCommandDef).claims) }));
  expect(own.filter((o) => o.read).length).toBeGreaterThan(1);
  expect(own.filter((o) => o.command).length).toBeGreaterThan(1);
  const query = `kit => { const edits = kit.lines('type: "'); return ${JSON.stringify(own)}.map(({ read, command }) => [read !== null && kit.topic(read)?.kind === "read", edits.some(line => line.includes('type: "' + command + '"'))]); }`;
  const without = { ok: true, output: JSON.stringify({ result: own.map(() => [false, false]) }) };
  expect(lookUp(query, [])).toEqual(without);
  FIRST_PARTY.forEach((pin, only) => {
    expect(lookUp(query, [pin])).toEqual({ ok: true, output: JSON.stringify({ result: own.map((o, i) => (i === only ? [o.read !== null, o.command !== null] : [false, false])) }) });
  });
}, 120_000);

it("offers an opt-in add-on's rows only to a model that pins it", () => {
  const query = 'kit => [kit.topic("optintest.answer")?.label ?? null, kit.lines("optintest_marker").length]';
  expect(lookUp(query, FIRST_PARTY)).toMatchObject({ output: JSON.stringify({ result: [null, 0] }) });
  const pinned = JSON.stringify({ result: ["Opt-in answer", 1] });
  expect(lookUp(query, [...FIRST_PARTY, PIN])).toMatchObject({ output: pinned });
  expect(lookUp(query, [...FIRST_PARTY, PIN, PIN])).toMatchObject({ output: pinned });
}, 60_000);

it("refuses add-ons it doesn't carry, at another version or that fail to load, naming each", () => {
  const first = FIRST_PARTY[0]!;
  const refused = lookUp("kit => 1", [{ ...first, version: "0.0.1" }, { id: "elsewhere", version: "1.0.0" }, { id: "optinthrows", version: "0.1.0" }]) as { ok: boolean; message: string };
  expect(refused.ok).toBe(false);
  expect(refused.message).toContain(`(${first.id}) 0.0.1 (this script machine carries ${first.version}; it needs the current development image)`);
  expect(refused.message).toContain("elsewhere 1.0.0 (this script machine doesn't carry it)");
  expect(refused.message).toContain(`optinthrows 0.1.0 (its package ${THROWING} failed to load: ${THROWING_WORDS})`);
}, 60_000);

it("starts from code V8 compiled when the runner was built", () => {
  expect(LOOKUP_MEMORY_MB).toBe(DISCOVERY_CAPS.memoryMb);
  expect(start(JSON.stringify({ discover: "kit => 1", offset: 0, addOns: [] }), child, "--cache-status").stderr).toBe("hit");
}, 60_000);

it("refuses to start without the lookup program from the same build", () => {
  const cut = join(dir, "cut", "script-child.cjs");
  mkdirSync(join(dir, "cut"));
  copyFileSync(child, cut);
  const bundle = readFileSync(`${child}.bundle`, "latin1");
  const line = bundle.indexOf("\n") + 1;
  writeFileSync(`${cut}.bundle`, bundle.slice(0, line + Number(bundle.slice(2, line))));
  const { status, stdout, stderr } = start("{}", cut);
  expect(status).not.toBe(0);
  expect(stdout).toBe("");
  expect(stderr).toContain("The script machine's program is incomplete. Build the script runner again.");
}, 60_000);

it.each(["@permitzip/bim-kernel", "@permitzip/bim-calc"])("won't build a lookup program that loads %s, and says where its values go", async (name) => {
  const contents = `import * as loaded from "${name}"; console.log(loaded);`;
  await expect(build({ stdin: { contents, resolveDir: __dirname, sourcefile: "reference-new.ts" }, bundle: true, write: false, logLevel: "silent", plugins: [prebuiltReferencePlugin] }))
    .rejects.toThrow(`imports ${name}, which every script-reference lookup would then load. Read the value in packages/bim-script/src/reference-source.ts and carry it in lookup-catalog.ts.`);
});
