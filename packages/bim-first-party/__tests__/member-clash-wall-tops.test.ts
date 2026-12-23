// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `struct.member_clash` against a wall whose top follows a sloped roof. The
 * wall was measured to its highest point all along, so a beam over its low end
 * was an error. Now its own top is read where the beam crosses it.
 */
import { installFirstPartyAddOns } from "../src";
import type { ModelState, WallBodyPoint } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();

const IN = 25.4, FT = 304.8;
/** A 4 in 12 slope along a 40 ft wall: 8 ft at its start, 21'-4" at its end. */
const SLOPED: readonly WallBodyPoint[] = [{ atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 40 * FT, baseMm: 0, topMm: (8 + 40 / 3) * FT }];
const STEPPED: readonly WallBodyPoint[] = [{ atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 20 * FT, baseMm: 0, topMm: 8 * FT }, { atMm: 20 * FT, baseMm: 0, topMm: 16 * FT }, { atMm: 40 * FT, baseMm: 0, topMm: 16 * FT }];

/** What the rule says of a 4 x 10 in. beam across that wall, its underside at this height. */
function clashes(profile: readonly WallBodyPoint[], alongFt: number, undersideFt: number): string[] {
  const m = twoLevels("member-clash-wall-tops");
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", values: { mark: "W-1" }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 40 * FT, y: 0 } }, size: { thicknessMm: 6 * IN, heightMm: Math.max(...profile.map((p) => p.topMm)) } });
  const line = { kind: "line", start: { x: alongFt * FT, y: -8 * FT }, end: { x: alongFt * FT, y: 8 * FT } } as const;
  const top = undersideFt * FT + 10 * IN;
  m.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L1", values: { mark: "B-1" }, placement: line, size: { widthMm: 4 * IN, depthMm: 10 * IN } });
  m.ok({ type: "set_element_placement", elementId: "beam", placement: { ...line, levelId: "L1", lateral: "center", vertical: "top", startOffsetMm: top, endOffsetMm: top } });
  const wall = m.head.elements["wall"];
  if (wall?.kind !== "wall") throw new Error("Missing wall");
  // A stored body, as a roof over it or an import leaves it.
  const model: ModelState = { ...m.head, elements: { ...m.head.elements, wall: { ...wall, bodyProfile: profile } } };
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["struct.member_clash"] }).map((f) => f.message);
}

describe("struct.member_clash and a wall whose top isn't level", () => {
  it("leaves a beam over the low end alone", () => {
    // The slope is 9'-0.7" high under the beam's uphill edge at 3 ft.
    expect(clashes(SLOPED, 3, 9.2)).toEqual([]);
    expect(clashes(STEPPED, 10, 8.1)).toEqual([]);
  });

  it("still reports the same beam through the high end", () => {
    expect(clashes(SLOPED, 30, 9.2)).toEqual([expect.stringMatching(/B-1 and W-1 overlap/)]);
    expect(clashes(STEPPED, 30, 8.1)).toEqual([expect.stringMatching(/B-1 and W-1 overlap/)]);
  });

  it("still reports a beam through the low end below its top", () => {
    expect(clashes(SLOPED, 3, 4)).toHaveLength(1);
    expect(clashes(STEPPED, 10, 4)).toHaveLength(1);
  });

  it("reads a beam let into the low end's own top as a joint there, as in a level wall", () => {
    const level = [{ atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 40 * FT, baseMm: 0, topMm: 8 * FT }];
    expect(clashes(level, 10, 7.8)).toEqual([]);
    expect(clashes(STEPPED, 10, 7.8)).toEqual([]);
  });
});
