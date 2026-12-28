/**
 * @jest-environment node
 *
 * The whole path of a two-story house, with every link said and checked: it
 * resolves, and with any one link gone it does not. The forces are compared
 * with a small statics solver kept in this file.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeClassRegistry, classSolidsOf, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { connectorOptions, connectorSettingValues, connectorSetOf, lateralSettingValues, lateralSystemOf, readRoofUpliftSettings, roofUpliftOf, roofUpliftValues, upliftChecksOf, upliftLoadPathOf, type ConnectorConnection, type RoofUpliftInput } from "@permitzip/bim-pack-structural";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { DOOR_CLEARANCE_RULES } from "@permitzip/bim-pack-architecture";
import { GRAVITY_TRANSFER_IDS as H, showcaseGravityTransfer } from "../src/seed/showcase-gravity-transfer";
import { ROOF_UPLIFT_IDS as IDS, showcaseRoofUplift, showcaseRoofUpliftConnectors } from "../src/seed/showcase-roof-uplift";

installFirstPartyAddOns();
const src = "SAMPLE", LB = 4.4482216152605;
const run = (m: ModelState, l: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => l.reduce((cur, c) => { const r = executeCommand(cur, c); if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`); return { ...r.model, revision: (cur.revision + 1) as Revision }; }, m));
const record = (key: string, instrument: string, edition: string): Command => ({ type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `${instrument} ${edition}`, value: `${instrument} ${edition}`, inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "Test record" }], reasoning: "Test", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low" } as Command);
const ok = (r: { readonly values: Readonly<Record<string, unknown>> } | { readonly refused: string }) => { if ("refused" in r) throw new Error(r.refused); return Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)); };
const set = (m: ModelState, id: string, values: Record<string, unknown>): ModelState => ({ ...m, elements: { ...m.elements, [id]: { ...m.elements[id]!, values } as BimElement } });
const stated = (m: ModelState) => readRoofUpliftSettings(m.elements[IDS.uplift]!).settings! as RoofUpliftInput;
const uplift = (m: ModelState, change: (s: RoofUpliftInput) => RoofUpliftInput) => set(m, IDS.uplift, ok(roofUpliftValues(change(structuredClone(stated(m))))));
type Lateral = Parameters<typeof lateralSettingValues>[0];
const lateral = (m: ModelState, change: (s: Lateral) => Lateral) => set(m, IDS.lateral, ok(lateralSettingValues(change(structuredClone(lateralSystemOf(m.elements, m.elements[IDS.lateral]!)!.settings) as Lateral))));
const checksOf = (m: ModelState) => upliftChecksOf(m.elements, m.elements[IDS.uplift]!)!;
const pathOf = (m: ModelState) => upliftLoadPathOf(m.elements, m.elements[IDS.uplift]!)!;
type Connectors = Parameters<typeof connectorSettingValues>[0];
const connectors = (m: ModelState, change: (s: Connectors) => Connectors) => set(m, IDS.set, ok(connectorSettingValues(change(structuredClone(connectorSetOf(m.elements, m.elements[IDS.set]!)!.settings) as Connectors))));
/** Chosen again for the loads as they now are, as the kit does it. */
const chosen = (m: ModelState) => connectors(m, (s) => ({ ...s, connections: s.connections.map(({ chosenFor: _, ...c }) => { const signature = connectorOptions(m.elements, m.elements[IDS.set]!, c.id)?.find((o) => o.productId === c.product)?.signature; return { ...c, ...(signature ? { chosenFor: signature } : {}) }; }) }));

const [, , westUp = "", eastUp = ""] = H.upperWalls, [south = "", north = "", west = "", east = ""] = H.lowerWalls;
const model = (holes: boolean): ModelState => run({ modelId: "path", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 12 * 304.8 } as Command,
  record("asce7", "ASCE 7", "2022"), record("nds", "NDS", "2018"), record("sdpws", "SDPWS", "2021"),
  ...showcaseGravityTransfer().filter((c) => holes || !("elementId" in c && (c.elementId === H.door || c.elementId === H.window))), ...showcaseRoofUplift()]);

