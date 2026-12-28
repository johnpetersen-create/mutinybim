/**
 * @jest-environment node
 *
 * One word for every meeting of a service and wood framing: a permitted hole
 * is no finding, nothing is listed twice, engineered wood is judged only by
 * its maker's stated rows, a truss is never cut, and bodies with no axis
 * (flexible runs, fittings, boxes) are read by their own solids.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit, type LintConfig } from "@permitzip/bim-lint";
import { cutBoxesOf, framingCutsOf, HOLE_RULES, holeRuleValues, judgeEngineered, readHoleRules, serviceContactsOf, woodTrussLayout, woodTrussPartType, type EngineeredMember, type HoleRule, type MemberCut } from "@permitzip/bim-pack-structural";
import { building, defineScript, routes, runScript, sliceModel, structural, units, type HoleRuleSpec, type ScriptContext } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const { ft, in: inch } = units;
const IN = 25.4;
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:contacts" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, output.batches);
}
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const irc: Command = {
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021",
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test record" }], reasoning: "t", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "high",
} as Command;
const EMPTY: ModelState = { modelId: "contacts", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const LIMITS = "struct.framing_cut_limits", REVIEW = "struct.framing_cut_review";
/** Clash and framing findings on `hosts` (or any). */
const found = (m: ModelState, hosts: readonly string[], more: Partial<LintConfig> = {}) => {
  const e = new LintEngine();
  e.build(m, []);
  return e.check({ config: { ...DEFAULT_LINT_CONFIG, scope_radius_ft: 1, ...more } }).filter((f) => (f.rule.startsWith("clash") || f.rule === LIMITS || f.rule === REVIEW) && f.elementIds.some((id) => hosts.includes(id)));
};
const JOIST = "SAMPLE 9-1/2 I-JOIST";
const ROW: HoleRule = { members: [JOIST], shape: "round", max_mm: 6 * IN, from_support_mm: 12 * IN, spacing_mm: 8 * IN, flange_mm: 1.5 * IN, source: "SAMPLE hole chart", revision: "A" };

