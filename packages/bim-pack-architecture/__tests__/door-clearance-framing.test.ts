/**
 * @jest-environment node
 *
 * Wood framing settings are components whose outline is the wall or floor they frame. A floor's covers every door on
 * its level and a wall's crosses the landing of a door in the wall beside it, but the framing itself is inside them.
 */
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DOOR_CLEARANCE_RULES } from "../src";

const FT = 304.8;

function modelWith(category: string): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  let model: ModelState = { modelId: "door-framing", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 12 * FT, y: 0 } }, size: { thicknessMm: 140, heightMm: 9 * FT } },
    { type: "create_hosted", elementId: "d1", hostId: "w1", kind: "opening", openingType: "door", s: 6 * FT, side: 1, size: { widthMm: 3 * FT, heightMm: 80 * 25.4 }, mark: "D1" } as Command,
    { type: "create_element", elementId: "c1", levelId: "L1", kind: "component", category, placement: { kind: "point", position: { x: 6 * FT, y: 5 * FT }, rotationDeg: 0 }, size: { widthMm: 12 * FT, depthMm: 10 * FT } } as Command,
  ];
  for (const command of commands) {
    const at: ModelState = model;
    const done = withUpgradePolicy(() => true, () => executeCommand(at, command));
    if (!done.ok) throw new Error(done.error.message);
    model = done.model;
  }
  return model;
}

const flagged = (category: string): readonly string[] => {
  const engine = new LintEngine();
  engine.build(modelWith(category));
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: DOOR_CLEARANCE_RULES }).flatMap((f) => f.elementIds);
};

describe("door clearance and wood framing settings", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("still reports a floor-standing component in the landing", () => {
    expect(flagged("furniture")).toContain("c1");
  });

  it.each(["wall_framing", "floor_framing", "roof_framing"])("leaves %s settings alone", (category) => {
    expect(flagged(category)).toEqual([]);
  });
});
