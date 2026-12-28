/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/forklift-turn";
import { building, checks, defineScript, runScript, searchReference, sliceModel, units, type VehicleCheckSpec } from "../src";
installFirstPartyAddOns();

const empty: ModelState = { modelId: "warehouse", revision: 1 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function reports(attested: boolean) {
  const slice = sliceModel(empty, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, attested ? { moveLinkInventoryComplete: true } : {});
  const out = await runScript(example, { slice, scriptHash: "sha256:turn", values: {} });
  return (out.report ?? []).map((r) => r.value) as unknown as { state: string; hits: string; provenApartBeforeMm: number | null; surelyTouchingByMm: number | null; notSettled: string[] }[];
}
// The truck drives 1,500 mm, then its tail corner (2,100 behind, 570 right) turns about a centre 1,800 mm to the left.
const swing = Math.hypot(2100, 2370);
const meets = 1500 + 1800 * (Math.atan(2100 / 2370) - Math.acos(2800 / swing));

it("the forklift example names the piece that swings into the rack, and where", async () => {
  const [near, far] = await reports(true);
  expect(near).toMatchObject({ state: "blocked", hits: "The counterweight meets Rack R-1.", notSettled: [] });
  expect(near?.provenApartBeforeMm).toBeLessThanOrEqual(meets);
  expect(near?.surelyTouchingByMm).toBeGreaterThanOrEqual(meets - 1e-6);
  expect(near?.surelyTouchingByMm).toBeCloseTo(meets, 1);
  expect(far).toMatchObject({ state: "clear", hits: "Nothing found in the way.", notSettled: [] });
});

it("still names the hit when the host can't list its linked models, but clears nothing", async () => {
  const [near, far] = await reports(false);
  expect(near).toMatchObject({ state: "blocked", hits: "The counterweight meets Rack R-1.", notSettled: ["$linked-inventory"] });
  expect(far).toMatchObject({ state: "not-proven", notSettled: ["$linked-inventory"] });
});

it.each(["forklift turning radius", "vehicle swept path", "rear steer tail swing"])("a search for %s finds it", (query) => {
  expect(JSON.stringify(searchReference(query))).toContain("checks.move");
});

it("rebuilds vehicle obstacles after a working edit even at the same saved revision", async () => {
  const { mm } = units;
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    async run(ctx) {
      const level = building.level(ctx, { name: "Yard", elevation: mm(0) });
      const drive: VehicleCheckSpec = {
        kind: "vehicle", levelId: level, start: { x: mm(0), y: mm(0), headingDeg: 0 },
        segments: [{ kind: "straight", length: mm(4000) }],
        vehicle: { wheelbase: mm(1000), maxSteerDeg: 60, pieces: [
          { id: "body", x: [mm(-500), mm(500)], y: [mm(-200), mm(200)], z: [mm(50), mm(1200)] },
        ] },
      };
      const before = await checks.move(ctx, drive);
      expect(before.state).toBe("clear");
      const shorter = { ...drive, segments: [{ kind: "straight" as const, length: mm(1200) }] };
      const pair = [drive, shorter] as const;
      expect(await checks.move(ctx, pair)).toEqual([before, await checks.move(ctx, shorter)]);
      const wall = building.wall(ctx, { level, from: { x: mm(2000), y: mm(-1000) }, to: { x: mm(2000), y: mm(1000) }, thickness: mm(150), height: mm(2000) });
      const after = await checks.move(ctx, drive);
      expect(after.basis.revision).toBe(before.basis.revision);
      expect(after.basis.geometryKey).not.toBe(before.basis.geometryKey);
      expect(after.state).toBe("blocked");
      expect(after.contacts[0]?.obstacleId).toBe(wall);
      const pending = checks.move(ctx, pair);
      // Changing the original nested data while the optional package loads cannot change the question.
      Object.assign(shorter.segments[0]!, { length: mm(4000) });
      const [long, short] = await pending;
      expect(long).toEqual(after);
      expect(short.state).toBe("clear");
      expect(short.lengthMm).toBe(1200);
      expect((await checks.move(ctx, pair))[1].state).toBe("blocked");
      let invoked = false;
      const getter = { ...drive, get start() { invoked = true; return drive.start; } };
      const hook = { ...drive, toJSON() { invoked = true; return shorter; } };
      const sparse = [drive, ,] as unknown as typeof pair;
      const deep = { ...drive, segments: Array(17000).fill(drive.segments[0]) };
      const hidden = Object.defineProperty({ ...drive }, "partId", { value: wall });
      for (const spec of [[getter, drive], [drive, hook], [drive, hidden], [drive, deep], [drive], [drive, drive, drive], sparse]) {
        await expect(checks.move(ctx, spec as unknown as typeof pair)).rejects.toThrow(/two vehicle drives/);
      }
      expect(invoked).toBe(false);
      // Even an untyped edit through a reader cannot reuse a stale clear answer.
      const record = ctx.model.get(wall);
      if (record.kind !== "wall") throw new Error("Expected the new wall");
      const { start, end } = record;
      Object.assign(record, { start: { ...start, x: 8000 }, end: { ...end, x: 8000 } });
      expect((await checks.move(ctx, pair))[0].state).toBe("clear");
      Object.assign(record, { start, end });
      expect((await checks.move(ctx, pair))[0]).toEqual(after);
      ctx.label("Drive before and after adding a wall");
    },
  });
  const slice = sliceModel(empty, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, { moveLinkInventoryComplete: true });
  await runScript(script, { slice, scriptHash: "sha256:new-wall", values: {} });
});

