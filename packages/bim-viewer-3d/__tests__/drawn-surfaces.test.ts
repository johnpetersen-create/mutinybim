/**
 * @jest-environment jsdom
 *
 * Surfaces with no picture of their own look like what they are named: a frame
 * with no material is painted metal and not wood, marble has a few broken veins
 * and not a map of contour lines, wool has fibers every way, and a foam board
 * is smooth.
 */
import type { MaterialDef } from "@permitzip/bim-kernel";
import { paintPatternsWith } from "../src/pattern-painter";
import { synthesizePatternBuffers, type PatternJob } from "../src/pattern-synthesis";
import { buildPbrMaterial, clearPbrTextureCache } from "../src/pbr-textures";

const SIZE = 256;
const asked: PatternJob[] = [];
beforeEach(() => {
  asked.length = 0;
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => undefined })) as unknown as HTMLCanvasElement["getContext"]);
  paintPatternsWith(() => ({ postMessage: ({ job }: { job: PatternJob }) => void asked.push(job), terminate: () => undefined }) as unknown as Worker);
});
afterEach(() => {
  paintPatternsWith(null);
  clearPbrTextureCache();
  jest.restoreAllMocks();
});

const jobFor = (group: string, matDef: MaterialDef | null) => {
  buildPbrMaterial({ group, color: 0x3c3a37, roughness: 0.42, metalness: 0, physical: true, matDef, ...(matDef ? { materialId: matDef.id } : {}) });
  return asked.at(-1);
};
/** The red of each pixel, and how far the picture's opposite edges differ next to how far neighbors do. */
const reds = (job: Pick<PatternJob, "pattern" | "variant" | "rgb">) => {
  const { albedo } = synthesizePatternBuffers(job.pattern, job.variant, job.rgb, SIZE);
  const at = (x: number, y: number) => albedo[((y % SIZE) * SIZE + (x % SIZE)) * 4]!;
  const apart = (x: number) => Array.from({ length: SIZE }, (_, i) => Math.abs(at(x, i) - at(x + 1, i)) + Math.abs(at(i, x) - at(i, x + 1))).reduce((a, b) => a + b) / SIZE;
  return { at, seam: apart(SIZE - 1), inside: apart(SIZE / 2 - 1) };
};

it("gives a frame with no material the grain of metal, not of wood", () => {
  expect(jobFor("filler", null)).toMatchObject({ pattern: "metal" });
});

it("draws wool for a batt and a smooth face for a board or a jacket", () => {
  const drawn = (id: string) => jobFor("insulation", { id, name: id, color: "#d4b982", pattern: "insulation" })!.variant;
  expect(["architecture.batt_insulation", "project.loose_fill"].map(drawn)).toEqual(["default", "default"]);
  expect(["project.xps_ci", "project.polyiso_roof", "plumbing_gas.pipe_insulation_asj"].map(drawn)).toEqual(["foam", "foam", "foam"]);
});

it("has few veins in marble, most of them broken, with no seam where it repeats", () => {
  const white = reds({ pattern: "stone", variant: "marble", rgb: [238, 236, 230] });
  const rows = Array.from({ length: SIZE }, (_, y) => Array.from({ length: SIZE }, (_, x) => white.at(x, y)));
  const veined = rows.flat().filter((r) => r < 205).length / SIZE ** 2;
  expect(veined).toBeGreaterThan(0.002);
  expect(veined).toBeLessThan(0.06);
  // Contour lines crossed nearly every row and column. Veins leave some of the slab clean.
  expect(rows.filter((row) => Math.min(...row) > 205).length / SIZE).toBeGreaterThan(0.15);
  expect(white.seam).toBeLessThan(white.inside * 2 + 2);
  // Dark marble has light veins.
  const dark = reds({ pattern: "stone", variant: "marble", rgb: [52, 54, 56] });
  expect(Math.max(...rows.flatMap((_, y) => rows.map((_, x) => dark.at(x, y))))).toBeGreaterThan(85);
});

it("lays wool's fibers every way, with no seam", () => {
  const wool = reds({ pattern: "insulation", variant: "default", rgb: [212, 185, 130] });
  let across = 0, down = 0;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) { across += Math.abs(wool.at(x, y) - wool.at(x + 1, y)); down += Math.abs(wool.at(x, y) - wool.at(x, y + 1)); }
  expect(Math.max(across, down) / Math.min(across, down)).toBeLessThan(1.25);
  expect(across / SIZE ** 2).toBeGreaterThan(2);
  expect(wool.seam).toBeLessThan(wool.inside * 2 + 2);
});
