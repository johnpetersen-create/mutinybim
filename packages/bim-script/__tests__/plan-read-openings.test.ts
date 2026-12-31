/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Issue #2260 (Later Steps 1 & 3):
 * - End-to-end `documents.readPlan` on linked vector PDF and CAD (DXF/DWG) underlays.
 * - Hosts detected doors (`building.door` with `along`, `width`, `hinge`, `side`) and
 *   windows (`building.window` with `along`, `width`) directly onto placed walls.
 * - Verifies `assertKnownOptions` rejects misspelled keys on `frame`, `crop` and `controls`.
 * - Verifies `documents.readPlan` is strictly read-only (zero model edits).
 */
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, documents, runScript, sliceModel, units } from "../src";

const PIN = `sha256:${"7".repeat(64)}`;
const LEVEL = "L1";

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function base(): ModelState {
  return apply(
    { modelId: "plan-read-openings-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: LEVEL, name: "Level 1", elevationMm: 0 },
  );
}

type Seg = { x1: number; y1: number; x2: number; y2: number; layer: string };

function arcSegments(cx: number, cy: number, r: number, a0Deg: number, a1Deg: number, layer: string, steps = 8): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i < steps; i++) {
    const t0 = ((a0Deg + ((a1Deg - a0Deg) * i) / steps) * Math.PI) / 180;
    const t1 = ((a0Deg + ((a1Deg - a0Deg) * (i + 1)) / steps) * Math.PI) / 180;
    out.push({
      x1: cx + r * Math.cos(t0), y1: cy + r * Math.sin(t0),
      x2: cx + r * Math.cos(t1), y2: cy + r * Math.sin(t1),
      layer,
    });
  }
  return out;
}

/** 6000 x 4000 mm room (200 mm walls) with 1 swing door on south wall and 1 glazed window on north wall, scaled by `1 / k`. */
function roomSegments(k: number, wallLayer: string, doorLayer: string, winLayer: string): Seg[] {
  const s = (x1: number, y1: number, x2: number, y2: number, layer: string): Seg => ({
    x1: x1 / k, y1: y1 / k, x2: x2 / k, y2: y2 / k, layer,
  });
  return [
    // South wall (y=0), broken at door x=1000..1900
    s(-100, -100, 1000, -100, wallLayer), s(1900, -100, 6100, -100, wallLayer),
    s(100, 100, 1000, 100, wallLayer), s(1900, 100, 5900, 100, wallLayer),
    s(1000, -100, 1000, 100, wallLayer), s(1900, -100, 1900, 100, wallLayer),
    // Door: hinge (1000,100), strike (1900,100), leaf tip (1000,1000) -> hingeSide "left", swingSide 1
    ...arcSegments(1000 / k, 100 / k, 900 / k, 0, 90, doorLayer),
    s(1000, 100, 1000, 1000, doorLayer),
    // North wall (y=4000), broken at window x=2200..3800
    s(-100, 4100, 2200, 4100, wallLayer), s(3800, 4100, 6100, 4100, wallLayer),
    s(100, 3900, 2200, 3900, wallLayer), s(3800, 3900, 5900, 3900, wallLayer),
    s(2200, 3900, 2200, 4100, winLayer), s(3800, 3900, 3800, 4100, winLayer),
    s(2200, 3985, 3800, 3985, winLayer), s(2200, 4015, 3800, 4015, winLayer),
    // East & West walls
    s(6100, -100, 6100, 4100, wallLayer), s(5900, 100, 5900, 3900, wallLayer),
    s(-100, -100, -100, 4100, wallLayer), s(100, 100, 100, 3900, wallLayer),
  ];
}