describe("engineered wood, by the maker's stated rows", () => {
  const joist: EngineeredMember = { label: JOIST, product: "i_joist", maker: "Example Wood Co. SAMPLE", depthMm: 9.5 * IN, lengthMm: 144 * IN, bearingMm: [3.5 * IN, 3.5 * IN] };
  const lvl: EngineeredMember = { ...joist, label: "SAMPLE LVL", product: "lvl" };
  // 4 in hole in the middle of a 9.5 in web, its near edge 40 in along.
  const bore = (o: Partial<MemberCut> = {}): MemberCut => ({ shape: "bore", from: 2.75, to: 6.75, alongFrom: 40, alongTo: 44, round: true, ...o });
  const words = (mm: number) => `${Math.round((mm / IN) * 100) / 100} in`;
  const judge = (c: MemberCut, rules: readonly HoleRule[] = [ROW], m = joist, others: readonly MemberCut[] = []) => judgeEngineered(m, c, others, rules, words);
  it("requires evidence of bearing only for rows that could authorize this hole", () => {
    const rules = [{ ...ROW, max_mm: 60, from_support_mm: 300 }, { ...ROW, max_mm: 20, from_support_mm: 0 }];
    const unknown = { ...joist, bearingMm: null };
    const hole = (mm: number) => bore({ from: 4, to: 4 + mm / IN, alongTo: 40 + mm / IN });
    expect(judge(hole(50), rules, unknown)).toMatchObject({ status: "insufficient", missing: "the member's supports" });
    expect(judge(hole(15), rules, unknown).status).toBe("ok");
    expect(judge(hole(20.1), rules, unknown).status).toBe("insufficient");
    expect(judge(hole(60.1), rules, unknown).status).toBe("over");
  });
  it("gives the same answer with the setback-free row listed first", () => {
    const rules = [{ ...ROW, max_mm: 20, from_support_mm: 0 }, { ...ROW, max_mm: 60, from_support_mm: 300 }];
    const unknown = { ...joist, bearingMm: null };
    const hole = (mm: number) => bore({ from: 4, to: 4 + mm / IN, alongTo: 40 + mm / IN });
    expect(judge(hole(15), rules, unknown).status).toBe("ok");
    expect(judge(hole(50), rules, unknown)).toMatchObject({ status: "insufficient", missing: "the member's supports" });
    expect(judge(hole(60.1), rules, unknown).status).toBe("over");
    // Known supports: the 50 mm hole 40 in along clears the 300 mm setback, so the wider row passes it.
    expect(judge(hole(50), rules).status).toBe("ok");
  });
  it("with no rule stated it is missing information, and names the maker's document", () => {
    expect(judge(bore(), [])).toMatchObject({ status: "insufficient", missing: `Example Wood Co. SAMPLE: hole chart for ${JOIST}, with its revision` });
    expect(judge(bore(), [{ ...ROW, members: ["another"] }])).toMatchObject({ status: "insufficient" });
    expect(judge(bore(), [{ ...ROW, flange_mm: undefined }])).toMatchObject({ status: "insufficient", why: expect.stringMatching(/flange depth/) });
    expect(judge(bore(), [ROW], { ...joist, bearingMm: null })).toMatchObject({ status: "insufficient", missing: "the member's supports" });
    expect(judge(bore({ round: false }))).toMatchObject({ status: "insufficient", why: expect.stringMatching(/no rectangular hole/) });
  });
  it.each<[string, MemberCut, "ok" | "over"]>([
    ["within every limit", bore(), "ok"],
    ["a flange notched, whatever is stated", bore({ shape: "notch", from: 0, to: 1, edge: "bottom" }), "over"],
    ["1.5 in from the bottom is at the flange", bore({ from: 1.5, to: 5.5 }), "ok"],
    ["1.4 in is into it", bore({ from: 1.4, to: 5.4 }), "over"],
    ["6 in is the most", bore({ from: 1.75, to: 7.75, alongTo: 46 }), "ok"],
    ["6.1 in is over", bore({ from: 1.7, to: 7.8, alongTo: 46.1 }), "over"],
    // Bearing 3.5 in and 12 in clear: 15.5 in along is the first place an edge may be.
    ["12 in from the support", bore({ alongFrom: 15.5, alongTo: 19.5 }), "ok"],
    ["11.9 in from it", bore({ alongFrom: 15.4, alongTo: 19.4 }), "over"],
    ["and from the far one: 144 - 3.5 - 12 = 128.5", bore({ alongFrom: 124.6, alongTo: 128.6 }), "over"],
    ["right through", bore({ shape: "severed", from: 0, to: 9.5 }), "over"],
  ])("%s", (_n, cut, status) => { expect(judge(cut).status).toBe(status); });
  it("keeps clear wood between holes, and holds a hole to the part of the member the maker gives", () => {
    expect(judge(bore(), [ROW], joist, [bore({ alongFrom: 52, alongTo: 56 })]).status).toBe("ok");
    expect(judge(bore(), [ROW], joist, [bore({ alongFrom: 51.9, alongTo: 56 })])).toMatchObject({ status: "over", why: expect.stringMatching(/7.9 in from another hole: 8 in/) });
    const middle = { ...ROW, members: [lvl.label], max_mm: 2 * IN, flange_mm: undefined, zone: { depth_from: 1 / 3, depth_to: 2 / 3, span_from: 1 / 3, span_to: 2 / 3 } };
    // The middle third of 9.5 in is 3.17 to 6.33 in; of 144 in, 48 to 96 in.
    expect(judge(bore({ from: 3.5, to: 5.5, alongFrom: 60, alongTo: 62 }), [middle], lvl)).toMatchObject({ status: "ok", source: "SAMPLE hole chart, A" });
    expect(judge(bore({ from: 3, to: 5, alongFrom: 60, alongTo: 62 }), [middle], lvl)).toMatchObject({ status: "over", why: expect.stringMatching(/part of the depth/) });
    expect(judge(bore({ from: 3.5, to: 5.5, alongFrom: 47, alongTo: 49 }), [middle], lvl)).toMatchObject({ status: "over", why: expect.stringMatching(/part of the span/) });
    expect(judge(bore({ shape: "notch", from: 0, to: 1 }), [middle], lvl)).toMatchObject({ status: "insufficient", missing: expect.stringMatching(/notching rule/) });
  });
  it("a rectangular row needs its length", () => {
    const r: HoleRule = { ...ROW, shape: "rectangular", max_mm: 5 * IN };
    expect(judge(bore({ round: false }), [r]).status).toBe("over");
    expect(judge(bore({ round: false }), [{ ...r, max_length_mm: 4 * IN }]).status).toBe("ok");
    expect(judge(bore({ round: false, alongTo: 44.1 }), [{ ...r, max_length_mm: 4 * IN }]).status).toBe("over");
  });
  it("damaged or misspelt rows are said, never read as none", () => {
    expect(holeRuleValues([{ ...ROW, spacing: 1 } as never])).toMatchObject({ refused: expect.any(String) });
    const el = { kind: "component", values: { [HOLE_RULES.key]: "[{" } } as unknown as BimElement;
    expect(readHoleRules(el)).toMatchObject({ rules: [], problems: [expect.stringMatching(/not JSON/)] });
    expect(judgeEngineered(joist, bore(), [], [], words, readHoleRules(el).problems)).toMatchObject({ status: "insufficient", why: expect.stringMatching(/can't be read/) });
  });
});

describe("in the model", () => {
  const ids: Record<string, string> = {};
  let house: ModelState;
  // Joists stand from 98 in up; the 2x10 set is 9.25 deep, the I-joist set 9.5.
  const MID = 98 + 4.625;
  const pipe = (ctx: ScriptContext, name: string, size: number, y: number, up: number, [x0, x1]: [number, number] = [2, 9]) => routes.along(ctx, {
    level: ids.l1!, domain: "pipe", size: routes.pipe(inch(size), "copper"), system: { id: `s-${name}`, kind: "domestic_cold_water", name }, height: inch(up), points: [{ ...at(x0, y), height: inch(up) }, { ...at(x1, y), height: inch(up) }],
  }).segment(1);
  const contacts = (m: ModelState, hosts: string[], o: Parameters<typeof serviceContactsOf>[3] = {}, u: "imperial" | "metric" = "imperial") => serviceContactsOf(m.elements, hosts, u, o);
  beforeAll(async () => {
    house = apply(await run(EMPTY, (ctx) => {
      ids.l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
      ids.l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
      const floor = (y: number, spec: Partial<Parameters<typeof structural.frameFloor>[1]>) => {
        const walls = [y, y + 12].map((v) => building.wall(ctx, { level: ids.l1!, from: at(0, v), to: at(16, v), thickness: inch(5.5), height: inch(98) }));
        const deck = building.floor(ctx, { level: ids.l2!, thickness: inch(0.75), points: [at(0, y), at(16, y), at(16, y + 12), at(0, y + 12)] });
        return structural.frameFloor(ctx, { floor: deck, spacing: inch(16), direction: 90, supports: walls, ...spec });
      };
      ids.floor = floor(0, { joistSize: "2x10" });
      ids.ijoist = floor(40, { joistProduct: { kind: "i_joist", label: JOIST, manufacturer: "Example Wood Co.", series: "SAMPLE", width: inch(2.5), depth: inch(9.5) } });
    }), [irc]);
  }, 90_000);

  it("a joist that runs past its support is never passed by a distance from its end", async () => {
    const got: Record<string, string> = {};
    const m = await run(house, (ctx) => {
      const floor = (y: number, name: string, spec: Partial<Parameters<typeof structural.frameFloor>[1]>) => {
        const walls = [y, y + 12].map((v) => building.wall(ctx, { level: ids.l1!, from: at(0, v), to: at(16, v), thickness: inch(5.5), height: inch(98) }));
        const deck = building.floor(ctx, { level: ids.l2!, thickness: inch(0.75), points: [at(0, y), at(16, y), at(16, y + 14), at(0, y + 14)] });
        got[name] = structural.frameFloor(ctx, { floor: deck, spacing: inch(16), direction: 90, supports: walls, cantilevers: [{ over: walls[1]!, backspan: ft(8) }], ...spec });
      };
      floor(100, "sawn", { joistSize: "2x10" });
      floor(120, "ijoist", { joistProduct: { kind: "i_joist", label: JOIST, manufacturer: "Example Wood Co.", series: "SAMPLE", width: inch(2.5), depth: inch(9.5) } });
      structural.holeRules(ctx, got.ijoist!, [{ members: [JOIST], shape: "round", max: inch(6), fromSupport: inch(12), spacing: inch(8), flange: inch(1.5), source: "SAMPLE hole chart", revision: "A" }]);
      // Six inches behind the wall the joists cantilever over: 30 in. from their end.
      pipe(ctx, "CI", 4, 131.5, 98 + 4.75);
      // Notches up from below, 3 ft behind that wall and in the part past it.
      pipe(ctx, "CS", 1, 109, 98 + 0.5);
      pipe(ctx, "CP", 1, 113, 98 + 0.5);
    });
    const of = (id: string, name: string) => new Set(contacts(m, [id]).contacts.filter((c) => c.systemId === `s-${name}`).map((c) => `${c.class}: ${c.why}`));
    expect([...of(got.ijoist!, "CI")]).toEqual([expect.stringMatching(/^insufficient: it reaches past a support/)]);
    expect([...of(got.sawn!, "CS")]).toEqual([expect.stringMatching(/^permitted: .*outside the middle third/)]);
    expect([...of(got.sawn!, "CP")]).toEqual([expect.stringMatching(/^review: .*past it/)]);
  }, 60_000);
  it("a permitted hole is no finding; past the limit it is one finding, not two", async () => {
    const good = await run(house, (ctx) => { ids.p = pipe(ctx, "P", 2, 6, MID); });
    expect(new Set(contacts(good, [ids.floor!]).contacts.map((c) => c.class))).toEqual(new Set(["permitted"]));
    expect(found(good, [ids.floor!])).toEqual([]);
    // With the framing rule off, the shared clash rule takes the pair back: nothing is hidden.
    expect(found(good, [ids.floor!], { rule_overrides: { [LIMITS]: { enabled: false } } }).map((f) => f.rule)).toEqual(["clash-hard"]);
    const bad = await run(house, (ctx) => { ids.b = pipe(ctx, "Q", 4, 6, MID); });
    expect(found(bad, [ids.floor!]).map((f) => f.rule)).toEqual([LIMITS]);
    // Checked after an edit to the pipe alone, it says the same as a full check.
    const live = (after: ModelState, id: string) => { const e = new LintEngine(); e.build(house, []); return lintEdit(e, { before: house, after, changedIds: Object.keys(after.elements).filter((k) => !house.elements[k] || k === id), options: { config: { ...DEFAULT_LINT_CONFIG, scope_radius_ft: 1 } }, budgetMs: 60_000 }); };
    const rulesOf = (r: unknown) => (JSON.stringify(r).match(/"rule":"(clash-hard|struct\.framing_cut_[a-z]+)"/g) ?? []).sort();
    expect(rulesOf(live(bad, ids.b!))).toEqual([`"rule":"${LIMITS}"`]);
    expect(rulesOf(live(good, ids.p!))).toEqual([]);
  });
  it("the same holds once the framing is saved as parts, each part speaking for its own member", async () => {
    const saved = await run(house, (ctx) => { structural.saveFloorFraming(ctx, ids.floor!); });
    const parts = Object.values(saved.elements).filter((e) => e.kind === "part").map((e) => e.id as string);
    const good = await run(saved, (ctx) => { pipe(ctx, "P", 2, 6, MID); });
    expect(found(good, [ids.floor!, ...parts])).toEqual([]);
    const bad = await run(saved, (ctx) => { pipe(ctx, "Q", 4, 6, MID); });
    const rows = found(bad, [ids.floor!, ...parts]);
    expect(new Set(rows.map((f) => f.rule))).toEqual(new Set([LIMITS]));
    expect(rows.length).toBe(contacts(bad, [ids.floor!]).contacts.length);
    // A part someone moved no longer stands where the set puts it: the shared rule keeps it.
    const hit = rows[0]!.elementIds.find((id) => parts.includes(id))!;
    const el = good.elements[hit] as Extract<BimElement, { kind: "part" }>;
    const moved = { ...good, elements: { ...good.elements, [hit]: { ...el, position: { x: el.position.x + 60, y: el.position.y } } } } as ModelState;
    expect(found(moved, [hit]).map((f) => f.rule)).toEqual(["clash-hard"]);
  }, 60_000);

  const rows: HoleRuleSpec[] = [{ members: [JOIST], shape: "round", max: inch(6), fromSupport: inch(12), spacing: inch(8), flange: inch(1.5), source: "SAMPLE hole chart", revision: "A" }];
  it("keeps the other holes on a joist in the spacing check when one service is selected", async () => {
    const m = await run(house, (ctx) => {
      ids.a1 = pipe(ctx, "A1", 4, 46, 98 + 4.75);
      ids.a2 = pipe(ctx, "A2", 4, 46 + 10 / 12, 98 + 4.75);
      structural.holeRules(ctx, ids.ijoist!, rows);
    });
    const full = contacts(m, [ids.ijoist!]);
    const picked = contacts(m, [ids.ijoist!], { services: [m.elements[ids.a1!] as never] });
    expect(picked.contacts).toEqual(full.contacts.filter((c) => c.serviceId === ids.a1));
    expect(picked.contacts[0]).toMatchObject({ class: "prohibited_cut", why: expect.stringMatching(/another hole/) });
    expect(picked.dependsOn).toContain(ids.a2);
    expect(picked.options.every((o) => o.serviceId === ids.a1)).toBe(true);
    // A linked run arrives as a measured service, never as a model element.
    const elements = { ...m.elements };
    const external = elements[ids.a1!];
    if (external?.kind !== "run_segment") throw new Error("Missing pipe");
    delete elements[external.id];
    const linked = contacts({ ...m, elements }, [ids.ijoist!], { services: [external] });
    expect(linked.contacts).toEqual(picked.contacts);
    expect(linked.dependsOn).toContain(ids.a2);
    // Either one alone: each still sees the other's hole.
    const other = contacts(m, [ids.ijoist!], { services: [m.elements[ids.a2!] as never] });
    expect(other.contacts).toEqual(full.contacts.filter((c) => c.serviceId === ids.a2));
    expect(other.contacts[0]).toMatchObject({ class: "prohibited_cut", why: expect.stringMatching(/another hole/) });
    expect(other.dependsOn).toContain(ids.a1);
  });

  it("keeps separate bores on the same system when only their bounds overlap", async () => {
    const m = await run(house, (ctx) => {
      ids.first = pipe(ctx, "First", 4, 46, 98 + 3.75);
      ids.second = pipe(ctx, "Second", 4, 46 + 3.75 / 12, 98 + 5.75);
      structural.holeRules(ctx, ids.ijoist!, rows);
    });
    const first = m.elements[ids.first!], second = m.elements[ids.second!];
    if (first?.kind !== "run_segment" || second?.kind !== "run_segment") throw new Error("Missing services");
    const same = { ...m, elements: { ...m.elements, [second.id]: { ...second, systemId: first.systemId } } };
    // The centers are 4.25 in apart. Two 4 in bores leave 0.25 in of wood.
    const read = (model: ModelState) => contacts(model, [ids.ijoist!], { services: [first] }).contacts;
    expect(read(same)).toEqual(read(m));
    expect(read(same)[0]).toMatchObject({ class: "prohibited_cut", why: expect.stringMatching(/another hole/) });
  });

  it("an I-joist's web asks for the hole chart until its row is stated; a flange is never cut", async () => {
    const m = await run(house, (ctx) => { ids.w = pipe(ctx, "W", 4, 46, 98 + 4.75); });
    expect(contacts(m, [ids.ijoist!]).contacts[0]).toMatchObject({ class: "insufficient", clause: "R502.8.2", missing: `Example Wood Co. SAMPLE: hole chart for ${JOIST}, with its revision` });
    expect(found(m, [ids.ijoist!])).toMatchObject([{ rule: REVIEW, message: expect.stringMatching(/Insufficient information/) }]);
    const stated = await run(m, (ctx) => { structural.holeRules(ctx, ids.ijoist!, rows); });
    expect(new Set(contacts(stated, [ids.ijoist!]).contacts.map((c) => c.class))).toEqual(new Set(["permitted"]));
    expect(found(stated, [ids.ijoist!])).toEqual([]);
    // Edited: 18 in from the wall's centre is 13.1 in clear of its face to the hole's edge (18 - 2.75 - 2.06); 16 in is 11.2.
    const near = async (y: number) => new Set(contacts(await run(stated, (ctx) => { pipe(ctx, `N${y}`, 4, 40 + y / 12, 98 + 4.75); }), [ids.ijoist!]).contacts.filter((c) => c.systemId === `s-N${y}`).map((c) => c.class));
    expect(await near(18)).toEqual(new Set(["permitted"]));
    expect(await near(16)).toEqual(new Set(["prohibited_cut"]));
    const flange = await run(stated, (ctx) => { pipe(ctx, "F", 1, 48, 99); });
    expect(found(flange, [ids.ijoist!])).toMatchObject([{ rule: LIMITS, message: expect.stringMatching(/flange/) }]);
    // Rows handed over by a reader (a product catalog's) stand in for the stored ones.
    expect(contacts(m, [ids.ijoist!], { holeRules: [ROW] }).contacts[0]?.class).toBe("permitted");
    // A guest's copy has the joists and not the maker's rows.
    const guest = playCopy(stated).model;
    expect(JSON.stringify(stated)).toContain("SAMPLE hole chart");
    expect(JSON.stringify(guest)).not.toContain("SAMPLE hole chart");
    expect(contacts(stated, [ids.ijoist!], {}, "metric").contacts[0]?.why).toMatch(/105 mm|104.8 mm/);
  }, 90_000);

  it("reads a flexible run, a bend and a box by their own solids, and says how", async () => {
    const m = await run(house, (ctx) => { ids.flex = pipe(ctx, "X", 1, 6, MID, [2.2, 3.8]); });
    const seg = m.elements[ids.flex!] as Extract<BimElement, { kind: "run_segment" }>;
    // It sags 9 in between its ends: the straight line passes the joist at 2 ft 8 in, the curve goes under it.
    const sag = (z: number) => ({ ...m, elements: { ...m.elements, [seg.id]: { ...seg, flex: { path: [{ x: 2.6 * 304.8, y: 6 * 304.8, z }, { x: 3.4 * 304.8, y: 6 * 304.8, z }] } } } }) as ModelState;
    const inJoist = contacts(sag(MID * IN), [ids.floor!]).contacts;
    expect(inJoist).toMatchObject([{ class: "permitted", approximation: expect.stringMatching(/flexible run/) }]);
    expect(contacts(sag((98 - 4) * IN), [ids.floor!]).contacts.filter((c) => c.why.includes("hole"))).toEqual([]);

    // Square through the joist at 4 ft, then a bend 1 ft past it: only the straight leg is in wood.
    const bend = await run(house, (ctx) => { routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "s-B", kind: "domestic_cold_water", name: "B" }, height: inch(MID), points: [{ ...at(3.4, 6), height: inch(MID) }, { ...at(4, 6), height: inch(MID) }, { ...at(4, 8), height: inch(MID) }] }); });
    const inside = contacts(bend, [ids.floor!]).contacts;
    // A bend centred in a joist, with a leg along it, is no hole.
    expect(inside.some((c) => c.class === "physical_clash" || c.class === "prohibited_cut")).toBe(true);
    // The leg into the bend stops where the bend starts, 3/8 in short of the joist, so it alone is a clearance warning.
    const said = found(bend, [ids.floor!]);
    expect(said.filter((f) => f.rule !== LIMITS)).toMatchObject([{ rule: "clash-soft", message: expect.stringMatching(/0\.375"/) }]);
    expect(said.some((f) => f.rule === LIMITS && /elbow/.test(f.message))).toBe(true);
  }, 60_000);

  it("a box standing in a joist is a clash, one fixed to its face is not", async () => {
    const box = (name: string, x: number): Command[] => [
      { type: "place_part", partId: name, typeId: "t-box", levelId: ids.l1!, position: { x: Math.round(x * IN), y: 6 * 304.8 }, rotationDeg: 0, offsetMm: Math.round(100 * IN) } as Command,
    ];
    const type = { type: "save_part_types", label: "box", types: [{ typeId: "t-box", definition: { familyName: "Box", typeName: "4 in box", category: "electrical_equipment", hosting: "free", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, 50], size: [100, 100, 100] }], symbol: [{ kind: "rect", center: [0, 0], size: [100, 100], pen: "thin" }], tagFields: ["type_mark"], source: { kind: "script" } } }] } as unknown as Command;
    // The middle of a joist near 4 ft. A 100 mm box beside it has its centre half its own size past the joist's face.
    const joist = cutBoxesOf(house.elements, house.elements[ids.floor!]!).boxes.filter((b) => b.role === "joist").map((b) => (b.corner.x + (b.t.x * b.thickness) / 2) / IN).sort((a, b) => Math.abs(a - 48) - Math.abs(b - 48))[0]!;
    const beside = apply(house, [type, ...box("b1", joist + 0.75 + 50 / IN)]);
    expect(contacts(beside, [ids.floor!]).contacts).toMatchObject([{ serviceId: "b1", class: "intended" }]);
    expect(found(beside, [ids.floor!]).filter((f) => f.rule !== "clash-soft")).toEqual([]);
    const inIt = apply(beside, box("b2", joist));
    expect(contacts(inIt, [ids.floor!], { services: [inIt.elements.b2 as never] }).contacts).toMatchObject([{ class: "physical_clash", why: "it stands inside the member" }]);
    expect(found(inIt, [ids.floor!]).filter((f) => f.elementIds.includes("b2" as never)).map((f) => f.rule)).toEqual([LIMITS]);
  }, 60_000);

  it("says a clearance problem only against a stated clearance", async () => {
    // 1.125 in pipe, its top 0.4375 in under the joists.
    const m = await run(house, (ctx) => { ids.u = pipe(ctx, "U", 1, 6, 97); });
    const only = { services: [m.elements[ids.u!] as never] };
    expect(contacts(m, [ids.floor!], only).contacts).toEqual([]);
    expect(contacts(m, [ids.floor!], { ...only, clearanceMm: IN }).contacts).toMatchObject([{ class: "clearance", gapMm: expect.closeTo(0.4375 * IN, 1) }]);
    expect(contacts(m, [ids.floor!], { ...only, clearanceMm: 0.4375 * IN + 0.1 }).contacts[0]?.class).toBe("clearance");
    expect(contacts(m, [ids.floor!], { ...only, clearanceMm: 0.4 * IN }).contacts).toEqual([]);
  });

  it("reads the posts too, so a pipe through one is never lost behind its other holes", async () => {
    const m = await run(house, (ctx) => {
      const walls = [80, 104].map((y) => building.wall(ctx, { level: ids.l1!, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) }));
      const deck = building.floor(ctx, { level: ids.l2!, thickness: inch(0.75), points: [at(0, 80), at(16, 80), at(16, 104), at(0, 104)] });
      ids.posts = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: walls, girders: [{ id: "G1", through: at(8, 92), size: "3-2x10", posts: [ft(8)], postSize: "4x4", postBaseBelowJoists: ft(7) }] });
      ids.q = pipe(ctx, "POST", 1, 92, 50);
    });
    const [c, ...rest] = contacts(m, [ids.posts!]).contacts;
    expect([c?.role, c?.class, rest.length]).toEqual(["post", "review", 0]);
    expect(framingCutsOf(m.elements, m.elements[ids.posts!]!)!.groups[0]!.runId).toBe(ids.q);
  }, 60_000);

  describe("a wood truss", () => {
    let yard: ModelState;
    // A king post truss along x, 16 ft long, its seat at 9 ft: the bottom chord's 5.5 in from there up, the post at 8 ft.
    const X = 200;
    beforeAll(() => {
      const layout = woodTrussLayout({ configuration: "king_post", spanMm: 192 * IN, slope: 0.5, heelMm: 9 * IN, overhangLeftMm: 0, overhangRightMm: 0, bottomChordDepthMm: 5.5 * IN });
      if ("problem" in layout) throw new Error(layout.problem);
      const made = woodTrussPartType({
        schema: 1, mark: "T9", configuration: "king_post", plies: 1, plyThicknessMm: 1.5 * IN, spanMm: 192 * IN, pitch: "6/12", slope: 0.5, heelMm: 9 * IN, points: layout.points,
        chords: layout.chords.map((c) => ({ ...c, size: "2x6", depthMm: 5.5 * IN })), webs: layout.webs.map((w) => ({ ...w, size: "2x4", depthMm: 3.5 * IN })), plates: [],
        bearings: [{ id: "B1", fromMm: 0, widthMm: 3.5 * IN, elevationMm: 0 }], supplier: { name: "Example Truss Co.", drawing: "T9", revision: "B" },
      });
      if (!made.ok) throw new Error(made.problems.join(" "));
      yard = apply(house, [
        { type: "save_part_types", label: "t", types: [{ typeId: "t-t9", definition: made.definition }] } as Command,
        { type: "place_part", partId: "t9", typeId: "t-t9", levelId: ids.l1!, position: { x: X * 304.8, y: 0 }, rotationDeg: 0, offsetMm: 108 * IN } as Command,
        { type: "set_element_class", elementIds: ["t9"], classId: "struct.wood_truss" } as unknown as Command,
      ]);
    });
    /** A 1.125 in pipe across the truss, `x` in along it and `up` in over its seat. */
    const across = (x: number, up: number) => run(yard, (ctx) => { ids.t = routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "s-T", kind: "domestic_cold_water", name: "T" }, height: inch(108 + up), points: [-2, 2].map((y) => ({ ...at(X + x / 12, y), height: inch(108 + up) })) }).segment(1); });
    it("open web, chord and web are told apart by the truss's own members", async () => {
      const open = await across(60, 12);
      // 12 in up, less 0.5625 in and the chord's 5.5 in: 5.9375 in clear.
      expect(contacts(open, ["t9"]).contacts).toMatchObject([{ class: "review", gapMm: expect.closeTo(5.9375 * IN, 0), why: expect.stringMatching(/no clearance is stated/), supplier: "Example Truss Co., drawing T9, revision B" }]);
      expect(contacts(open, ["t9"], { clearanceMm: 5.9 * IN }).contacts[0]?.class).toBe("permitted");
      expect(contacts(open, ["t9"], { clearanceMm: 6 * IN }).contacts[0]?.class).toBe("clearance");
      expect(found(open, ["t9"])).toEqual([]);
      const chord = await across(60, 3);
      expect(contacts(chord, ["t9"]).contacts).toMatchObject([{ class: "prohibited_cut", role: "bottom_chord", why: expect.stringMatching(/ask Example Truss Co., drawing T9, revision B/) }]);
      expect(found(chord, ["t9"])).toMatchObject([{ rule: LIMITS, severity: "error" }]);
      const post = await across(96, 20);
      expect(contacts(post, ["t9"]).contacts).toMatchObject([{ class: "prohibited_cut", role: "web" }]);
      // Beside the truss altogether: not a contact and not its open web.
      expect(contacts(await across(10, 40), ["t9"]).contacts).toEqual([]);
    }, 60_000);
    it("a truss redrawn by hand is said, and stays with the shared clash rule", async () => {
      const chord = await across(60, 3);
      const type = chord.elements["t-t9"] as Extract<BimElement, { kind: "part_type" }>;
      const redrawn = { ...chord, elements: { ...chord.elements, "t-t9": { ...type, definition: { ...type.definition, geometry: type.definition.geometry.slice(0, 2) } } } } as ModelState;
      expect(contacts(redrawn, ["t9"])).toMatchObject({ contacts: [], notChecked: expect.arrayContaining([expect.stringMatching(/redrawn/)]) });
      expect(found(redrawn, ["t9"]).map((f) => f.rule)).not.toContain(LIMITS);
    });
  });
});
