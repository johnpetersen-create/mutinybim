/**
 * The whole 3D viewer without a graphics card: the real drawing, walk, use and
 * collision code, and a renderer that draws nothing. The test file must mock
 * three with `headlessThree` and Fragments with `headlessFragments`.
 */
import type * as THREE from "three";
import type { ModelViewer3D } from "../src/viewer";

/** `three` with a renderer that answers everything and draws nothing. */
export function headlessThree(actual: typeof THREE): typeof THREE {
  class WebGLRenderer {
    readonly domElement: HTMLCanvasElement;
    readonly shadowMap = { enabled: false, autoUpdate: false, needsUpdate: false };
    readonly info = { autoReset: true, reset() {}, render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } };
    readonly capabilities = { maxTextures: 16, getMaxAnisotropy: () => 1 };
    clippingPlanes: THREE.Plane[] = [];
    constructor({ canvas }: { canvas: HTMLCanvasElement }) { this.domElement = canvas; }
    getContext() {
      return { getExtension: () => null, getParameter: (name: string) => (name === "RENDERER" ? "SwiftShader" : 4096), RENDERER: "RENDERER", MAX_TEXTURE_SIZE: "MAX", isContextLost: () => false };
    }
    getPixelRatio() { return 1; }
    setPixelRatio() {}
    setSize() {}
    setAnimationLoop() {}
    getRenderTarget() { return null; }
    setRenderTarget() {}
    compileAsync() { return Promise.resolve(); }
    compile() {}
    render() {}
    dispose() {}
    forceContextLoss() {}
  }
  return { ...actual, WebGLRenderer } as unknown as typeof THREE;
}

export function headlessFragments(): object {
  class FragmentsModels {
    readonly settings = {};
    readonly models = { list: new Map(), materials: { list: { onItemSet: { add() {} }, values: () => [] } } };
    update() { return Promise.resolve(); }
    dispose() { return Promise.resolve(); }
  }
  return { FragmentsModels };
}

/** What a test may turn by hand: a frame, and the parts of the walk it reads. */
export interface ViewerInside {
  tick(): void;
  nextFrameDelta(): number;
}

/** A viewer on a page of its own size, and a clock the test turns. */
export function headlessViewer(Viewer: typeof ModelViewer3D) {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  // jsdom has no 2D canvas and says so each time; the viewer draws without one.
  HTMLCanvasElement.prototype.getContext = () => null;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const viewer = new Viewer(container, { workerUrl: "" });
  const inside = viewer as unknown as ViewerInside;
  const frame = 1 / 60;
  inside.nextFrameDelta = () => frame;
  return {
    viewer,
    /** Let this much time pass, a sixtieth of a second at a time. */
    pass(seconds: number) { for (let left = seconds; left > 1e-9; left -= frame) inside.tick(); },
    dispose() { viewer.dispose(); container.remove(); },
  };
}
