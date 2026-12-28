/**
 * @jest-environment jsdom
 *
 * The pattern a Realistic view draws when a finish has no scan, or a device no
 * room for one: a door or a column can't show the joints of boards or panels.
 */
import { setDeviceTierOverrideForTests } from "../src/device-profile";
import { clearPbrTextureCache, proceduralPbrMaps } from "../src/pbr-textures";

const drawings: { size: number; data: Uint8ClampedArray }[] = [];

beforeEach(() => {
  drawings.length = 0;
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (image: ImageData) => { drawings.push({ size: image.width, data: image.data }); },
  })) as unknown as HTMLCanvasElement["getContext"]);
});
afterEach(() => {
  clearPbrTextureCache();
  setDeviceTierOverrideForTests(null);
  jest.restoreAllMocks();
});

/** How much darker than the picture its darkest straight line is, across or up. A joint is a line that is dark all along. */
function joint({ size, data }: { size: number; data: Uint8ClampedArray }): number {
  const across = new Float64Array(size), up = new Float64Array(size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const v = data[(y * size + x) * 4]! / size;
    across[y]! += v;
    up[x]! += v;
  }
  const mean = across.reduce((sum, v) => sum + v, 0) / size;
  return mean - Math.min(...across, ...up);
}

const color = (pattern: "metal" | "wood" | "concrete", hex: string, id: string) => {
  drawings.length = 0;
  expect(proceduralPbrMaps(pattern, hex, id)).not.toBeNull();
  // One point of its plain color stands in until the pattern is painted.
  return drawings.find(({ size }) => size > 1)!;
};

it.each(["standard", "constrained"] as const)("draws metal and joinery wood with no joints on a %s device, and keeps them on boards", (tier) => {
  setDeviceTierOverrideForTests(tier);
  expect(joint(color("metal", "#2b2e33", "architecture.charcoal_metal"))).toBeLessThan(5);
  expect(joint(color("metal", "#b8bcc0", "architecture.brushed_stainless"))).toBeLessThan(8);
  expect(joint(color("wood", "#b88c5a", "architecture.wood_oak"))).toBeLessThan(16);
  expect(joint(color("wood", "#5c402c", "architecture.walnut_wood"))).toBeLessThan(16);
  expect(joint(color("wood", "#b88a60", "architecture.cedar_siding"))).toBeGreaterThan(40);
});

it("draws joints on concrete only where it is cast in panels or laid in blocks, and faintly", () => {
  setDeviceTierOverrideForTests("standard");
  expect(joint(color("concrete", "#d4d1c9", "civil.concrete_sidewalk"))).toBeLessThan(7);
  const panels = joint(color("concrete", "#c4c1b8", "struct.precast_concrete"));
  expect(panels).toBeGreaterThan(7);
  expect(panels).toBeLessThan(16);
  // Mortar is a shade lighter than the block, so its lines aren't dark ones.
  expect(joint(color("concrete", "#9e9d97", "architecture.cmu_concrete"))).toBeLessThan(7);
});
