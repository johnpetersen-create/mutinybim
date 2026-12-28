import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const shared = { absWorkingDir: here, bundle: true, legalComments: "eof" };
await mkdir(here + "dist", { recursive: true });
await Promise.all([
  copyFile(here + "index.html", here + "dist/index.html"),
  build({
    ...shared,
    entryPoints: ["src/entry.js"],
    platform: "browser",
    format: "esm",
    target: "es2022",
    minify: true,
    jsx: "automatic",
    outfile: "dist/meeting.js",
  }),
  build({
    ...shared,
    stdin: {
      contents: '@import "./src/style.css"; @import "./src/banner.css";',
      loader: "css",
      resolveDir: here,
    },
    minify: true,
    outfile: "dist/meeting.css",
  }),
  build({
    ...shared,
    entryPoints: ["start.ts"],
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile: "dist/server.cjs",
  }),
]);
