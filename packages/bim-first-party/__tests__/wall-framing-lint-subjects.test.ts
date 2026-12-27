/**
 * @jest-environment node
 *
 * Wall framing findings through the real lint engine. A framing set reports one code per wall end, per tee and per
 * opening, and several of those carry the same elements (the set and its wall). The engine keys a finding by its rule
 * and elements, so without a subject they shared an id and all but one were dropped. Each now carries its code and
 * what it is about (a wall end, a tee, an opening) as its subject: every finding survives, and its id stays the same
 * from one build to the next and through an unrelated edit.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ElementId, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "@permitzip/bim-lint";
import { FRAMING_KEYS, FRAMING_OPENINGS_KEYS, WALL_FRAMING_ERRORS_RULE_ID, WALL_FRAMING_REVIEW_RULE_ID, wallFramingOf } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch } = units;
const FRAMING = { studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 } as const;

const empty = (): ModelState => ({ modelId: "wall-framing-lint", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-framing-lint" }));
  if (output.kind !== "edits") throw new Error(`script made no edits: ${JSON.stringify(output).slice(0, 300)}`);
  return apply(model, output.batches);
}

/**
 * Wall A, 20 ft, framed 2x6, with walls meeting both its ends at 45° (two unsupported ends) and two partitions meeting
 * its face at 60° (two unsupported tees): four review warnings on the same set and wall. Wall Q, framed with a window
 * that has no header size and whose head (8 ft 11.5 in.) is above the underside of the plates: two input errors on the
 * same opening.
 */
async function model(): Promise<ModelState> {
  return run(empty(), (ctx) => {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const a = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
    building.wall(ctx, { level: l1, from: { x: ft(20), y: ft(0) }, to: { x: ft(28), y: ft(8) }, thickness: inch(5.5), height: ft(9) });
    building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(-8), y: ft(8) }, thickness: inch(5.5), height: ft(9) });
    building.wall(ctx, { level: l1, from: { x: ft(6), y: ft(0) }, to: { x: ft(6 - 5), y: ft(-8.66) }, thickness: inch(3.5), height: ft(9) });
    building.wall(ctx, { level: l1, from: { x: ft(13), y: ft(0) }, to: { x: ft(13 + 5), y: ft(-8.66) }, thickness: inch(3.5), height: ft(9) });
    structural.frameWall(ctx, { wall: a, studSize: "2x6", ...FRAMING, id: "FA" });
    const q = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(40) }, to: { x: ft(16), y: ft(40) }, thickness: inch(5.5), height: ft(9) });
    building.wallOpening(ctx, { id: "NQ", wall: q, along: ft(6), sill: inch(59.5), width: ft(4), height: ft(4), mark: "NQ" });
    const { headerSize: _none, ...noHeader } = FRAMING;
    structural.frameWall(ctx, { wall: q, studSize: "2x6", ...noHeader, id: "FQ" });
  });
}

const RULES = new Set([WALL_FRAMING_ERRORS_RULE_ID, WALL_FRAMING_REVIEW_RULE_ID]);
const framing = (findings: readonly Finding[]) => findings.filter((f) => RULES.has(f.rule));
const fresh = (m: ModelState) => withModelStatePacks(m, () => {
  const engine = new LintEngine();
  engine.build(m, []);
  return framing(engine.check({ config: DEFAULT_LINT_CONFIG }));
});
const setOf = (m: ModelState, id: string) => {
  const el = m.elements[id];
  if (!el) throw new Error(`no ${id}`);
  const read = wallFramingOf(m.elements, el);
  if (!read) throw new Error(`${id} unread`);
  return read;
};