const buildWhole = (): ModelState => {
  const wood = { fb: 900, fv: 180, ft: 575, e: 1_600_000, emin: 580_000, cd: 1.6, source: src };
  let m = uplift(model(false), (s) => ({
    ...s, lateral: { ...s.lateral!, upliftBy: "ties" }, footings: { ...s.footings!, soilDepthFt: 3 },
    members: [...s.members!.filter((x) => x.id !== "HEADERS" && x.id !== "JAMBS"), { id: "FLOOR POSTS", on: { framing: H.floorFraming, posts: "all" }, section: { thicknessIn: 3.5, depthIn: 3.5 }, ...wood },
      { id: "GABLE STUDS", on: { walls: [westUp, eastUp, west, east], part: "studs" }, section: { thicknessIn: 5.5, depthIn: 5.5 }, ...wood, studSpacingIn: 16, facePsf: 26 },
      { id: "GABLE PLATES", on: { walls: [westUp, eastUp, west, east], part: "top_plate" }, section: { thicknessIn: 1.5, depthIn: 5.5, plies: 2 }, ...wood, cfu: 1.15, studSpacingIn: 16 }],
    footingStrength: [{ footings: [...H.footings], hogLbFt: 9000, sagLbFt: 9000, shearLb: 4000, basis: "asd", source: src }],
  } as RoofUpliftInput));
  // The floor has a stair opening. Supply the corner tie checked by the lateral pack too.
  m = lateral(m, (s) => ({ ...s, diaphragms: s.diaphragms.map((d) => ({ ...d, openingTie: { lb: 5000, source: src } })) } as Lateral));
  const joints = roofUpliftOf(m.elements, m.elements[IDS.uplift]!)!.joints.filter((j) => j.worst.net > 2.2), by = new Map<string, { framing: string; end: "a" | "b" | "top" | "base"; members: string[] }>();
  for (const j of joints) if (j.kind === "member_end" || j.kind === "post_top" || j.kind === "post_base") {
    const at = j.id.split("/"), ridge = at[1]!.startsWith("RB"), end = j.kind === "post_top" ? "top" : j.kind === "post_base" ? "base" : (at[2] as "a" | "b"), k = `${at[0]}|${end}|${ridge}`;
    (by.get(k) ?? by.set(k, { framing: at[0]!, end, members: [] }).get(k)!).members.push(at[1]!);
  }
  const anchorage = { basis: "asd" as const, up: 4500, source: src }, chords = checksOf(m).chords.filter((c) => c.worst.net > 0).map((c) => c.chord);
  const connections: ConnectorConnection[] = [
    ...[...by.values()].flatMap((x, i) => [...Array(Math.ceil(x.members.length / 100)).keys()].map((n): ConnectorConnection => ({ id: `E${i}-${n}`, at: { framing: x.framing, members: [...new Set(x.members)].slice(n * 100, n * 100 + 100), end: x.end }, product: x.end === "top" || x.end === "base" || x.framing === H.floorFraming || x.members.every((n) => n.startsWith("RB")) || x.end === "b" ? "POST" : "END", ...(x.end === "base" ? { anchorage } : {}) }))),
    { id: "GT", at: { uplift: IDS.uplift, walls: [west, east], end: "top" }, product: "POST" }, { id: "GB", at: { uplift: IDS.uplift, walls: [west, east], end: "base" }, product: "POST", anchorage },
    { id: "HD", at: { lateral: IDS.lateral, chords }, product: "HOLD-DOWN", anchorage },
  ];
  const strap = (lb: number, use: "strap" | "roof_to_wall") => ({ origin: "engineer" as const, model: `S-${use}`, source: src, use: [use], basis: "asd" as const, capacities: [{ direction: "up" as const, lb, duration: 1.6 }, ...(use === "strap" ? [{ direction: "down" as const, lb: 14_000, duration: 0.9 }] : [])], fasteners: [{ into: "each member", type: "16d", count: 20 }], limits: { slopeDeg: 45 } });
  m = connectors(m, (s) => ({ ...s, library: { ...s.library, END: strap(1500, "roof_to_wall"), POST: strap(3000, "strap") }, connections } as Connectors));
  return chosen(m);
};
let whole: ModelState;
beforeAll(() => { whole = buildWhole(); });
const lb = (n: number) => n / LB;

