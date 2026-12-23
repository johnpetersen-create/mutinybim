/** The geometry engine's WebAssembly as bytes: esbuild's `binary` loader puts it in the script child's bundle (build.ts). */
declare module "manifold-3d/manifold.wasm" {
  const bytes: Uint8Array;
  export default bytes;
}
