// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_PHASE_ID, type ModelState, type WallEndAttachment } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";
import { wallEndJunctionRule } from "../src/rules/packs/wall-end-junction";

const RULE = "wall-end-junction";

function walls(startX = 2000, startY = 100) {
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "wall", elementId: "main", levelId: "L1", size: { thicknessMm: 200 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } });
  m.ok({ type: "create_element", kind: "wall", elementId: "partition", levelId: "L1", size: { thicknessMm: 200 },
    placement: { kind: "line", start: { x: startX, y: startY }, end: { x: startX, y: 3000 } } });
  return m;
}

function bind(m: ReturnType<typeof walls>, part: WallEndAttachment["part"], end = "start") {
  m.ok({ type: "set_wall_end_attachment", wallId: "partition", end, target: { wallId: "main", part } });
}

function findings(model: ModelState) {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter(f => f.rule === RULE);
}

const metric = (model: ModelState): ModelState => ({ ...model, settings: { ...model.settings, unitSystem: "metric" } });
const said = (model: ModelState) => findings(metric(model)).map(f => f.message);
const notJoined = (part: string, why: string) => `The start of this wall does not join the ${part} of its intended wall: ${why}.`;

describe("explicit wall end to wall junction", () => {
  it.each([
    [0, 0, "start"], [4000, 0, "end"], [2000, 100, "face"],
  ] as const)("accepts the specified part at (%i,%i) and detects a different part", (x, y, part) => {
    const m = walls(x, y);
    bind(m, part);
    expect(findings(m.head)).toEqual([]);
    const wrong = part === "face" ? "start" : "face";
    bind(m, wrong);
    const [hit, ...rest] = findings(m.head);
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ elementIds: ["main", "partition"], message: expect.stringContaining(wrong) });
    expect(hit?.fix).toBeUndefined();
  });

  it("takes an end a hair past half a wall from the other's end as meeting that end, not its side", () => {
    // 100.3 mm from the main wall's start, and within its side. The walls are 200 mm thick.
    const m = walls(60.5, 80);
    bind(m, "start");
    expect(findings(m.head)).toEqual([]);
    bind(m, "face");
    expect(said(m.head)).toEqual([notJoined("face", "it meets that wall's start instead")]);
    // At 100.6 mm it is against the side.
    const side = walls(61, 80);
    bind(side, "face");
    expect(findings(side.head)).toEqual([]);
  });

  it("reports a 30 mm gap after only the receiving wall changes, including in an incremental check", () => {
    const m = walls();
    bind(m, "face");
    const initial = m.head;
    const engine = new LintEngine();
    engine.build(initial);
    m.ok({ type: "set_element_thickness", elementIds: ["main"], thicknessMm: 140 });
    engine.advance(m.head, ["main"]);
    const incremental = engine.run({ box: null, documents: [], changed: ["main"] }, { config: DEFAULT_LINT_CONFIG, previous: initial });
    const saved = findings(JSON.parse(JSON.stringify(m.head)));
    expect(saved).toHaveLength(1);
    expect(incremental.filter(f => f.rule === RULE)).toEqual(saved);
    expect(saved[0]?.at.level).toBe("Level 1");
    expect(saved[0]!.at.y_ft * 304.8).toBeCloseTo(100, 2);
    expect(said(m.head)).toEqual([notJoined("face", "it is 30 mm away")]);
    m.ok({ type: "set_wall_end_attachment", wallId: "partition", end: "start", target: null });
    expect(findings(m.head)).toEqual([]);
  });

  it("keeps target-only edits scoped to the current owners, including deletion", () => {
    const m = walls(2000, 130);
    m.ok({ type: "create_element", kind: "wall", elementId: "other", levelId: "L1", size: { thicknessMm: 200 },
      placement: { kind: "line", start: { x: 0, y: 30 }, end: { x: 4000, y: 30 } } });
    bind(m, "face");
    const unrelated = jest.fn();
    const engine = new LintEngine([wallEndJunctionRule, {
      id: "another-wall-check", title: "An unrelated check", version: 1, pack: "coordination",
      severity: "warning", scope: "element", kinds: ["wall"], run: unrelated,
    }]);
    engine.build(m.head);
    const scoped = (changed: string, previous: ModelState) =>
      engine.run({ box: null, documents: [], changed: [changed] }, { config: DEFAULT_LINT_CONFIG, previous }).filter(f => f.rule === RULE);
    // 'other' touches the wall end, while its named target is 30 mm away.
    expect(scoped("main", m.head)).toHaveLength(1);
    expect(unrelated.mock.calls.map(([, wall]) => wall.id)).toEqual(["main"]);
    expect(scoped("other", m.head)).toEqual([]);
    let previous = m.head;
    m.ok({ type: "set_wall_end_attachment", wallId: "partition", end: "start", target: { wallId: "other", part: "face" } });
    engine.advance(m.head, ["partition"]);
    expect(scoped("partition", previous)).toEqual([]);

    previous = m.head;
    m.ok({ type: "delete_elements", ids: ["other"], policy: "disconnect" });
    engine.advance(m.head, ["other"]);
    expect(scoped("other", previous)).toEqual(findings(m.head));
    expect(scoped("main", previous)).toEqual([]);
  });

  it("skips a future target part or a wall reshaped into an unsupported path", () => {
    const m = walls(2000, 130);
    bind(m, "face");
    const wall = m.head.elements.partition;
    if (wall?.kind !== "wall" || !wall.endAttachments?.start) throw new Error("Missing test attachment");
    const future = { ...wall, endAttachments: { start: { ...wall.endAttachments.start, part: "future-face" } } };
    expect(findings({ ...m.head, elements: { ...m.head.elements, partition: future } })).toEqual([]);
    m.ok({ type: "set_element_placement", elementId: "main", placement: { kind: "path", levelId: "L1", start: { x: 0, y: 0 },
      segments: [{ kind: "arc", to: { x: 4000, y: 0 }, bulge: 0.2 }], startStationMm: 0, offsetMm: 0, lateral: "center" } });
    expect(findings(m.head)).toEqual([]);
  });

  it("reports both ends independently for a missing named wall, even if a different wall touches", () => {
    const m = walls();
    bind(m, "face");
    bind(m, "face", "end");
    m.ok({ type: "delete_elements", ids: ["main"], policy: "disconnect" });
    m.ok({ type: "create_element", kind: "wall", elementId: "other", levelId: "L1", size: { thicknessMm: 200 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } });
    const hits = findings(m.head);
    expect(hits).toHaveLength(2);
    expect(new Set(hits.map(hit => hit.id)).size).toBe(2);
    for (const hit of hits) {
      expect(hit.elementIds).toEqual(["main", "partition"]);
      expect(hit.message).toContain("missing target wall");
    }
  });

  it("retains a phase-hidden target and respects explicit disallow-join", () => {
    const m = walls();
    bind(m, "face");
    m.ok({ type: "set_element_phases", ids: ["main"], phaseCreated: "phase-existing", phaseDemolished: DEFAULT_PHASE_ID });
    expect(findings(m.head)).toEqual([]);
    m.ok({ type: "set_element_values", elementIds: ["partition"], values: { "join.disallow_start": true } });
    expect(findings(m.head)).toHaveLength(1);
  });

  it("says what keeps the end from its named part", () => {
    const apart = walls(0, 130);
    bind(apart, "start");
    expect(said(apart.head)).toEqual([notJoined("start", "it is 130 mm away")]);

    const corner = walls(0, 0);
    bind(corner, "face");
    expect(said(corner.head)).toEqual([notJoined("face", "it meets that wall's start instead")]);
    bind(corner, "start");
    corner.ok({ type: "set_element_values", elementIds: ["main"], values: { "join.disallow_start": true } });
    expect(said(corner.head)).toEqual([notJoined("start", "that end is set not to join")]);

    // Shortening the receiving wall to the tee turns it into a corner at that wall's end.
    const tee = walls();
    bind(tee, "face");
    tee.ok({ type: "move_line_end", elementId: "main", end: "end", to: { x: 2000, y: 0 } });
    expect(said(tee.head)).toEqual([notJoined("face", "it meets that wall's end instead")]);

    const own = walls();
    bind(own, "face");
    own.ok({ type: "set_element_values", elementIds: ["partition"], values: { "join.disallow_start": true } });
    expect(said(own.head)).toEqual([notJoined("face", "this end is set not to join")]);

    const storey = walls();
    bind(storey, "face");
    storey.ok({ type: "set_element_placement", elementId: "partition", placement: {
      kind: "line", levelId: "L2", start: { x: 2000, y: 100 }, end: { x: 2000, y: 3000 },
      startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom",
    } });
    expect(said(storey.head)).toEqual([notJoined("face", "that wall is on another level")]);
  });

  it.each(["partition", "main"])("explains a disabled join on %s at the wrong target part", (wallId) => {
    const m = walls(0, 0);
    bind(m, "face");
    m.ok({ type: "set_element_values", elementIds: [wallId], values: { "join.disallow_start": true } });
    expect(said(m.head)).toEqual([notJoined("face", "it is within reach of that wall's start, but joining is disabled")]);
  });

  it("gives the gap in the model's units", () => {
    const m = walls(2000, 130);
    bind(m, "face");
    expect(findings(m.head).map(f => f.message)).toEqual([notJoined("face", "it is 0'-1 3/16\" away")]);
  });

  it("keeps an unbound 30 mm gap quiet", () => {
    expect(findings(walls(2000, 130).head)).toEqual([]);
  });
});