describe("two stories of shear walls with the roof's uplift", () => {
  it("draws both jamb ties into the studs without obstructing the opening", () => {
    const house = model(true);
    const m = run(house, showcaseRoofUpliftConnectors(house));
    withModelStatePacks(m, () => {
      const joints = roofUpliftOf(m.elements, m.elements[IDS.uplift]!)!.joints;
      const jambs = joints.filter((j) => j.kind === "wall_base" && j.in === south && j.jamb).sort((a, b) => a.at.x - b.at.x);
      expect(jambs.map((j) => j.dir.x)).toEqual([-1, 1]);
      const ties = connectorSetOf(m.elements, m.elements[IDS.set]!)!.connections.find((c) => c.id === "UP4")!;
      for (const jamb of jambs) expect(ties.points).toContainEqual(expect.objectContaining({ at: jamb.at, dir: jamb.dir }));
      const engine = new LintEngine();
      engine.build(m);
      const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: DOOR_CLEARANCE_RULES });
      expect(findings.filter((f) => f.elementIds.includes(IDS.set))).toEqual([]);
    });
  });

  it("places all connectors without reading the NDS version and still pairs roof loads for design", () => {
    const nds = whole.elements["det-nds"]!;
    let read = false;
    const elements = { ...whole.elements, "det-nds": { ...nds, get version() { read = true; return nds.version; } } };
    const setEl = whole.elements[IDS.set]!;
    const solids = classSolidsOf(setEl, { elements, floorMm: 0 }, activeClassRegistry());
    expect(read).toBe(false);
    const { connections } = connectorSetOf(elements, setEl)!;
    expect(solids).toHaveLength(connections.flatMap((c) => c.points).length);
    const holdDowns = connections.find((c) => c.id === "HD")!;
    expect(holdDowns.points.some((p) => p.demands.some((d) => d.source.includes("with roof uplift")))).toBe(true);
  });
  /** The house as one free body, from the numbers typed into it alone: 2,400 lb at the roof plate, 20 ft up, and 2,600 lb at the deck, 12 ft up. */
  const MOMENT = 2400 * 240 + 2600 * 144; // lb-in = 950,400
  /** Every pull of the overturning on the foundations. */
  const tipped = (m: ModelState, dir: "x" | "y", reversed: boolean) => {
    const at = checksOf(m).chords.filter((c) => c.to.kind !== "segment").flatMap((c) => c.forces.filter((f) => f.kind === "wind" && f.name.includes(`${dir}-wind`) && f.name.endsWith("reversed") === reversed).map((f) => ({ up: lb(f.overturning), })));
    return { up: at.reduce((t, p) => t + p.up, 0), at };
  };
  it.each([["stacked", false], ["not stacked, over a door", true]] as const)("balance the wind on the whole house, walls %s", (_, holes) => {
    const m = holes ? model(true) : whole;
    for (const dir of ["x", "y"] as const) for (const back of [false, true]) {
      const t = tipped(m, dir, back);
      expect(Math.abs(t.up)).toBeLessThan(0.5);
      if (holes) continue;
      // Stacked: both walls in this direction are one arm wide, 282 in. in x and 271 in y.
      const lifts = t.at.filter((p) => p.up > 0).reduce((n, p) => n + p.up, 0);
      expect(lifts).toBeCloseTo(MOMENT / (dir === "x" ? 288 - 6 : 277 - 6), 0);
    }
  });
  it("balance the wind on walls that don't stack, each length about its own chords", () => {
    // Each length's couple is its own arm by its chords' force; added over the lengths and lines they are the house's moment.
    const m = model(true), l = lateralSystemOf(m.elements, m.elements[IDS.lateral]!)!, c = checksOf(m).chords, gap = 10; // in., 144 less the lower walls' 134.
    const lineAt = (id: string) => l.lineResults.find((x) => x.lineId === id && x.caseId === "x-wind")!.force / LB;
    let total = 0;
    for (const s of l.segments.filter((x) => x.counted && ["RA", "RB", "FA", "FB"].includes(x.lineId))) {
      const own = (end: "start" | "end") => lb(c.find((x) => x.chord === `${s.id}:${end}`)!.forces.find((f) => f.name === "W1 X with x-wind")!.overturning);
      const above = c.filter((x) => x.to.kind === "segment" && x.to.id === s.id), arm = s.lengthMm / 25.4 - 6, down = (end: "start" | "end") => above.filter((x) => Math.hypot(x.at.x - s[end === "start" ? "a" : "b"].x, x.at.y - s[end === "start" ? "a" : "b"].y) < 400).reduce((n, x) => n + lb(x.forces.find((f) => f.name === "W1 X with x-wind")!.overturning), 0);
      const couple = (own("start") - down("start") - own("end") + down("end")) / 2;
      const lower = s.baseZ < 1000, h = lower ? 134 + gap : 96;
      expect(couple * arm).toBeCloseTo(lineAt(s.lineId) * s.share * h, -1);
      total += couple * arm;
    }
    // Two stories of moment, each about its own base, are the whole house's about the ground.
    expect(total).toBeCloseTo(MOMENT, -2);
  });
  it("don't hold a post down with wall that is nowhere near it", () => {
    // The end ridge post lands on the gable wall: 0.6 of the wind less 0.6 of its dead load, less 24 in. of the 64 plf wall, not all 23 ft of it on two stories.
    const j = checksOf(whole).uplift.joints.filter((x) => x.in === west && x.worst.net > 0), top = j.find((x) => x.kind === "wall_top")!, base = j.find((x) => x.kind === "wall_base")!;
    expect(j).toHaveLength(2);
    expect(lb(top.worst.net - base.worst.net)).toBeCloseTo(0.6 * 64 * 2, 1);
    // All of the wall's weight still stands on the footing: 64 plf by 23.08 ft, two stories.
    expect(checksOf(whole).uplift.solved[0]!.result.walls.find((x) => x.id === west)!.leaving.reduce((n, l) => n + lb(l.load.dead), 0) - 1735 / 3).toBeCloseTo(64 * (277 / 12) * 2, -1);
  });
  it("say so where a chord lands part way along a wall", () => {
    const m = model(true), p = pathOf(m);
    expect(checksOf(m).chords.filter((c) => c.to.kind === "through_wall")).toHaveLength(2);
    expect(p.unresolved.join(" ")).toMatch(/not on a shear wall's end/);
    expect(p.complete).toBe(false);
  });
  it.each(["ties", "hold_downs"] as const)("use each pound of dead load once, %s taking the studs", (by) => {
    const m = uplift(model(false), (s) => ({ ...s, lateral: { ...s.lateral!, upliftBy: by }, ...(by === "hold_downs" ? { sheathing: undefined } : {}) } as RoofUpliftInput));
    const c = checksOf(m), r = c.uplift;
    for (const [wall, name, wind] of [[south, "W1 X", "W1 X with x-wind"], [north, "W1 X", "W1 X with x-wind"], [west, "W1 Y SITE", "W1 Y SITE with y-wind"]] as const) {
      const all = r.solved.find((x) => x.name === name)!.result.walls.find((x) => x.id === wall)!.leaving.reduce((n, l) => n + 0.6 * l.load.snow + l.load.roof_live - 0.6 * l.load.dead, 0);
      const chords = c.chords.filter((x) => x.wallId === wall).reduce((n, x) => n + x.forces.find((f) => f.name === wind)!.uplift, 0);
      const ties = by === "ties" ? r.joints.filter((j) => j.in === wall && j.kind === "wall_base").reduce((n, j) => n + Math.max(0, j.forces.find((f) => f.case === name)?.net ?? 0), 0) : 0;
      expect(lb(chords + ties)).toBeCloseTo(lb(all), 1);
    }
  });
  it("don't let a connector's demand at the other load level through", () => {
    expect(pathOf(whole).unresolved.join(" ")).not.toMatch(/LRFD/);
    const m = chosen(connectors(whole, (c) => ({ ...c, connections: c.connections.map((x) => (x.id === "GT" ? { ...x, demands: [{ direction: "up", lb: 1, basis: "lrfd", timeEffect: 1, source: src }] } : x)) } as Connectors))), p = pathOf(m);
    expect(p.unresolved.join(" ")).toMatch(/a demand on it is LRFD, not this set's level/);
    expect(p.complete).toBe(false);
  });
  it("lose nothing on the way down", () => { for (const m of [whole, model(true)]) for (const b of checksOf(m).balance) expect(Math.abs(lb(b.residual))).toBeLessThan(0.5); });
  it("bend the footing as a strip cut into slices does", () => {
    // A second method: 26 ft of footing 2 ft wide and 10 in. thick under 3 ft of soil as 26,000 slices, the soil's straight line found from two sums.
    const c = checksOf(whole), f = c.footings.find((x) => x.label === "S611-F2")!, ft = (x: number) => (x - 880_000) / 304.8 + 1, plf = 0.6 * 2 * ((10 / 12) * 145 + 300), n = 26_000, dx = 26 / n, worst = { hogging: 0, sagging: 0, footing_shear: 0 };
    for (const [name, wind] of [["W1 X", "W1 X with x-wind"], ["W1 X", "W1 X with x-wind reversed"], ["W1 Y SITE", "W1 Y SITE with y-wind"], ["W1 Y SITE", "W1 Y SITE with y-wind reversed"]] as const) {
      const solved = c.uplift.solved.find((x) => x.name === name)!, on = H.footings[1];
      const pulls = [...solved.result.edges.filter((e) => e.toKind === "foundation" && e.to === on).map((e) => ({ x: ft(e.at.x), up: lb(0.6 * e.load.snow - 0.6 * e.load.dead) })), ...c.chords.filter((x) => x.to.id === on).flatMap((x) => x.forces.filter((k) => k.name === wind).map((k) => ({ x: ft(x.at.x), up: lb(k.overturning) })))].sort((a, b) => a.x - b.x);
      // Half the building's 5,000 lb goes to each long wall, near enough: the stair hole moves 31 lb. It comes in at the top of the 10 in. of concrete.
      const tip = /x-wind/.test(wind) ? (/reversed/.test(wind) ? -1 : 1) * f.items.find((k) => k.what === "sliding")!.demand * (10 / 12) : 0;
      const load = plf * 26 - pulls.reduce((t, p) => t + p.up, 0), e = (plf * 26 * 13 - pulls.reduce((t, p) => t + p.up * p.x, 0) + tip) / load - 13, q = (x: number) => (load / 26) * (1 + (12 * e * (x - 13)) / 26 ** 2);
      expect(Math.min(q(0), q(26))).toBeGreaterThan(0);
      let [v, m, k] = [0, 0, 0];
      for (let i = 0; i < n; i++) {
        const x = (i + 0.5) * dx;
        v += (q(x) - plf) * dx;
        while (k < pulls.length && pulls[k]!.x <= (i + 1) * dx) v += pulls[k++]!.up;
        m += v * dx + tip / n;
        worst.hogging = Math.max(worst.hogging, -m / 2); worst.sagging = Math.max(worst.sagging, m / 2); worst.footing_shear = Math.max(worst.footing_shear, Math.abs(v) / 2);
      }
      expect(Math.abs(m)).toBeLessThan(12);
    }
    for (const [what, demand] of Object.entries(worst)) expect([what, Math.abs(f.items.find((k) => k.what === what)!.demand / demand - 1) < 0.01]).toEqual([what, true]);
  });
});

