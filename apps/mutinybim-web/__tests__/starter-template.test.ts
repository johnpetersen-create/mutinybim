/** @jest-environment node */
// The image keeps the sample starter already built, so a restart doesn't hold
// everyone up for it. A file that can't be trusted is never used: the server
// builds the starter instead. The build is faked: this checks the file, not the campus.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeMeshFile } from "@permitzip/bim-kernel";
import { adoptStarterTemplate, sourcesDigest, writeStarterTemplate } from "../src/starter-template";

const SHOWCASE = "../../../packages/bim-first-party/src/seed/showcase";
type Models = typeof import("../src/models");
type Kernel = typeof import("@permitzip/bim-kernel");

const mesh = encodeMeshFile(new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]));
const meshDigest = `sha384:${createHash("sha384").update(mesh).digest("hex")}`;
const model = (name: string) => ({ revision: 7, connections: [], settings: {}, elements: { a: { id: "a", kind: "level", name, elevationMm: 0 } } });
const kept = (contents: unknown = model("Kept")) => ({ contents: JSON.stringify(contents), meshFiles: [[meshDigest, mesh] as const] });

let dir: string;
let file: string;
let warned: jest.SpyInstance;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "mutiny-starter-template-"));
  file = path.join(dir, "starter-template");
  warned = jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** A server's start on `file`: what a new sample model then is, and how often the Showcase was built. */
function start(): { name: unknown; revision: number; builds: number; meshLoaded: boolean } {
  let builds = 0;
  let out!: ReturnType<typeof start>;
  jest.isolateModules(() => {
    jest.doMock(SHOWCASE, () => ({ createShowcaseDemoModel: (modelId: string) => { builds += 1; return { modelId, ...model("Built") }; } }));
    const { prepareStarterTemplates, starterModel }: Models = require("../src/models");
    prepareStarterTemplates(file);
    const made = starterModel("m-1", "sample");
    expect(made.modelId).toBe("m-1");
    const { meshFileBodies }: Kernel = require("@permitzip/bim-kernel");
    const level = Object.values(made.elements)[0];
    out = { name: level && "name" in level ? level.name : undefined, revision: made.revision, builds, meshLoaded: meshFileBodies.has(null, meshDigest) };
  });
  return out;
}

test("a start copies the stored starter and its mesh files, and builds nothing", () => {
  writeStarterTemplate(file, kept());
  expect(start()).toEqual({ name: "Kept", revision: 7, builds: 0, meshLoaded: true });
  expect(warned).not.toHaveBeenCalled();
});

test("a start builds the starter when the stored one can't be used", () => {
  writeStarterTemplate(file, kept(), "sha384:other");
  expect(start()).toMatchObject({ name: "Built", builds: 1 });
});

const change = (to: (text: string) => string) => { writeStarterTemplate(file, kept()); writeFileSync(file, to(readFileSync(file, "utf8"))); };
test("a missing mesh file forces a fresh build before the starter is adopted", () => {
  change((text) => {
    const end = text.indexOf("\n");
    const header: unknown = JSON.parse(text.slice(0, end));
    if (!header || typeof header !== "object") throw new Error("Missing header");
    return JSON.stringify({ ...header, meshFiles: [] }) + text.slice(end);
  });
  expect(start()).toMatchObject({ name: "Built", builds: 1, meshLoaded: false });
  expect(warned.mock.calls[0][1].why).toMatch(/digest/);
});

test.each<[string, () => void, RegExp]>([
  ["is missing", () => undefined, /ENOENT/],
  ["was built by other code", () => writeStarterTemplate(file, kept(), "sha384:other"), /other code/],
  ["was changed", () => change((text) => text.replace("Kept", "Kepp")), /digest/],
  ["is cut short", () => change((text) => text.slice(0, 40)), /cut short/],
  ["lost its end", () => change((text) => text.slice(0, -10)), /digest/],
  ["is empty", () => writeFileSync(file, ""), /cut short/],
])("a stored starter that %s is refused, and the log says why", (_what, write, why) => {
  write();
  expect(adoptStarterTemplate(file)).toBe(false);
  expect(warned).toHaveBeenCalledTimes(1);
  expect(warned.mock.calls[0][1].why).toMatch(why);
});

test("a model without records, or one that names an id, is never stored", () => {
  expect(() => writeStarterTemplate(file, kept({ ...model("x"), elements: {} }))).toThrow();
  expect(() => writeStarterTemplate(file, kept({ ...model("x"), modelId: "m" }))).toThrow("names a model id");
});

test("the sources digest follows a file's text and place and the libraries, and not the tests", () => {
  const put = (name: string, text: string) => { mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); writeFileSync(path.join(dir, name), text); };
  put("package-lock.json", "1");
  put("packages/a/src/one.ts", "1");
  const first = sourcesDigest(dir);
  put("packages/a/__tests__/one.test.ts", "t");
  put("packages/a/node_modules/x/index.js", "n");
  expect(sourcesDigest(dir)).toBe(first);
  put("packages/a/src/one.ts", "2");
  const changed = sourcesDigest(dir);
  put("packages/a/src/one.ts", "1");
  put("package-lock.json", "2");
  const libraries = sourcesDigest(dir);
  put("package-lock.json", "1");
  put("packages/b/src/one.ts", "1");
  expect(new Set([first, changed, libraries, sourcesDigest(dir)]).size).toBe(4);
});

test("the image builds the starter where its server reads it, after the packages it is built from", () => {
  const docker = readFileSync(path.resolve(__dirname, "../Dockerfile"), "utf8");
  const at = ["COPY package.json package-lock.json ./", "COPY packages ./packages", "ENV MUTINYBIM_WEB_STARTER_TEMPLATE=/app/starter-template", "RUN node --import tsx apps/mutinybim-web/src/build-starter-template.ts"].map((line) => docker.indexOf(line));
  expect(at.every((n, i) => n > (i ? at[i - 1]! : 0))).toBe(true);
});

test("the machine's settings and the image give the server's heap the same limit, with room left for what it starts", () => {
  const [docker, fly] = ["../Dockerfile", "../fly.toml"].map((file) => readFileSync(path.resolve(__dirname, file), "utf8"));
  const limit = (text = "") => Number(text.match(/^\s*NODE_OPTIONS ?= ?"?--max-old-space-size=(\d+)/m)?.[1]);
  const machine = Number(fly?.match(/^\s*memory = "(\d+)gb"/m)?.[1]) * 1024;
  expect(limit(fly)).toBe(limit(docker));
  // One drawing process at its limit (2 GB), and 1 GB for the system.
  expect(limit(fly)).toBeLessThanOrEqual(machine - 3 * 1024);
});
