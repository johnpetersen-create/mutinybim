/**
 * @jest-environment node
 *
 * A landing is as wide as its door and starts at the wall's real face. Steel that ended beside the door was an error in
 * the strip added at each jamb, and a door set nearer one face of its wall shifted both landings with it. Everything
 * that really stands in the doorway or its landing must still be reported.
 */
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DOOR_CLEARANCE_RULE, DOOR_CLEARANCE_RULES, DOOR_LANDING_SIDE_RULE, EXTERIOR_DOOR_LANDING_RULE } from "../src";

const IN = 25.4;
type Box = readonly [x0: number, x1: number, y0: number, y1: number, z0: number, z1: number];
interface Setup {
  /** Where across its wall the door is set, in. (+ is +y). */
  readonly fill?: number;
  readonly exterior?: boolean;
  readonly allowanceIn?: number;
}

/**
 * A 10 in. wall along x at y = 0 with a 36 x 80 in. door from x = 102 to 138, all in inches. The leaf swings to +y.
 * `box` is a beam that fills it, running along x.
 */
function check([x0, x1, y0, y1, z0, z1]: Box, { fill = 0, exterior = true, allowanceIn }: Setup = {}): string[] {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  let model: ModelState = { modelId: "door-landing-width", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
  const y = ((y0 + y1) / 2) * IN;
  const commands: Command[] = [
    { type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 240 * IN, y: 0 } }, size: { thicknessMm: 10 * IN, heightMm: 120 * IN } },
    { type: "create_hosted", elementId: "d1", hostId: "w1", kind: "opening", openingType: "door", s: 120 * IN, side: 1, size: { widthMm: 36 * IN, heightMm: 80 * IN }, mark: "D1",
      values: { "architecture.is_external": exterior, "opening.fill_offset_mm": fill * IN } } as Command,
    { type: "create_element", elementId: "s1", levelId: "L1", kind: "beam", placement: { kind: "line", start: { x: x0 * IN, y }, end: { x: x1 * IN, y } }, size: { widthMm: (y1 - y0) * IN, depthMm: (z1 - z0) * IN } },
    { type: "set_element_placement", elementId: "s1", placement: { kind: "line", levelId: "L1", start: { x: x0 * IN, y }, end: { x: x1 * IN, y }, lateral: "center", vertical: "bottom", startOffsetMm: z0 * IN, endOffsetMm: z0 * IN } },
  ];
  for (const command of commands) {
    const at: ModelState = model;
    const done = withUpgradePolicy(() => true, () => executeCommand(at, command));
    if (!done.ok) throw new Error(done.error.message);
    model = done.model;
  }
  const engine = new LintEngine();
  engine.build(model);
  const params = allowanceIn === undefined ? {} : { rule_overrides: Object.fromEntries(DOOR_CLEARANCE_RULES.map((id) => [id, { params: { width_allowance_in: allowanceIn } }])) };
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination", ...params }, onlyRules: DOOR_CLEARANCE_RULES }).map((f) => `${f.rule} ${f.severity}: ${f.message}`);
}

/** On the -y side, away from the swing: 1 in. proud of the wall's face at y = -5. */
const sill = (x0: number, x1: number): Box => [x0, x1, -6, 0, 0, 2.5];
const error = (where: string) => [expect.stringMatching(new RegExp(`^${EXTERIOR_DOOR_LANDING_RULE} error: Door D1 \\(exterior\\): .* is in its ${where} below the head`))];
const NOTE = (inches: string) => [`${DOOR_LANDING_SIDE_RULE} info: Door D1 (exterior): "s1" stands 0'-${inches} outside the door's width, beside its landing`];

describe("the width of a door's landing", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("notes steel beside the door, and is an error once the steel runs into the door's width", () => {
    expect(check(sill(140, 200))).toEqual(NOTE('2"'));
    expect(check(sill(40, 100))).toEqual(NOTE('2"'));
    expect(check(sill(132, 200))).toEqual(error("landing"));
    expect(check(sill(136, 200))).toEqual(error("landing"));
    // Across the whole landing, 2 ft out.
    expect(check([60, 180, -31, -27, 36, 40])).toEqual(error("landing"));
  });

  it("allows rounding at the solid wall beside a jamb but catches a real projection", () => {
    expect(check([140, 200, -5.01, 0, 0, 2.5])).toEqual([]);
    expect(check([140, 200, -5.25, 0, 0, 2.5])).toEqual(NOTE('2"'));
  });

  it("says nothing past the allowance, or at all when it is 0, and never makes the strip an error", () => {
    expect(check(sill(142, 200))).toEqual([]);
    expect(check(sill(140, 200), { allowanceIn: 0 })).toEqual([]);
    expect(check(sill(142, 200), { allowanceIn: 6 })).toEqual(NOTE('4"'));
    expect(check(sill(132, 200), { allowanceIn: 0 })).toEqual(error("landing"));
  });

  it("warns, and not only notes, at an interior door", () => {
    expect(check(sill(132, 200), { exterior: false })).toEqual([expect.stringMatching(new RegExp(`^${DOOR_CLEARANCE_RULE} warning: Door D1: .* is in its landing`))]);
    expect(check(sill(140, 200), { exterior: false })).toEqual([expect.stringMatching(new RegExp(`^${DOOR_LANDING_SIDE_RULE} info: Door D1: `))]);
  });
});

describe("where a door's landing starts", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("is the wall's real face, wherever across the wall the door is set", () => {
    // Just past a 44 in. landing measured from the face at y = -5.
    const past: Box = [110, 130, -53, -50, 36, 40], inside: Box = [110, 130, -53, -48, 36, 40];
    for (const fill of [0, 3, -3]) {
      expect([fill, check(past, { fill })]).toEqual([fill, []]);
      expect([fill, check(inside, { fill })]).toEqual([fill, error("landing")]);
      // 1.5 in. proud of the face, on the floor.
      expect([fill, check([110, 130, -6.5, -5, 1, 3], { fill })]).toEqual([fill, error("landing")]);
    }
  });

  it("still reports steel in the doorway that stays inside the wall's thickness", () => {
    for (const fill of [0, 3, -3]) expect([fill, check([110, 200, -4, -2, 1.5, 4], { fill })]).toEqual([fill, error("(?:leaf swing|doorway)")]);
    // Inside the wall, the outer 2 in. at a jamb is where the frame stands. 3 in. in is the clear width.
    expect(check([137, 200, -4, -2, 1.5, 4])).toEqual([]);
    expect(check([135, 200, -4, -2, 1.5, 4])).toEqual(error("doorway"));
    // The same steel beside the doorway, over the head, and under the floor.
    expect(check([138, 200, -4, -2, 1.5, 4])).toEqual([]);
    expect(check([60, 200, -4, -2, 81, 88])).toEqual([]);
    expect(check([60, 200, -4, -2, -4, 0.5])).toEqual([]);
  });
});
