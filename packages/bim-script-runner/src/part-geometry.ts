/**
 * The solid geometry engine inside the script child. The host loads the same
 * engine before it checks a model (`initPartGeometry`), so without it here
 * `checks.clashReport` in a script would read a modeled part as its feature
 * boxes, where a hollow counts as solid, and answer differently from the
 * `clashes` option on the same model.
 *
 * The child may read no file but its own bundle, so the build puts the
 * engine's WebAssembly in it (`SCRIPT_CHILD_BUNDLE` in build.ts). The engine
 * is registered with the kernel and returned to nobody: the kit exports no way
 * to it, and nothing goes on a global.
 */
import { MeshCache, loadManifoldEngine } from "@permitzip/bim-geometry";
import { setPartMeshProvider } from "@permitzip/bim-kernel";
import manifoldWasm from "manifold-3d/manifold.wasm";

/** Loads and registers the engine. When it can't load, the run goes on and each finding on a modeled part says it is approximate. */
export async function loadPartGeometry(): Promise<void> {
  try {
    setPartMeshProvider(new MeshCache(await loadManifoldEngine(manifoldWasm)));
  } catch (err: unknown) {
    console.error("[script-runner] the part geometry engine didn't load; modeled parts are checked by their feature boxes", err);
  }
}
