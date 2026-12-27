// SPDX-License-Identifier: Apache-2.0
/**
 * checks.servicesIn on a service whose geometry can't be read: it is listed in notChecked with the reason,
 * never dropped from both lists. A known non-service, or a readable run outside the margin, is in neither.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";

type Fault = "throw" | "unread" | "missing" | "pieces";
const mockFaults = new Map<string, Fault>();

jest.mock("@permitzip/bim-lint", () => {
  const actual = jest.requireActual("@permitzip/bim-lint");
  return {
    ...actual,
    elementShape: (elements: unknown, el: { id: string }, levels: unknown, onUnread?: (err: unknown) => void) => {
      const fault = mockFaults.get(el.id);
      if (fault === "throw") throw new Error("bad profile");
      if (fault === "unread") {
        onUnread?.(new Error("bad part geometry"));
        return null;
      }
      if (fault === "missing") return null;
      const shape = actual.elementShape(elements, el, levels, onUnread);
      if (fault === "pieces" && shape) return { ...shape, pieces: () => { throw new Error("no rings"); } };
      return shape;
    },
  };
});

const { ft, in: inch } = units;
const empty = (): ModelState => ({ modelId: "services-in-unread", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(read: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { read(ctx); ctx.report("done", true); ctx.label("Read services in a zone"); } });
  return runScript(script, { slice: sliceModel(empty(), script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:services-in-unread" });
}

/** An 8 in. wall with a cold water pipe through it at 5 ft, a duct 3 in. off its north face, and a pipe 200 ft away. */
function sample(ctx: ScriptContext) {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(10) });
  const pipe = (x: number, id: string) => routes.along(ctx, {
    level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(4), insulation: null,
    system: { id, kind: "domestic_cold_water", name: "Domestic cold water" },
    points: [{ x: ft(x), y: ft(-3) }, { x: ft(x), y: ft(3) }],
  }).segment(1);
  const near = pipe(5, "dcw");
  const far = pipe(200, "dcw-far");
  const duct = routes.along(ctx, {
    level, domain: "duct", size: routes.round(inch(6)), height: ft(4), insulation: null,
    system: { id: "sa", kind: "supply_air", name: "Supply air" },
    points: [{ x: ft(3), y: inch(10) }, { x: ft(7), y: inch(10) }],
  }).segment(1);
  return { wall, near, far, duct, level };
}

const REGION = { from: ft(3), to: ft(7), bottom: ft(2), top: ft(6) };

afterEach(() => mockFaults.clear());

it.each([
  ["its shape reader throws", "throw", /its shape couldn't be read: bad profile/],
  ["its shape reader reports an unread body", "unread", /its shape couldn't be read: bad part geometry/],
  ["it has no body", "missing", /it has no body to read/],
  ["its pieces fail", "pieces", /its body couldn't be built: no rings/],
] as const)("lists an in-zone run as not checked when %s", async (_label, fault, reason) => {
  await run((ctx) => {
    const s = sample(ctx);
    mockFaults.set(s.near, fault);
    const found = checks.servicesIn(ctx, { wall: s.wall, region: REGION });
    expect(found.items.map((i) => i.id)).toEqual([]);
    expect(found.notChecked).toEqual([{ id: s.near, element: "run_segment", reason: expect.stringMatching(reason) }]);
  });
});

it("leaves out a readable run outside the margin and an unreadable one far from the zone", async () => {
  await run((ctx) => {
    const s = sample(ctx);
    mockFaults.set(s.far, "throw");
    const found = checks.servicesIn(ctx, { wall: s.wall, region: REGION });
    // The pipe through the wall is found; the duct 3 in. off the face is past the 1 in. margin; the far pipe is clear.
    expect(found.items.map((i) => i.id)).toEqual([s.near]);
    expect(found.notChecked).toEqual([]);
  });
});

it("keeps an unreadable large duct whose body can extend to the cut past the usual one-metre allowance", async () => {
  await run((ctx) => {
    const s = sample(ctx);
    const big = routes.along(ctx, {
      level: s.level, domain: "duct", size: routes.rect(ft(8), ft(2)), height: ft(4), insulation: null,
      system: { id: "large-sa", kind: "supply_air", name: "Large supply" },
      points: [{ x: ft(3), y: ft(4) }, { x: ft(7), y: ft(4) }],
    }).segment(1);
    mockFaults.set(big, "throw");
    expect(checks.servicesIn(ctx, { wall: s.wall, region: REGION }).notChecked).toContainEqual(expect.objectContaining({ id: big }));
  });
});