describe("wall framing findings through the lint engine", () => {
  let m: ModelState;
  beforeAll(async () => {
    m = await model();
  });

  it("keeps every same-severity finding on one set and wall: both ends and both tees", () => {
    const read = setOf(m, "FA");
    const warnings = read.findings.filter((f) => f.severity === "warning");
    expect(warnings.map((f) => `${f.code}:${f.subject}`).sort()).toEqual(expect.arrayContaining(["unsupported-end:end", "unsupported-end:start"]));
    expect(warnings.filter((f) => f.code === "tee-unsupported")).toHaveLength(2);
    const fa = fresh(m).filter((f) => f.rule === WALL_FRAMING_REVIEW_RULE_ID && f.elementIds.includes("FA"));
    // One finding per framing warning: none dropped, all with the same elements and distinct ids.
    expect(fa).toHaveLength(warnings.length);
    expect(new Set(fa.map((f) => f.id)).size).toBe(fa.length);
    expect(new Set(fa.map((f) => [...f.elementIds].sort().join(",")))).toEqual(new Set([[...fa[0]!.elementIds].sort().join(",")]));
    expect(fa.map((f) => f.subject).sort()).toEqual(warnings.map((f) => [f.code, f.subject].join("/")).sort());
  });

  it("keeps every bad setting on one set, including repeated opening ids in separate fields", () => {
    const [first, second, third, fourth] = FRAMING_OPENINGS_KEYS;
    const damaged = apply(m, [{
      type: "set_element_values", elementIds: ["FA"], values: {
        [FRAMING_KEYS.studSize]: "2x99",
        [FRAMING_KEYS.topPlates]: 3,
        [first]: JSON.stringify({ A: null, B: 4, C: {} }),
        [second]: JSON.stringify({ A: false, C: {} }),
        [third]: "{",
        [fourth]: "{",
      },
    } as Command]);
    const errors = fresh(damaged).filter((f) => f.rule === WALL_FRAMING_ERRORS_RULE_ID && f.elementIds.includes("FA") && f.subject?.startsWith("bad-setting"));
    const expected = [
      FRAMING_KEYS.studSize, FRAMING_KEYS.topPlates,
      `${first}/override:"A"`, `${first}/override:"B"`,
      `${second}/override:"A"`, `${second}/override:"C"`,
      third, fourth,
    ];
    expect(errors.map((f) => f.subject).sort()).toEqual(expected.map((key) => `bad-setting/${key}`).sort());
    expect(new Set(errors.map((f) => f.id)).size).toBe(expected.length);
  });

  it("keeps two input errors on the same opening apart", () => {
    const errors = setOf(m, "FQ").findings.filter((f) => f.severity === "error" && f.openingId === "NQ");
    expect(errors.length).toBeGreaterThanOrEqual(2);
    const fq = fresh(m).filter((f) => f.rule === WALL_FRAMING_ERRORS_RULE_ID && f.elementIds.includes("FQ") && f.elementIds.includes("NQ"));
    expect(fq).toHaveLength(errors.length);
    expect(new Set(fq.map((f) => f.id)).size).toBe(fq.length);
    for (const f of fq) expect(f.subject).toMatch(/\/opening:NQ$/);
  });

  it("gives the same ids from a fresh build, and through an unrelated edit, fresh or incremental", async () => {
    const first = fresh(m).map((f) => f.id).sort();
    expect(fresh(m).map((f) => f.id).sort()).toEqual(first);
    // An unrelated wall far away: the framing findings do not change.
    const edited = await run(m, (ctx) => {
      const l1 = Object.values(m.elements).find((e) => e.kind === "level")!.id;
      building.wall(ctx, { level: l1 as never, from: { x: ft(100), y: ft(100) }, to: { x: ft(110), y: ft(100) }, thickness: inch(3.5), height: ft(9) });
    });
    expect(fresh(edited).map((f) => f.id).sort()).toEqual(first);
    const changed = [...Object.keys(edited.elements)].filter((id) => edited.elements[id] !== m.elements[id]) as ElementId[];
    const engine = new LintEngine();
    withModelStatePacks(m, () => engine.build(m, []));
    engine.advance(edited, changed);
    // The incremental run rechecks only what the edit reaches (no framing finding), and the engine's whole set after it
    // still holds every framing finding under the same id.
    const rechecked = withModelStatePacks(edited, () => framing(engine.run({ box: null, documents: [], changed }, { config: DEFAULT_LINT_CONFIG, previous: m })));
    expect(rechecked).toEqual([]);
    const incremental = withModelStatePacks(edited, () => framing(engine.check({ config: DEFAULT_LINT_CONFIG })));
    expect(incremental.map((f) => f.id).sort()).toEqual(first);
    // The ids name what they are about, so an acceptance covers that end or tee only.
    expect(first.some((id) => id.includes("subject:unsupported-end/start"))).toBe(true);
    expect(first.some((id) => id.includes("subject:unsupported-end/end"))).toBe(true);
    expect(Object.keys(edited.elements).some((id) => edited.elements[id]?.kind === "component" && (edited.elements[id] as { values?: Record<string, unknown> }).values?.[FRAMING_KEYS.wall])).toBe(true);
  });
});
