/**
 * @jest-environment node
 *
 * A deploy restarts the app with a new editor build. The editor page in an open
 * tab asks /dist/build.json which one the app serves now.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp, type App } from "../src/app";

let dataDir: string;
let app: App | null = null;

/** The prebuilt editor folder a deployed image carries, cut down to what the server reads. */
async function imageWith(build: string): Promise<void> {
  const dir = path.join(dataDir, "editor-build");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "app.js"), "void 0;\n");
  await writeFile(path.join(dir, "styles.css"), "");
  await writeFile(path.join(dir, "build.json"), JSON.stringify({ build }));
  await writeFile(path.join(dir, "report.json"), JSON.stringify({ builtAt: "2100-01-01T00:00:00.000Z", inputs: [], optInAddOns: [] }));
}

async function deploy(build: string): Promise<string> {
  await app?.close();
  await imageWith(build);
  app = createApp({ port: 0, host: "127.0.0.1", origin: "http://127.0.0.1", secure: false, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null });
  const { server } = app;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-page-build-"));
  jest.replaceProperty(process, "env", { ...process.env, MUTINYBIM_WEB_BUILD: undefined, MUTINYBIM_OPT_IN_ADDONS: undefined });
});

afterEach(async () => {
  await app?.close();
  app = null;
  await rm(dataDir, { recursive: true, force: true });
});

it("tells an open tab which editor build the app serves after each deploy, and nothing else", async () => {
  const before = await fetch(`${await deploy("build-a")}/dist/build.json`);
  expect(before.status).toBe(200);
  expect(before.headers.get("cache-control")).toBe("private, no-cache");
  const etag = before.headers.get("etag") ?? "";
  expect(etag).not.toBe("");
  expect(await before.json()).toEqual({ build: "build-a" });

  const same = await fetch(`${await deploy("build-a")}/dist/build.json`, { headers: { "if-none-match": etag } });
  expect(same.status).toBe(304);

  const after = await fetch(`${await deploy("build-b")}/dist/build.json`, { headers: { "if-none-match": etag } });
  expect(await after.json()).toEqual({ build: "build-b" });
});

it("lets the 3D view fetch the pictures inside a GLB, which three.js reads from blob addresses", async () => {
  const page = await fetch(`${await deploy("build-a")}/login`);
  const connect = (page.headers.get("content-security-policy") ?? "").split(";").map((rule) => rule.trim().split(" ")).find(([name]) => name === "connect-src");
  expect(connect).toContain("blob:");
});
