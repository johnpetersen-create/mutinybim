/**
 * Run the real demo server from one Node module. Loading the workspace one
 * file at a time through the TypeScript loader used to dominate startup,
 * including when the editor bundle was already cached.
 */
import { build, stop } from "esbuild";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));

async function start() {
  if (process.env.MUTINYBIM_OPT_IN_ADDONS?.trim()) {
    // A dynamically imported add-on and the server must use the same kernel
    // registry. Keep the source module graph for user-supplied packages.
    const { register } = await import("tsx/esm/api");
    register();
    await import("../src/server.ts");
    return;
  }

  // A private folder under this checkout keeps Node package resolution
  // intact on Windows and Unix. Separate launches never share stale code.
  const temp = path.join(root, "tmp");
  await mkdir(temp, { recursive: true });
  const dir = await mkdtemp(path.join(temp, "devserver-"));
  try {
    const entry = path.join(dir, "server.mjs");
    const dependencies = await readdir(path.join(root, "node_modules"));
    await build({
      absWorkingDir: root,
      entryPoints: ["packages/bim-devserver/src/server.ts"],
      outfile: entry,
      tsconfig: "packages/tsconfig.bim.json",
      platform: "node",
      target: "node22",
      format: "esm",
      bundle: true,
      // Keep the workspace together, including library subpaths. Let Node
      // resolve third-party dependencies and their native binaries normally.
      external: dependencies.filter(name => !name.startsWith(".") && name !== "@permitzip"),
      plugins: [{
        name: "source-relative-assets",
        setup(builder) {
          // Keep source-relative paths for sheet fonts, the editor build,
          // bundled assets, the people offered by name (node-fs), the
          // server's own project root and the scripts
          // linked models run in their own processes (convert, read, and the
          // shared linked IFC reader's Fragments worker in bim-mcp).
          // A quoted "import.meta.url" is a name, such as the script
          // runner's own bundler setting, and stays as it is.
          builder.onLoad({ filter: /(?:^|[\\/])(server|build|pdf|render-images|part-preview|linked-models|local-proposals|node-fs)\.ts$|[\\/]linked-ifc[\\/]surfaces\.ts$/ }, async ({ path: file }) => ({
            loader: "ts",
            contents: (await readFile(file, "utf8")).replaceAll(/(?<!["'`])\bimport\.meta\.url\b/g, JSON.stringify(pathToFileURL(file).href)),
          }));
        },
      }],
    });
    // Release the compiler and its working memory before loading the model.
    // The editor starts its own esbuild service when first requested.
    await stop();
    await import(pathToFileURL(entry).href);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

await start();
