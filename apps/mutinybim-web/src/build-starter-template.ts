/**
 * Builds the sample starter ahead of time (the container image does this so a
 * restart doesn't wait for it). The server builds it on start otherwise.
 *
 *   MUTINYBIM_WEB_STARTER_TEMPLATE=/app/starter-template node --import tsx apps/mutinybim-web/src/build-starter-template.ts
 */
import { statSync } from "node:fs";
import path from "node:path";
import { readStarterTemplate, writeStarterTemplate } from "./starter-template";

const file = process.env.MUTINYBIM_WEB_STARTER_TEMPLATE;
if (!file) {
  console.error("[mutinybim-web] set MUTINYBIM_WEB_STARTER_TEMPLATE to the file the sample starter goes in");
  process.exit(1);
}

const started = performance.now();
const out = path.resolve(file);
writeStarterTemplate(out);
// Read back as the server will, so an image never ships a template its own server refuses.
readStarterTemplate(out);
console.log("[mutinybim-web] sample starter built", { file: out, bytes: statSync(out).size, ms: Math.round(performance.now() - started) });
