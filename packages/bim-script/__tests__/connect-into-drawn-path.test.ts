/**
 * @jest-environment node
 *
 * Join a unit to a duct along points you give (idea bank #251). A VAV box
 * sits 400 mm from an existing supply trunk, side by side, its inlet facing
 * along the trunk. The drawing shows a dog-leg from the inlet into the
 * trunk's side. `routes.connectInto` with `points` follows that path: out of
 * the inlet, through the drawn points, square into the trunk, at the inlet's
 * size and on the trunk's system, as one edit. Without `points` the kernel
 * still finds its own way, as before.
 *
 * Fails on the kit before: `points` wasn't read, so the connection took the
 * planner's own path and the drawn one was lost.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, connectIntoCommandSchemas, executeCommand, gatedRecordFeatures, validateModel, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, equipment, routes, runScript, sliceModel, units, type ScriptOutput } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
type Seg = Extract<BimElement, { kind: "run_segment" }>;

function commit(model: ModelState, batches: readonly Command[]): ModelState {
  let cur = model;
  for (const cmd of batches) {
    const res = withUpgradePolicy(() => true, () => executeCommand(cur, cmd));
    if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
    cur = res.model;
  }
  return cur;
}

const mm = (v: number) => units.mm(v);
/** Trunk: 12 in. round supply along y = 0 at 3 m. VAV-1 (900 x 500): its side 400 mm off the trunk's, inlet facing -x. */
const TRUNK_EDGE = 152.4;
const VAV_Y = TRUNK_EDGE + 400 + 250;
const INLET = { x: 4000 - 450, y: VAV_Y };
/** The drawn dog-leg: out of the inlet, a 45 degree jog towards the trunk, then square into it. */
const DOG_LEG = [{ x: 2950, y: VAV_Y }, { x: 2550, y: VAV_Y - 400 }];

function script(points?: readonly { x: number; y: number; height?: number }[]) {
  return defineScript({
    kind: "route",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      ctx.edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      const trunk = routes.along(ctx, { level: "L1", domain: "duct", size: routes.round(units.in(12)), system: { id: "sa-1", kind: "supply_air", name: "Supply Air" }, height: mm(3000), points: [{ x: mm(0), y: mm(0) }, { x: mm(6000), y: mm(0) }], id: "trunk" });
      const vav = equipment.place(ctx, { level: "L1", type: "builtin:vav-8@2", at: { x: mm(4000), y: mm(VAV_Y) }, height: mm(3000), mark: "VAV-1", id: "vav-1" });
      if (points?.length === 0) return;
      routes.connectInto(ctx, { from: [{ elementId: vav.id, port: "inlet" }], into: trunk.segment(1), id: "dl", ...(points ? { points: points.map((p) => ({ x: mm(p.x), y: mm(p.y), ...(p.height !== undefined ? { height: mm(p.height) } : {}) })) } : {}) });
    },
  });
}

