import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { concaveDiagonal, fractional, oracleFixtures, rectangleOverlap, totalsOf } from "./fixtures.mjs";
import { point, roomCoverage, signedDoubleArea } from "./room-coverage.mjs";
import { div, parseRat, rat } from "./rational.mjs";

const [mode, checkoutPath, ...extra] = process.argv.slice(2);
if (!["primitives", "rectangle", "diagonal"].includes(mode) || !checkoutPath || extra.length) {
  console.error("Usage: node [--import tsx] compare.mjs <primitives|rectangle|diagonal> <checkout>");
  process.exitCode = 2;
} else {
  const checkout = resolve(checkoutPath);
  const git = (...args) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
  const productionPath = (file) => pathToFileURL(resolve(checkout, file)).href;
  const asNumber = (q) => Number(q.n) / Number(q.d);
  const outline = (coords) => coords.map(point).map(({ x, y }) => {
    const pair = { x: asNumber(x), y: asNumber(y) };
    // These controls use exactly representable stored coordinates.
    assert(Number.isSafeInteger(pair.x) && Number.isSafeInteger(pair.y), "Playback fixtures must have integer mm coordinates.");
    return pair;
  });

  // Enough for observed binary roundoff in these fixtures, not a model tolerance.
  const agree = (actual, expected, label) => {
    const bound = Math.max(1e-8, Math.abs(expected) * 1e-12);
    assert(Number.isFinite(actual) && Math.abs(actual - expected) <= bound,
      label + ": expected " + expected + " mm², got " + actual + " mm² (absolute tolerance " + bound + ").");
  };
  if (git("status", "--porcelain", "--untracked-files=no", "--", "packages/bim-kernel/src", "packages/bim-units/src")) {
    throw new Error("Check a revision with no tracked changes in the compared production sources.");
  }
  const sourceRevision = git("rev-parse", "HEAD");
  const checks = [];
  if (mode === "primitives") {
    const { signedPolygonArea, clipPolygonToConvex, decomposePolygonConvex, clipPolygonToPieces } =
      await import(productionPath("packages/bim-kernel/src/drawing/polygon-clip.ts"));
    for (const { id, input } of [rectangleOverlap, concaveDiagonal, fractional]) {
      const ring = input.slab.outer;
      const expected = asNumber(div(signedDoubleArea(ring.map(point)), rat(2n)));
      agree(signedPolygonArea(outline(ring)), expected, id);
      agree(signedPolygonArea(outline([...ring].reverse())), -expected, id + " reverse");
      checks.push({ id: "signed-area-" + id, expectedMm2: expected });
    }
    const { input } = fractional;
    const exactOverlap = asNumber(parseRat(roomCoverage(input).overlapArea.value));
    const clipped = clipPolygonToConvex(outline(input.rooms[0].outer), outline(input.rooms[1].outer));
    agree(Math.abs(signedPolygonArea(clipped)), exactOverlap, "convex diagonal clipping");
    checks.push({ id: "convex-diagonal-clip", expectedMm2: exactOverlap });
    const lSlab = { outer: concaveDiagonal.input.slab.outer };
    const exactClipping = roomCoverage({ ...concaveDiagonal.input, slab: lSlab, rooms: concaveDiagonal.input.rooms.slice(0, 1) });
    assert.equal(exactClipping.status, "checked");
    const expected = asNumber(parseRat(exactClipping.coveredArea.value));
    const parts = clipPolygonToPieces(outline(concaveDiagonal.input.rooms[0].outer), decomposePolygonConvex(outline(lSlab.outer)));
    agree(parts.reduce((sum, ring) => sum + Math.abs(signedPolygonArea(ring)), 0), expected, "concave clipping without holes");
    checks.push({ id: "concave-clip-no-holes", expectedMm2: expected });
  } else {
    const { floorRoomCoverage } = await import(productionPath("packages/bim-kernel/src/spaces/floor-coverage.ts"));
    const { measureIn } = await import(productionPath("packages/bim-units/src/quantity.ts"));
    const level = { id: "ground", kind: "level", name: "Ground", elevation: 0 };
    for (const { id, input } of mode === "rectangle" ? [rectangleOverlap] : oracleFixtures.filter(({ input }) => input.rooms.every((room) => !room.holes))) {
      const slab = { id: "floor", kind: "slab", outline: outline(input.slab.outer),
        placement: { kind: "area", levelId: level.id, outline: outline(input.slab.outer), holes: input.slab.holes?.map(outline) } };
      const rooms = input.rooms.map((room) => ({ id: room.id, kind: "room", outline: outline(room.outer), partition: { level: level.name } }));
      const byId = new Map([slab, ...rooms].map((element) => [element.id, element]));
      const actual = floorRoomCoverage((key) => byId.get(key), slab.id, rooms.map(({ id }) => id), [level]);
      assert.equal(actual.status, "checked", id + ": " + actual.reason);
      const reference = roomCoverage(input);
      assert.equal(reference.status, "checked", id + " reference");
      const expected = totalsOf(reference).map((text) => asNumber(parseRat(text)));
      const actualAreas = [actual.floorArea, actual.coveredArea, actual.unclaimed.area, actual.overlap.area].map((value) => measureIn(value, "mm2"));
      actualAreas.forEach((value, i) => agree(value, expected[i], id + " area index " + i));
      checks.push({ id, expectedMm2: expected, measuredMm2: actualAreas });
    }
  }
  console.log(JSON.stringify({ mode, sourceRevision, comparisonTolerance: "max(1e-8 mm2, expected magnitude * 1e-12)",
    assertions: checks.length, checks }, null, 2));
}
