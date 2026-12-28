// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The hard clash check against a wall whose top follows a roof or steps
 * down. A block or a pipe above the wall's low end is clear of it. One inside
 * its high end, or across the step, is still a clash.
 */
import type { ModelState, WallBodyPoint } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";

const IN = 25.4, FT = 304.8;
const BLOCK = {
  familyName: "Block", typeName: "Block", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, 0, 2 * IN], size: [10 * IN, 10 * IN, 4 * IN] }], symbol: [{ kind: "rect", center: [0, 0], size: [10 * IN, 10 * IN] }],
  source: { kind: "builtin", libraryVersion: "test" },
} as const;

/** A 20 ft wall, 6 in. thick, with this body, and what `add` puts by it. */
function hits(profile: readonly WallBodyPoint[], add: { readonly block?: readonly [xFt: number, zFt: number]; readonly pipe?: readonly [xFt: number, zFt: number] }): string[] {
  const m = twoLevels("wall-profile");
  const height = Math.max(...profile.map((p) => p.topMm - p.baseMm));
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } }, size: { thicknessMm: 6 * IN, heightMm: height } });
  if (add.block) m.ok({ type: "place_part", partId: "block", typeId: "block-type", partType: BLOCK as never, levelId: "L1", position: { x: add.block[0] * FT, y: 0 }, offsetMm: add.block[1] * FT, mark: "X-1" });
  if (add.pipe) {
    const [x, z] = add.pipe;
    m.ok({ type: "route_run", idPrefix: "pipe", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, elevationMm: z * FT, system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold water" }, points: [{ x: x * FT, y: -3 * FT }, { x: x * FT, y: 3 * FT }] });
  }
  const wall = m.head.elements["wall"];
  if (wall?.kind !== "wall") throw new Error("Missing wall");
  // A stored body, as a roof over it or an import leaves it.
  const model: ModelState = { ...m.head, elements: { ...m.head.elements, wall: { ...wall, bodyProfile: profile } } };
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["clash-hard"] }).map((f) => f.message);
}

/** A 4 in 12 slope: 8 ft at the start, 14 ft 8 in. at the end. */
const SLOPED: readonly WallBodyPoint[] = [{ atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 20 * FT, baseMm: 0, topMm: (8 + 20 / 3) * FT }];
const STEPPED: readonly WallBodyPoint[] = [{ atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 10 * FT, baseMm: 0, topMm: 8 * FT }, { atMm: 10 * FT, baseMm: 0, topMm: 12 * FT }, { atMm: 20 * FT, baseMm: 0, topMm: 12 * FT }];
/** The same step with the wall's base stepping up too. */
const RAISED: readonly WallBodyPoint[] = STEPPED.map((p, i) => ({ ...p, baseMm: i < 2 ? 0 : 4 * FT }));

describe("clash-hard and a wall whose top isn't level", () => {
  it("leaves a block over the low end of a sloped or stepped wall alone", () => {
    // The slope reaches 9'-1.7" under the block's uphill edge at 3 ft.
    expect(hits(SLOPED, { block: [3, 9.3] })).toEqual([]);
    expect(hits(STEPPED, { block: [5, 8.1] })).toEqual([]);
    expect(hits(STEPPED, { pipe: [5, 8.3] })).toEqual([]);
  });

  it("still reports the same block and pipe inside the high end", () => {
    expect(hits(SLOPED, { block: [15, 9.3] })).toEqual([expect.stringMatching(/X-1.*wall/i)]);
    expect(hits(STEPPED, { block: [15, 8.1] })).toHaveLength(1);
    expect(hits(STEPPED, { pipe: [15, 8.3] })).toHaveLength(1);
  });

  it("still reports what cuts into the low end's top", () => {
    expect(hits(SLOPED, { block: [3, 8.8] })).toHaveLength(1);
    expect(hits(STEPPED, { block: [5, 7.8] })).toHaveLength(1);
  });

  it("measures a block across the step as deep as in a level wall", () => {
    const level = hits(STEPPED.map((p) => ({ ...p, topMm: 12 * FT })), { block: [10, 5] });
    expect(level).toHaveLength(1);
    expect(hits(STEPPED, { block: [10, 5] })).toEqual(level);
    expect(hits(RAISED, { block: [10, 5] })).toEqual(level);
  });

  it("leaves a pipe under a base that steps up alone, and reports it in the low part", () => {
    expect(hits(RAISED, { pipe: [15, 3] })).toEqual([]);
    expect(hits(RAISED, { pipe: [5, 3] })).toHaveLength(1);
  });
});