async function built(points?: readonly { x: number; y: number; height?: number }[]): Promise<{ model: ModelState; output: ScriptOutput }> {
  const empty: ModelState = { modelId: "drawn-path", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const def = script(points);
  const output = await withUpgradePolicy(() => true, () => runScript(def, { slice: sliceModel(empty, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:drawn-path" }));
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  return { model: commit(empty, output.batches), output };
}

const branchSegs = (model: ModelState): Seg[] => Object.values(model.elements).filter((e): e is Seg => e.kind === "run_segment" && e.id.startsWith("dl-")).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
const plan = (p: { x: number; y: number; z: number }) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });

describe("routes.connectInto along drawn points", () => {
  it("keeps the command and waypoint heights in the script batch for the model server", async () => {
    const { output } = await built(DOG_LEG.map((p) => ({ ...p, height: 3000 })));
    expect(output.kind === "edits" && output.batches.flatMap((batch) => batch.commands)).toContainEqual({
      type: "connect_into", from: [{ elementId: "vav-1", port: "inlet" }], into: "trunk-s1", idPrefix: "dl",
      points: DOG_LEG.map((p) => ({ ...p, elevationMm: 3000 })),
    });
  });

  it("refuses a drawn script path when the server cannot preserve its heights", async () => {
    const empty: ModelState = { modelId: "old-peer", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const def = script(DOG_LEG);
    const features = FEATURES.filter((feature) => feature !== PROTOCOL_FEATURES.routingConnectIntoPoints);
    const slice = sliceModel(empty, def.manifest.reads, [], features);
    await expect(runScript(def, { slice, values: {}, scriptHash: "sha256:drawn-old-peer" })).rejects.toThrow(/update to follow drawn connection points/);
  });

  it("keeps the path through command validation and refuses incompatible servers", async () => {
    const { model } = await built([]);
    const command = connectIntoCommandSchemas[0]!.parse({
      type: "connect_into", from: [{ elementId: "vav-1", port: "inlet" }],
      into: "trunk-s1", idPrefix: "dl", points: DOG_LEG,
    });
    expect(command.points).toEqual(DOG_LEG);
    expect(connectIntoCommandSchemas[0]!.safeParse({ ...command, points: [] }).success).toBe(false);
    const old = withUpgradePolicy((feature) => feature !== PROTOCOL_FEATURES.routingConnectIntoPoints, () => executeCommand(model, command));
    expect(old.ok).toBe(false);
    const connected = commit(model, [command]);
    expect(branchSegs(connected).map((seg) => plan(seg.end))).toEqual([...DOG_LEG, { x: 2550, y: TRUNK_EDGE }]);
    expect(validateModel(connected)).toEqual([]);
  });

  it("follows the drawn dog-leg from the VAV's inlet square into the trunk, at the inlet's size, on the trunk's system", async () => {
    const { model } = await built(DOG_LEG);
    const segs = branchSegs(model);
    // Out of the inlet to the first point, the 45 degree jog, then square into the trunk's side.
    expect(segs.map((s) => [plan(s.start), plan(s.end)])).toEqual([
      [INLET, DOG_LEG[0]],
      [DOG_LEG[0], DOG_LEG[1]],
      [DOG_LEG[1], { x: DOG_LEG[1]!.x, y: TRUNK_EDGE }],
    ]);
    for (const s of segs) {
      expect(s.size).toEqual({ shape: "round", diameter: 203.2 });
      expect(s.start.z).toBe(3000);
      expect(s.systemId).toBe("sa-1");
    }
    expect(validateModel(model)).toEqual([]);
  });

  it("a path drawn onto the trunk's side ends there, with no extra leg", async () => {
    const { model } = await built([...DOG_LEG, { x: DOG_LEG[1]!.x, y: TRUNK_EDGE }]);
    expect(branchSegs(model).map((s) => [plan(s.start), plan(s.end)])).toEqual([
      [INLET, DOG_LEG[0]],
      [DOG_LEG[0], DOG_LEG[1]],
      [DOG_LEG[1], { x: DOG_LEG[1]!.x, y: TRUNK_EDGE }],
    ]);
  });

  it("without the drawn points the planner's own way is refused here: the drawn path is what joins it", async () => {
    await expect(built()).rejects.toThrow(/VAV-1's inlet can't join/);
  });

  it("says plainly when the points can't be used: \"nearest\", or more than one end", async () => {
    const attempt = (into: "trunk" | "nearest", ends: number) => {
      const def = defineScript({
        kind: "route",
        reads: { levels: true },
        parameters: {},
        run(ctx) {
          ctx.edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
          const trunk = routes.along(ctx, { level: "L1", domain: "duct", size: routes.round(units.in(12)), system: { id: "sa-1", kind: "supply_air", name: "Supply Air" }, height: mm(3000), points: [{ x: mm(0), y: mm(0) }, { x: mm(6000), y: mm(0) }], id: "trunk" });
          const vav = equipment.place(ctx, { level: "L1", type: "builtin:vav-8@2", at: { x: mm(4000), y: mm(VAV_Y) }, height: mm(3000), mark: "VAV-1", id: "vav-1" });
          const from = Array.from({ length: ends }, () => ({ elementId: vav.id, port: "inlet" }));
          routes.connectInto(ctx, { from, into: into === "trunk" ? trunk.segment(1) : "nearest", points: DOG_LEG.map((p) => ({ x: mm(p.x), y: mm(p.y) })) });
        },
      });
      const empty: ModelState = { modelId: "drawn-path", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      return withUpgradePolicy(() => true, () => runScript(def, { slice: sliceModel(empty, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:drawn-refused" }));
    };
    await expect(attempt("nearest", 1)).rejects.toThrow(/name that run in into, not nearest/);
    await expect(attempt("trunk", 2)).rejects.toThrow(/A drawn path joins one end/);
  });
});
