/**
 * @jest-environment jsdom
 *
 * A still picture asked for while finishes' patterns are being painted is
 * drawn once they are in, whether the worker paints them or breaks.
 */
import { paintPatternsWith } from "../src/pattern-painter";
import { paintPattern, type PatternJob } from "../src/pattern-synthesis";
import { buildPbrMaterial, clearPbrTextureCache } from "../src/pbr-textures";
import { captureViewerStill } from "../src/still-capture";
import { ModelViewer3D } from "../src/viewer";

jest.mock("../src/still-capture", () => ({ captureViewerStill: jest.fn() }));

const noop = () => undefined;
interface Asked { readonly id: number; readonly job: PatternJob }

/** The page with a wall whose brick is still being painted: the viewer, and the worker's two ways out. */
function painting() {
  const asked: Asked[] = [];
  const worker = { onmessage: null as ((event: { data: unknown }) => void) | null, onerror: null as ((event: { message: string; preventDefault: () => void }) => void) | null, postMessage: (job: Asked) => { asked.push(job); }, terminate: noop };
  paintPatternsWith(() => worker as unknown as Worker);
  const paint = (name: string, pattern: "brick" | "wood") => buildPbrMaterial({ group: "wall", color: 0x8f5446, roughness: 0.8, metalness: 0, physical: true, matDef: { id: `test.${name}`, name, color: "#8f5446", pattern } });
  const walls = [paint("Brick", "brick"), paint("Wood", "wood")];
  /** How wide each pattern is where it is drawn: 1 is the plain colour. */
  const widths = () => walls.map(({ map }) => (map?.image as HTMLCanvasElement).width);

  const drawnWith: number[][] = [];
  jest.mocked(captureViewerStill).mockImplementation(async () => {
    drawnWith.push(widths());
    return {} as Awaited<ReturnType<typeof captureViewerStill>>;
  });
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  Object.assign(view, {
    bareBatches: [],
    mode: "3d", visualStyle: "realistic", realisticStyle: {}, activeBackend: null, loadRealisticModule: async () => ({}), setAtmosphere: noop,
    size: () => ({ width: 800, height: 600 }), renderer: { setSize: noop }, camera: noop,
  });
  return {
    view, widths, drawnWith,
    answer: () => {
      const next = asked.shift();
      if (!next) throw new Error("nothing left to paint");
      worker.onmessage?.({ data: { id: next.id, painted: paintPattern(next.job) } });
    },
    breakDown: () => worker.onerror?.({ message: "out of memory", preventDefault: noop }),
  };
}
const turns = () => new Promise((resolve) => { setTimeout(resolve); });

beforeEach(() => {
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: noop,
  })) as unknown as HTMLCanvasElement["getContext"]);
});
afterEach(() => {
  paintPatternsWith(null);
  clearPbrTextureCache();
  jest.restoreAllMocks();
});

test("a still is drawn only once every pattern is in", async () => {
  const { view, widths, drawnWith, answer } = painting();
  expect(widths()).toEqual([1, 1]);
  const still = view.captureStill({});
  await turns();
  answer();
  await turns();
  expect(drawnWith).toEqual([]);
  answer();
  await still;
  expect(drawnWith).toEqual([[512, 512]]);
  await view.captureStill({});
  expect(drawnWith).toHaveLength(2);
});

test("a still doesn't wait for a worker that breaks: the page paints the rest, and the still has it", async () => {
  jest.spyOn(console, "error").mockImplementation(noop);
  const { view, drawnWith, answer, breakDown } = painting();
  const still = view.captureStill({});
  await turns();
  answer();
  breakDown();
  await still;
  expect(drawnWith).toEqual([[512, 512]]);
});
