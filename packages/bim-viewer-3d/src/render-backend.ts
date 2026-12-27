import type * as THREE from "three";
import type { RenderStyleDef } from "./render-style-point";

/**
 * Pluggable 3D rendering backend contract for `ModelViewer3D`.
 *
 * Allows realtime post-processing pipelines (GTAO + Bloom + SMAA), progressive
 * multi-sample studio renderers, WebGPU path-tracers, or external live-link
 * scene bridges (Blender / Unreal / USD / glTF) to plug into the viewer
 * without hard-coding renderer internals inside `ModelViewer3D`.
 */

export interface RenderBackendProgress {
  /** Number of accumulated samples (0 when realtime / non-progressive). */
  readonly samples: number;
  /** Target sample count for convergence (0 when realtime). */
  readonly targetSamples: number;
  /** True once progressive accumulation has reached `targetSamples`. */
  readonly converged: boolean;
}

export interface RenderBackendFrame {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly style: RenderStyleDef;
  readonly quality: "draft" | "standard" | "high";
  /** True when the camera moved or scene geometry/lighting changed since the prior frame. */
  readonly dirty: boolean;
  /** Someone walks here: the picture must keep up with them, and thin things must hold still as they pass. */
  readonly walking?: boolean;
}

export interface RenderBackend {
  readonly id: string;
  readonly label: string;
  /** True if this backend progressively refines frames while the camera is still. */
  readonly progressive: boolean;
  /** Resize internal render targets to match the viewport CSS size and device pixel ratio. */
  resize(width: number, height: number, pixelRatio: number): void;
  /** Discard any accumulated temporal samples (called on camera move, model edit, or lighting change). */
  resetAccumulation(): void;
  /**
   * Render one frame. Returns true if the backend handled drawing to the canvas. World matrices are
   * up to date when it is called and three.js doesn't redo them, so a backend that adds or moves
   * something here calls `updateMatrixWorld()` on it.
   */
  render(frame: RenderBackendFrame): boolean;
  /** Current progressive refinement status. */
  progress(): RenderBackendProgress;
  /** Release all GPU render targets, shaders, and auxiliary resources. */
  dispose(): void;
}

export type RenderBackendFactory = (renderer: THREE.WebGLRenderer, scene: THREE.Scene) => RenderBackend;

const BACKEND_REGISTRY = new Map<string, RenderBackendFactory>();

/** Register a custom 3D rendering backend factory by id (e.g. `"viewer.studio"`, `"addon.pathtracer"`). */
export function registerRenderBackend(id: string, factory: RenderBackendFactory): void {
  BACKEND_REGISTRY.set(id, factory);
}

/** Unregister a rendering backend factory by id. */
export function unregisterRenderBackend(id: string): void {
  BACKEND_REGISTRY.delete(id);
}

/** Look up a registered rendering backend factory by id. */
export function renderBackendFactory(id: string): RenderBackendFactory | null {
  return BACKEND_REGISTRY.get(id) ?? null;
}

/** List all currently registered rendering backend ids. */
export function registeredRenderBackendIds(): readonly string[] {
  return [...BACKEND_REGISTRY.keys()].sort();
}