describe("a script runs without a type check, so a slip stops it instead of reading clear", () => {
  const { mm } = units, span = (from: number, to: number) => [mm(from), mm(to)] as const;
  const body = { id: "body", x: span(-2000, 1000), y: span(-500, 500), z: span(10, 2000) }, vehicle = { wheelbase: mm(1650), maxSteerDeg: 75, pieces: [body] };
  const start = { x: mm(0), y: mm(0), headingDeg: 0 }, run = { kind: "straight", length: mm(6000) };
  // Turned 90 degrees, the bar stands across the drive. Unturned, it lies beside it.
  const bar = { id: "bar", kind: "box", x: span(3000, 7000), y: span(1000, 1100), z: span(0, 2000) }, across = { ...bar, rotDeg: 90 };
  const post = { id: "post", kind: "post", at: { x: mm(3000), y: mm(0) }, radius: mm(50), z: span(0, 2000) };
  const check = async (more: object) => {
    const script = defineScript({
      kind: "layout", notes: { publicNote: "Drive past a bar." }, reads: { all: true }, parameters: {},
      async run(ctx) {
        const levelId = building.level(ctx, { name: "Yard", elevation: mm(0) });
        const { state } = await checks.move(ctx, { kind: "vehicle", vehicle, levelId, start, segments: [run], ...more } as unknown as VehicleCheckSpec);
        ctx.report("state", state);
        ctx.label("Yard");
      },
    });
    const slice = sliceModel(empty, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, { moveLinkInventoryComplete: true });
    return (await runScript(script, { slice, scriptHash: "sha256:slip", values: {} })).report?.[0]?.value;
  };
  it("finds the bar and the post when everything is spelled right", async () => {
    expect(await check({ obstacles: [bar] })).toBe("clear");
    expect(await check({ obstacles: [across] })).toBe("blocked");
    expect(await check({ obstacles: [post] })).toBe("blocked");
  });
  it.each<[string, object]>([
    ["arc angle", { segments: [{ kind: "arc", radius: mm(1800), side: "left", deg: null }] }],
    ["start heading", { start: { ...start, headingDeg: null } }],
    ["box rotation", { obstacles: [{ ...bar, rotDeg: null }] }],
  ])("a null %s cannot prove a drive clear", async (_what, more) => {
    expect(await check(more)).toBe("not-proven");
  });
  it("rejects a malformed length before it can shorten the drive to the post", async () => {
    const drive = (length: object) => check({ obstacles: [post], segments: [{ ...run, length }] });
    expect(await drive(mm(0))).toBe("clear");
    expect(await drive(units.m(6))).toBe("blocked");
    for (const value of [null, "", true, [0], Number.MAX_VALUE]) {
      await expect(drive({ kind: "length", value })).rejects.toThrow(/finite length/);
    }
  });
  it("still accepts a zero turn and an omitted box rotation", async () => {
    expect(await check({ segments: [{ kind: "arc", radius: mm(1800), side: "left", deg: 0 }] })).toBe("clear");
    expect(await check({ obstacles: [{ ...bar, rotDeg: undefined }] })).toBe("clear");
  });
  it.each<[string, object, RegExp]>([
    ["the list of obstacles", { obstacle: [across] }, /"obstacle" \(did you mean "obstacles"\?\)/],
    ["a box's angle", { obstacles: [{ ...bar, rotationDeg: 90 }] }, /Unknown checks\.move obstacle box option "rotationDeg"/],
    ["an obstacle's kind", { obstacles: [{ ...post, kind: "drum" }] }, /obstacle kind "drum"\. Use box or post/],
    ["a post's place", { obstacles: [{ ...post, at: { ...post.at, z: mm(0) } }] }, /post at option "z"/],
    ["a segment's kind", { segments: [{ kind: "turn", radius: mm(100), side: "left", deg: 90 }] }, /segment kind "turn"\. Use straight or arc/],
    ["a segment's option", { segments: [{ ...run, headingDeg: 90 }] }, /segment straight option "headingDeg"/],
    ["the start", { start: { ...start, rotDeg: 90 } }, /start option "rotDeg"/],
    ["the vehicle", { vehicle: { ...vehicle, piece: [body] } }, /"piece" \(did you mean "pieces"\?\)/],
    ["a piece", { vehicle: { ...vehicle, pieces: [{ ...body, rotDeg: 90 }] } }, /piece option "rotDeg"/],
  ])("%s", async (_what, more, message) => {
    await expect(check(more)).rejects.toThrow(message);
  });
});