describe("documents.readPlan end-to-end hosting on PDF, DXF and DWG underlays (#2260)", () => {
  it.each([
    { label: "vector PDF (1:50)", format: "pdf" as const, k: (25.4 / 72) * 50, cadUnit: undefined, layers: undefined },
    { label: "DXF in metres (vectors.unit omitted)", format: "dxf" as const, k: 1000, cadUnit: "m" as const, layers: ["A-WALL"] },
    { label: "DWG in millimetres", format: "dwg" as const, k: 1, cadUnit: "mm" as const, layers: ["A-WALL"] },
  ])("reads and hosts walls, door, window and room from $label", async ({ format, k, cadUnit, layers }) => {
    const wallLayer = layers ? "A-WALL" : "PDF";
    const doorLayer = layers ? "A-DOOR" : "PDF";
    const winLayer = layers ? "A-GLAZ" : "PDF";
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay", "wall", "opening", "space"] },
      parameters: {},
      run(ctx) {
        const common = {
          name: `Plan.${format}`,
          host: { kind: "level" as const, level: LEVEL },
          vectors: {
            layers: layers ? [{ name: "A-WALL" }, { name: "A-DOOR" }, { name: "A-GLAZ" }] : [{ name: "PDF" }],
            segments: roomSegments(k, wallLayer, doorLayer, winLayer),
            texts: [{ x: 3000 / k, y: 2000 / k, text: "OFFICE 101", height: 150 / k, layer: wallLayer }],
          },
        };
        const id = documents.linkCad(
          ctx,
          format === "pdf"
            ? { ...common, format: "pdf", paperScale: "1:50" }
            : { ...common, format, ...(cadUnit ? { cadUnit } : {}) },
        );
        const grid = (mx: number, my: number) => ({ sheet: { x: mx / k, y: my / k }, modelMm: { x: mx, y: my } });
        const plan = documents.readPlan(ctx, id, {
          crop: { minX: -200 / k, minY: -200 / k, maxX: 6200 / k, maxY: 4200 / k },
          controls: [grid(0, 0), grid(6000, 0), grid(0, 4000)],
          toleranceMm: 2,
          ...(layers ? { layers } : {}),
        });
        const placedWalls = plan.walls.map((w) =>
          w.confidence === "paired" || w.confidence === "gap_closed"
            ? building.wall(ctx, {
              level: LEVEL,
              from: { x: units.mm(w.start.x), y: units.mm(w.start.y) },
              to: { x: units.mm(w.end.x), y: units.mm(w.end.y) },
              thickness: units.mm(w.thicknessMm),
              height: units.mm(3000),
            })
            : null,
        );
        const doorIds = plan.doors.flatMap((d) => {
          const wall = d.wallIndex !== null ? placedWalls[d.wallIndex] : null;
          if (!wall || d.alongMm === null) return [];
          return [building.door(ctx, {
            wall,
            along: units.mm(d.alongMm),
            width: units.mm(d.widthMm),
            ...(d.hingeSide ? { hinge: d.hingeSide } : {}),
            ...(d.swingSide ? { side: d.swingSide } : {}),
          })];
        });
        const windowIds = plan.windows.flatMap((win) => {
          const wall = placedWalls[win.wallIndex];
          if (!wall) return [];
          return [building.window(ctx, { wall, along: units.mm(win.alongMm), width: units.mm(win.widthMm) })];
        });
        const roomIds = plan.labels.map((label) =>
          building.spaceInWalls(ctx, { level: LEVEL, inside: { x: units.mm(label.at.x), y: units.mm(label.at.y) }, name: label.text }),
        );
        ctx.report("hosted", { plan, placedWalls, doorIds, windowIds, roomIds });
      },
    });

    const initial = base();
    const out = await runScript(script, { slice: sliceModel(initial, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    const model = out.batches.reduce(apply, initial);
    const report = out.report?.[0]?.value as {
      placedWalls: (string | null)[];
      doorIds: string[];
      windowIds: string[];
      roomIds: string[];
      plan: { walls: unknown[]; doors: { hingeSide: string; swingSide: number; alongMm: number; widthMm: number }[]; windows: { alongMm: number; widthMm: number; evidence: string }[]; notes: unknown[] };
    };

    expect(report.plan.walls).toHaveLength(4);
    expect(report.plan.doors).toHaveLength(1);
    expect(report.plan.windows).toHaveLength(1);
    expect(report.plan.notes).toEqual([]);
    expect(report.doorIds).toHaveLength(1);
    expect(report.windowIds).toHaveLength(1);
    expect(report.roomIds).toHaveLength(1);

    const doorEl = model.elements[report.doorIds[0]!]!;
    expect(doorEl.kind).toBe("opening");
    if (doorEl.kind === "opening") {
      expect(doorEl.classId).toBe("arch.door");
      expect(doorEl.width).toBeCloseTo(900, 0);
      expect(doorEl.values?.["architecture.door_operation"]).toBe("SINGLE_SWING_LEFT");
    }
    const winEl = model.elements[report.windowIds[0]!]!;
    expect(winEl.kind).toBe("opening");
    if (winEl.kind === "opening") {
      expect(winEl.classId).toBe("arch.window");
      expect(winEl.width).toBeCloseTo(1600, 0);
    }
  });

  it("refuses misspelled options on frame, crop and controls before touching the model", async () => {
    const validFrame = {
      crop: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      controls: [
        { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
        { sheet: { x: 10, y: 0 }, modelMm: { x: 1000, y: 0 } },
        { sheet: { x: 0, y: 10 }, modelMm: { x: 0, y: 1000 } },
      ],
      toleranceMm: 2,
    };
    const tryBad = async (frame: object) => {
      const script = defineScript({
        kind: "inspect",
        reads: { levels: true, kinds: ["drawing_underlay"] },
        parameters: {},
        run(ctx) {
          documents.readPlan(ctx, "missing", frame as never);
        },
      });
      return runScript(script, { slice: sliceModel(base(), script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    };

    await expect(tryBad({ ...validFrame, tolerancMm: 2 })).rejects.toThrow(/tolerancMm.*toleranceMm/);
    await expect(tryBad({ ...validFrame, crop: { ...validFrame.crop, minZ: 0 } })).rejects.toThrow(/minZ/);
    await expect(tryBad({ ...validFrame, controls: [{ ...validFrame.controls[0], shet: { x: 0, y: 0 } }] })).rejects.toThrow(/shet.*sheet/);
  });

  it("is strictly read-only when inspecting a linked underlay", async () => {
    // First link a DXF underlay into the model state.
    const setup = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        documents.linkCad(ctx, {
          id: "u-dxf", name: "Floor.dxf", format: "dxf", host: { kind: "level", level: LEVEL }, cadUnit: "mm",
          vectors: { layers: [{ name: "A-WALL" }], segments: roomSegments(1, "A-WALL", "A-WALL", "A-WALL") },
        });
      },
    });
    const initial = base();
    const setupOut = await runScript(setup, { slice: sliceModel(initial, setup.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    if (setupOut.kind !== "edits") throw new Error("setup failed");
    const withUnderlay = setupOut.batches.reduce(apply, initial);

    const inspect = defineScript({
      kind: "inspect",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        const plan = documents.readPlan(ctx, "u-dxf", {
          crop: { minX: -200, minY: -200, maxX: 6200, maxY: 4200 },
          controls: [
            { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
            { sheet: { x: 6000, y: 0 }, modelMm: { x: 6000, y: 0 } },
            { sheet: { x: 0, y: 4000 }, modelMm: { x: 0, y: 4000 } },
          ],
          toleranceMm: 1,
        });
        ctx.report("read", { walls: plan.walls.length, doors: plan.doors.length, windows: plan.windows.length });
      },
    });
    const readOut = await runScript(inspect, { slice: sliceModel(withUnderlay, inspect.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    expect(readOut.kind).toBe("edits");
    if (readOut.kind === "edits") {
      expect(readOut.batches).toEqual([]);
      expect(readOut.report?.[0]?.value).toEqual({ walls: 4, doors: 1, windows: 1 });
    }
  });
});