describe("the path is resolved only when every link is", () => {
  const unresolved = (m: ModelState) => { const p = pathOf(m); return { complete: p.complete, text: p.unresolved.join(" ") + p.links.filter((l) => l.status !== "ok" && l.status !== "stated").map((l) => ` [${l.step} ${l.what}: ${l.status}]`).join(""), findings: [...p.checks.findings, ...p.checks.uplift.findings].map((f) => f.code).join(" ") }; };
  it("resolves with all of them there, and says what each rests on", () => {
    const p = pathOf(whole);
    expect(p.unresolved).toEqual([]);
    expect(p.complete).toBe(true);
    expect(new Set(p.links.map((l) => l.step))).toEqual(new Set(["load", "member", "seat", "joint", "wall", "hold_down", "footing"]));
    for (const l of p.links) { expect(l.by || l.step === "member").toBeTruthy(); if (l.ratio !== null) expect([l.what, l.basis]).toEqual([l.what, "asd"]); }
  });
  type Row = readonly [string, (m: ModelState) => ModelState, RegExp];
  const drop = <K extends keyof RoofUpliftInput>(key: K): ((m: ModelState) => ModelState) => (m) => uplift(m, (s) => ({ ...s, [key]: undefined }));
  const first = <K extends "sheathing" | "solePlates" | "footingStrength">(key: K, over: object) => (m: ModelState) => uplift(m, (s) => ({ ...s, [key]: s[key]!.map((x, i) => (i ? x : { ...x, ...over })) } as RoofUpliftInput));
  const type = (over: object) => (m: ModelState) => lateral(m, (s) => ({ ...s, wallTypes: { SW1: { ...s.wallTypes.SW1!, ...over } } } as Lateral));
  const without = (id: string) => (m: ModelState): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([k]) => k !== id)) as ModelState["elements"] });
  const one = (id: string, change: (c: ConnectorConnection) => ConnectorConnection) => (m: ModelState) => connectors(m, (s) => ({ ...s, connections: s.connections.map((c) => (c.id === id ? change(c) : c)) }));
  it.each([false, true])("keeps GB's missing anchor visible with a separate overload: %s", (overloaded) => {
    const m = chosen(one("GB", ({ anchorage: _, ...c }) => overloaded ? {
      ...c, demands: [{ direction: "down", lb: 20_000, basis: "asd", duration: 0.9, source: src }],
    } : c)(whole));
    const connector = connectorSetOf(m.elements, m.elements[IDS.set]!)!.connections.find((c) => c.id === "GB")!;
    expect(connector.choice).toBe("current");
    expect(connector.status).toBe(overloaded ? "over" : "incomplete");
    const p = pathOf(m);
    expect(p.complete).toBe(false);
    expect(p.unresolved.join(" ")).toMatch(/anchor/i);
  });
  it.each([[1, false], [1, true], [4500, false], [4500, true]] as const)("checks GB's %i lb anchor independently of downward overload %s", (up, overloaded) => {
    const m = chosen(one("GB", (c) => ({
      ...c, anchorage: { up, basis: "asd", source: src },
      ...(overloaded ? { demands: [{ direction: "down" as const, lb: 20_000, basis: "asd" as const, duration: 0.9 as const, source: src }] } : {}),
    }))(whole));
    const connector = connectorSetOf(m.elements, m.elements[IDS.set]!)!.connections.find((c) => c.id === "GB")!;
    expect(connector.choice).toBe("current");
    expect(connector.status).toBe(overloaded ? "over" : up === 1 ? "incomplete" : "ok");
    const p = pathOf(m);
    expect(p.complete).toBe(up === 4500);
    expect(p.unresolved.some((why) => why.includes("anchorage's stated 1 lb"))).toBe(up === 1);
    for (const point of connector.points) {
      const lifted = connector.checks.some((k) => k.point === point.id && k.demand.direction === "up" && k.demand.lb > up);
      expect(connector.openByPoint[point.id]?.some((why) => why.includes("anchorage's stated 1 lb")) ?? false).toBe(lifted);
    }
  });
  const rows: readonly Row[] = [
    ["the stair opening tie", (m) => lateral(m, (s) => ({ ...s, diaphragms: s.diaphragms.map(({ openingTie: _, ...d }) => d) } as Lateral)), /opening tie/],
    ["the lateral system", without(IDS.lateral), /./], ["the connector set", without(IDS.set), /no connector is on them/], ["the pairing", drop("lateral"), /no lateral system is paired/],
    ["the footings' values", drop("footings"), /no weight or soil values/], ["the footings' strength", drop("footingStrength"), /own bending/], ["the member checks", drop("members"), /no member check/],
    ["the panels", drop("sheathing"), /no connector is on them/], ["the bottom plates' detail", drop("solePlates"), /across its grain/],
    ["a case's direction", (m) => uplift(m, (s) => ({ ...s, cases: s.cases!.map(({ direction: _, ...c }, i) => (i ? { ...c, ...(_ ? { direction: _ } : {}) } : c)) } as RoofUpliftInput)), /errors/],
    ["the wind in y", (m) => uplift(m, (s) => ({ ...s, cases: s.cases!.filter((c) => c.direction !== "y") })), /wind in y is paired with no uplift case/],
    ["one way of the wind", (m) => uplift(m, (s) => ({ ...s, cases: s.cases!.map((c) => (c.direction === "x" ? { ...c, sense: "stated" as const } : c)) })), /wind in x, reversed, is paired with no uplift case/],
    ["components and cladding", (m) => uplift(m, (s) => ({ ...s, cases: s.cases!.filter((c) => c.method !== "components") })), /No components and cladding case/],
    ["the site's risk category under tornado loads", (m) => uplift(m, (s) => ({ ...s, site: { ...s.site!, riskCategory: "III" } })), /Tornado loads .* may apply/],
    ["tornado loads that do apply", (m) => uplift(m, (s) => ({ ...s, site: { ...s.site!, riskCategory: "III", tornado: { prone: true, speedMph: 100, source: src } } })), /Tornado loads .* apply and are not worked out/],
    ["the NDS record", without("det-nds"), /./], ["the SDPWS record", without("det-sdpws"), /SDPWS/],
    ["friction", (m) => uplift(m, (s) => { const { friction: _, ...f } = s.footings!; return { ...s, footings: f }; }), /state the friction/], ["the allowable soil pressure", (m) => uplift(m, (s) => { const { allowablePsf: _, ...f } = s.footings!; return { ...s, footings: f }; }), /allowable bearing pressure/],
    ["the bolts' strength at the other level", first("solePlates", { bolt: { diaIn: 0.625, spacingIn: 24, upLb: 1400, basis: "strength", source: src } }), /stated as strength/], ["the plate's washers", first("solePlates", { washer: undefined }), /plate washers/], ["the plate's Fc-perp", first("solePlates", { fcPerp: undefined }), /Fc-perp/],
    ["the footing's strength at the other level", first("footingStrength", { basis: "strength" }), /stated as strength/], ["one footing's strength", (m) => uplift(m, (s) => ({ ...s, footingStrength: s.footingStrength!.map((x) => ({ ...x, footings: x.footings.slice(1) })) })), /own bending.*F1/],
    ["the panels' edge distance", first("sheathing", { edgeIn: 0.5 }), /3\/4 for one row/], ["the lower story's panels", (m) => uplift(m, (s) => ({ ...s, sheathing: s.sheathing!.slice(0, 1) })), /4.4.1.7/],
    ["the walls' unit shear", type({ unitShear: undefined }), /./], ["the sill's anchorage in shear", type({ sillAnchorage: undefined }), /sill anchorage/], ["the diaphragms' allowable", (m) => lateral(m, (s) => ({ ...s, diaphragms: s.diaphragms.map(({ allowable: _, ...d }) => d) } as Lateral)), /diaphragm/],
    ["the lateral system's level", (m) => lateral(m, (s) => ({ ...s, basis: { basis: "strength", source: src } })), /strength level/],
    ["a hold-down's anchor", one("HD", ({ anchorage: _, ...c }) => c), /Hold-down at/], ["a hold-down's fresh choice", one("HD", (c) => ({ ...c, chosenFor: "old" })), /chosen for other loads/],
    ["a product at the other level", (m) => chosen(connectors(m, (s) => ({ ...s, library: { ...s.library, POST: { ...s.library!.POST!, basis: "lrfd", capacities: [{ direction: "up", lb: 9000, timeEffect: 1 }] } } }) as Connectors)), /ASD and the product's values are LRFD/],
    ["loads that changed after the products were chosen", (m) => uplift(m, (s) => ({ ...s, cases: s.cases!.map((c) => (c.name === "W1 X" ? { ...c, roofs: c.roofs.map((r) => ({ ...r, psf: 30 })) } : c)) } as RoofUpliftInput)), /chosen for other loads/],
  ];
  it.each(rows)("not without %s", (_, change, words) => {
    const r = unresolved(change(whole));
    expect(r.complete).toBe(false);
    expect(r.text).toMatch(words);
  });
  it("not without any one connection, member check, panel or plate", () => {
    const s = stated(whole), ids = connectorSetOf(whole.elements, whole.elements[IDS.set]!)!.settings.connections.map((c) => c.id), idle: string[] = [];
    for (const id of ids) if (unresolved(connectors(whole, (x) => ({ ...x, connections: x.connections.filter((c) => c.id !== id) }))).complete) idle.push(id);
    for (const x of s.members!) if (unresolved(uplift(whole, (y) => ({ ...y, members: y.members!.filter((z) => z.id !== x.id) }))).complete) idle.push(x.id);
    for (const key of ["sheathing", "solePlates"] as const) s[key]!.forEach((_, i) => { if (unresolved(uplift(whole, (y) => ({ ...y, [key]: y[key]!.filter((__, k) => k !== i) } as RoofUpliftInput))).complete) idle.push(`${key} ${i}`); });
    expect(idle).toEqual([]);
  });
  it("not with any one link too weak", () => {
    const weak: readonly Row[] = [
      ["members", (m) => uplift(m, (s) => ({ ...s, members: s.members!.map((x) => (x.id === "RAFTERS" ? { ...x, fb: 200 } : x)) } as RoofUpliftInput)), /member bending up: over/],
      ["seat", (m) => uplift(m, (s) => ({ ...s, bearing: s.bearing!.map((x) => ({ ...x, fcPerp: 200 })) })), /seat .*: over/],
      ["panels", first("sheathing", { nominal: { plf: 280, source: src } }), /wall panels .*: over/],
      ["bolts", first("solePlates", { bolt: { diaIn: 0.625, spacingIn: 24, upLb: 100, basis: "asd", source: src } }), /wall bolts .*: over/],
      ["shear walls", type({ unitShear: { wind: { plf: 100, source: src }, seismic: { plf: 350, source: src } } }), /shear walls: unit shear: over/],
      ["footing", first("footingStrength", { hogLbFt: 1500 }), /footing .*top pulled: over/],
      ["hold-down", (m) => connectors(m, (s) => ({ ...s, library: { ...s.library, "HOLD-DOWN": { ...s.library!["HOLD-DOWN"]!, capacities: [{ direction: "up", lb: 600, duration: 1.6 }] } } }) as Connectors), /hold_down .*: over/],
      ["joint", (m) => connectors(m, (s) => ({ ...s, library: { ...s.library, END: { ...s.library!.END!, capacities: [{ direction: "up", lb: 100, duration: 1.6 }] } } }) as Connectors), /joint .*: over/],
    ];
    for (const [what, change, words] of weak) { const r = unresolved(change(whole)); expect([what, r.complete]).toEqual([what, false]); expect(r.text).toMatch(words); }
  });
  it("reads the same in metric, and a set stored before any of it is read as it was", () => {
    const p = upliftLoadPathOf(whole.elements, whole.elements[IDS.uplift]!, "metric")!;
    expect(p.complete).toBe(true);
    expect(p.links.map((l) => l.ratio)).toEqual(pathOf(whole).links.map((l) => l.ratio));
    const old = uplift(whole, ({ sheathing: _a, solePlates: _b, bearing: _c, footingStrength: _d, ...s }) => ({ ...s, cases: s.cases!.map(({ direction: _, ...c }) => c), lateral: { ...s.lateral!, pairs: [{ case: "W1 X", direction: "x" }, { case: "W1 Y SITE", direction: "y" }] } } as RoofUpliftInput));
    expect(Object.keys((old.elements[IDS.uplift] as { values: object }).values)).not.toContain("struct.roof_uplift_details");
    expect(checksOf(old).chords.map((c) => c.worst.overturning)).toEqual(checksOf(whole).chords.map((c) => c.worst.overturning));
  });
});
