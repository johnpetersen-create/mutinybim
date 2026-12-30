/** @jest-environment node */
// G-928 (#2272): the Showcase's synthetic room scan, its fixture file, and the sheet the fit and deviation print on.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { drawingCaps, buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { copyOfShowcase, SCAN_SHOWCASE_FILE, SCAN_SHOWCASE_LINK, SCAN_SHOWCASE_SHEET, showcaseScanCloud, syntheticScanLas } from "../src/seed";
import { showcaseScanCandidates, showcaseScanDeviationRows, showcaseScanOverrunRow } from "../src/seed/showcase-scan";

const FIXTURE = resolve(__dirname, "../../bim-script/examples/fixtures", SCAN_SHOWCASE_FILE);

it("is the fixture file byte for byte, under the digest the link names", () => {
  const written = syntheticScanLas();
  const fixture = new Uint8Array(readFileSync(FIXTURE));
  expect(Buffer.from(written).equals(Buffer.from(fixture))).toBe(true);
  expect(`sha384:${createHash("sha384").update(fixture).digest("hex")}`).toBe(SCAN_SHOWCASE_LINK.digest);
});

it("links it in metres at a stated placement, marked synthetic, citing no coordinate system", () => {
  expect(SCAN_SHOWCASE_LINK).toMatchObject({ units: "m", synthetic: true, basis: { kind: "stated", translationMm: { x: -60000, y: 92000, z: 0 }, rotationDeg: 0 } });
  const cloud = showcaseScanCloud();
  expect(cloud.crs).toEqual({ records: [], wkt: null, interpreted: false });
  expect(cloud.boundsMm.min[0]).toBeGreaterThan(-60200);
  expect(cloud.boundsMm.max[1]).toBeLessThan(96200);
});

it("fits the room's four walls and the partition split by its door", () => {
  const fits = showcaseScanCandidates();
  expect(fits).toHaveLength(6);
  expect(fits.every((f) => f.faces === 2)).toBe(true);
  expect(fits.map((f) => f.thicknessMm! >= 190 ? "wall" : "partition")).toEqual(["wall", "wall", "wall", "wall", "partition", "partition"]);
  // The south wall's centre line runs corner to corner within 5 mm.
  const south = fits.find((f) => Math.abs(f.start.y - 92000) < 5 && Math.abs(f.end.y - 92000) < 5)!;
  expect(Math.min(south.start.x, south.end.x)).toBeCloseTo(-60000, -1);
  expect(Math.max(south.start.x, south.end.x)).toBeCloseTo(-54000, -1);
});

it("finds the bowed east wall beyond 10 mm and the west wall within", () => {
  const fits = showcaseScanCandidates();
  const rows = showcaseScanDeviationRows();
  const east = fits.findIndex((f) => Math.abs(f.start.x + 54000) < 20 && Math.abs(f.end.x + 54000) < 20);
  const west = fits.findIndex((f) => Math.abs(f.start.x + 60000) < 20 && Math.abs(f.end.x + 60000) < 20);
  expect(rows.find((r) => r.no === String(east + 1))?.status).toBe("Beyond 10 mm");
  expect(rows.find((r) => r.no === String(west + 1))?.status).toBe("Within 10 mm");
});

it("reports the chosen tolerance for each candidate", () => {
  const rows = showcaseScanDeviationRows(showcaseScanCloud(), showcaseScanCandidates(), 20);
  expect(rows).toHaveLength(6);
  expect(rows.every((row) => row.status?.endsWith("20 mm"))).toBe(true);
});

it("lists only the length past the room as not measured when a wall is drawn too long", () => {
  const cloud = showcaseScanCloud();
  const fits = showcaseScanCandidates(cloud);
  expect(showcaseScanDeviationRows(cloud, fits).map((r) => r.unmeasured)).toEqual(Array(6).fill("None"));
  const row = showcaseScanOverrunRow(cloud, fits)[0]!;
  const [from, to] = row.unmeasured!.split(" to ").map(Number);
  const length = fits[0]!.lengthMm / 1000;
  // The wall it meets there has points through its own thickness, so the unmeasured length can start that far past the
  // end, and a sample spacing (20 mm) more.
  const crossing = Math.max(...fits.map((f) => f.thicknessMm ?? 0)) / 1000;
  expect(Math.abs(from! - length)).toBeLessThan(crossing + 0.02);
  expect(to).toBeCloseTo(length + 1.5, 2);
});

it("prints G-928 with both tables in the Showcase", () => {
  const model = copyOfShowcase("showcase-scan");
  const sheet = model.elements[SCAN_SHOWCASE_SHEET];
  expect(sheet).toMatchObject({ kind: "sheet", number: "G-928" });
  expect(JSON.stringify(sheet)).toContain("SCAN TO WALLS");
  const svg = sceneToSvg(buildSheetSceneFor(model, SCAN_SHOWCASE_SHEET, { projectName: "Showcase" }));
  expect(svg).toContain(drawingCaps("BEYOND 10 mm"));
  expect(svg).toContain("WITHIN 10 mm");
  expect(svg).toContain("NOT MEASURED");
  expect(svg.replace(/<[^>]+>|\s+/gu, " ")).toMatch(/TOO LONG/u);
  expect(svg.replace(/\s+/gu, " ")).toMatch(/MADE.UP, NOT A REAL SCAN/u);
}, 300_000);
