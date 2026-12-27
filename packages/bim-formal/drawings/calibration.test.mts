import assert from "node:assert/strict";
import test from "node:test";
import { modelToSource, type DrawingUnderlay, type Vec2 } from "@permitzip/bim-kernel";
import { PDFDocument, degrees } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { lineworkSnapSegments, underlayCorners } from "../../../packages/bim-editor/src/editor/spaces/trace-geometry.ts";
import { attempt, commit, seed } from "./fixture-model.mts";

const PDF_ANCHORS = [[60, 60], [132, 60], [60, 96]] as const;
const MODEL_ORIGIN = { x: 10000, y: 20000 };
const COORDINATE_EPSILON_MM = 1e-8;

// Positions measured from the displayed crop's bottom-left in paper points.
// Derived by subtracting the crop origin (40,30) and rotating that 240×160 rectangle.
const CASES = [
  { rotation: 0, size: [240, 160], anchors: [[20, 30], [92, 30], [20, 66]] },
  { rotation: 90, size: [160, 240], anchors: [[30, 220], [30, 148], [66, 220]] },
  { rotation: 180, size: [240, 160], anchors: [[220, 130], [148, 130], [220, 94]] },
  { rotation: 270, size: [160, 240], anchors: [[130, 20], [130, 92], [94, 20]] },
] as const;

async function sourcePdf(rotation: number) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([320, 240]);
  page.setCropBox(40, 30, 240, 160);
  page.setRotation(degrees(rotation));
  const [a, b, c] = PDF_ANCHORS.map(([x, y]) => ({ x, y }));
  page.drawLine({ start: a!, end: b!, thickness: 1 });
  page.drawLine({ start: a!, end: c!, thickness: 1 });
  return doc.save({ useObjectStreams: false });
}

function closePoint(actual: Vec2, expected: Vec2): void {
  assert(Math.abs(actual.x - expected.x) < COORDINATE_EPSILON_MM && Math.abs(actual.y - expected.y) < COORDINATE_EPSILON_MM,
    `expected (${expected.x}, ${expected.y}), got (${actual.x}, ${actual.y})`);
}

function point([x, y]: readonly number[]): Vec2 {
  assert(x !== undefined && y !== undefined);
  return { x, y };
}

for (const fixture of CASES) {
  test(`FVR #90 — cropped PDF rotated ${fixture.rotation}° keeps two independent model axes`, async () => {
    const bytes = await sourcePdf(fixture.rotation);
    const loaded = getDocument({ data: bytes.slice(), useSystemFonts: false });
    try {
      const pdf = await loaded.promise;
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      assert.deepEqual([viewport.width, viewport.height], fixture.size);
      assert.deepEqual(Array.from(page.view), [40, 30, 280, 190]);
      const anchors = PDF_ANCHORS.map(([x, y]) => {
        const [u, v] = viewport.convertToViewportPoint(x, y);
        return [u!, viewport.height - v!] as const;
      });
      assert.deepEqual(anchors, fixture.anchors);
      const [a, b, c] = anchors.map(point) as [Vec2, Vec2, Vec2];
      const size = point(fixture.size);
      const source = { format: "pdf", provider: "example.synthetic", ref: "two-axis.pdf", name: "Two axes", page: 1 };
      const level = commit(seed, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      const placed = commit(level, { type: "place_underlay", underlayId: "paper", levelId: "L1", source });
      const twoPoints = { method: "two_points", a, b, distanceMm: 2540 };
      const calibration = { type: "calibrate_underlay", underlayId: "paper", modelAt: MODEL_ORIGIN, rotationDeg: fixture.rotation };
      const before = JSON.stringify(placed);
      const collapsed = attempt(placed, { ...calibration, calibration: { ...twoPoints, b: a } });
      assert(!collapsed.ok && /on top of each other/.test(collapsed.error.message));
      assert.equal(JSON.stringify(placed), before);

      for (const [command, x, y] of [
        [twoPoints, 2540, 1270],
        [{ method: "stated_scale", scale: "1:50" }, 1270, 635],
      ] as const) {
        const saved = commit(placed, { ...calibration, calibration: command });
        const cal = (saved.elements.paper as DrawingUnderlay).calibration;
        assert(cal);
        const [axisX, axisY] = lineworkSnapSegments(cal, [[a.x, a.y, b.x, b.y], [a.x, a.y, c.x, c.y]]);
        assert(axisX && axisY);
        const start = cal.method === "two_points" ? MODEL_ORIGIN : axisX.a;
        closePoint(axisX.a, start);
        closePoint(axisY.a, start);
        closePoint(axisX.b, { x: start.x + x, y: start.y });
        closePoint(axisY.b, { x: start.x, y: start.y + y });
        // The inverse read also recognizes endpoints and the exact displayed frame.
        closePoint(modelToSource(cal, { x: start.x, y: start.y + y }), c);
        const [bottomLeft, , topRight] = underlayCorners(cal, viewport.width, viewport.height);
        closePoint(modelToSource(cal, bottomLeft), { x: 0, y: 0 });
        closePoint(modelToSource(cal, topRight), size);
      }

      if (fixture.rotation === 90) {
        // A wrong orientation can pass a scalar-length check. It must not pass the axis oracle.
        const wrong = commit(placed, { ...calibration, rotationDeg: 0, calibration: twoPoints });
        const wrongCal = (wrong.elements.paper as DrawingUnderlay).calibration;
        assert(wrongCal);
        const [axis] = lineworkSnapSegments(wrongCal, [[a.x, a.y, b.x, b.y]]);
        assert(axis);
        assert.equal(Math.hypot(axis.b.x - axis.a.x, axis.b.y - axis.a.y), 2540);
        assert.throws(() => closePoint(axis.b, { x: MODEL_ORIGIN.x + 2540, y: MODEL_ORIGIN.y }), /expected/);
      }
    } finally {
      await loaded.destroy();
    }
  });
}
