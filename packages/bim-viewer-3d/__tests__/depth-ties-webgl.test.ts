/**
 * @jest-environment node
 *
 * What Chrome's software WebGL really shows where two bodies lie close together: a thin roof
 * layer must hide the one under it, and a face must hide another in the same plane. The real
 * viewer draws them in a headless Chrome and the pixels are read back. Without Chrome this is
 * skipped; `depth-ties.test.ts` works the same cases out by hand everywhere.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { build } from "esbuild";
import * as z from "zod";
import type { Solid } from "../src/native-geometry";
import type { Body, Drawn, Look, Seen, Shot } from "./fixtures/depth-ties-page";
import { FT, gradedSite, lowered } from "./fixtures/graded-site";

const chrome = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path) => path && existsSync(path));

/**
 * One view takes a fraction of a second, and up to 4 on a busy 4-core machine. All of them take 45 to 70 there, and
 * once over 2 minutes. A view that never comes back fails the test with its name, long before the limit for them all.
 */
const DRAWING_MS = 480_000, ONE_VIEW_MS = 45_000;

/** A shot, and what to call it if it never comes back. */
interface Named { readonly name: string; readonly shot: Shot }

const seenSchema: z.ZodType<Seen> = z.object({ renderer: z.string(), near: z.array(z.number()), shots: z.array(z.tuple([z.number(), z.number()])) });

/** Draws the shots in Chrome: how many pixels show the first body, and how many the second. */
async function drawInChrome(views: readonly Named[]): Promise<Seen> {
  const folder = await mkdtemp(join(tmpdir(), "depth-ties-"));
  const { outputFiles } = await build({
    stdin: {
      contents: `import { drawShots } from "./depth-ties-page";
        const answer = (body) => fetch("/answer", { method: "POST", body });
        addEventListener("error", (event) => answer("failed: " + event.message));
        drawShots(${JSON.stringify(views.map(({ shot }) => shot))}, (i) => fetch("/drawing", { method: "POST", body: String(i) })).then((seen) => answer(JSON.stringify(seen)), (error) => answer("failed: " + (error?.stack ?? error)));`,
      resolveDir: resolve(__dirname, "fixtures"), loader: "ts",
    },
    bundle: true, write: false, minify: true, format: "esm", platform: "browser", target: "es2022", logLevel: "silent",
    external: ["node:*", "fs", "path", "module"], loader: { ".png": "dataurl", ".wasm": "dataurl" }, define: { "process.env.NODE_ENV": '"production"' },
  });
  let browser: ChildProcess | null = null;
  let current = "Chrome opening its page", stalled: NodeJS.Timeout | undefined, tooLong: NodeJS.Timeout | undefined;
  const server = createServer();
  try {
    const answer = await new Promise<string>((done, fail) => {
      const watch = () => {
        clearTimeout(stalled);
        stalled = setTimeout(() => fail(new Error(`Stalled for ${ONE_VIEW_MS / 1000} seconds on: ${current}.`)), ONE_VIEW_MS);
      };
      watch();
      tooLong = setTimeout(() => fail(new Error(`Not done after ${DRAWING_MS / 1000} seconds. Reached: ${current}.`)), DRAWING_MS);
      server.on("request", (request, response) => {
        if (request.method === "POST") {
          const parts: Buffer[] = [];
          request.on("data", (part: Buffer) => parts.push(part)).on("end", () => {
            response.end();
            const said = Buffer.concat(parts).toString();
            if (request.url !== "/drawing") return done(said);
            current = views[Number(said)]?.name ?? said;
            watch();
          });
        } else if (request.url === "/page.js") response.setHeader("content-type", "text/javascript").end(outputFiles[0]!.contents);
        else response.setHeader("content-type", "text/html").end('<!doctype html><meta charset="utf-8"><body><script type="module" src="/page.js"></script>');
      });
      server.listen(0, "127.0.0.1", () => {
        // Chrome's watchdog can stop a drawing process that is only slow, as software drawing is on a busy machine. The limits here replace it.
        browser = spawn(chrome!, [
          "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run", "--no-proxy-server", "--force-device-scale-factor=1", "--window-size=1300,1000",
          "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog", `--user-data-dir=${folder}`, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
        ], { stdio: "ignore" });
        browser.on("error", fail).on("exit", (code) => fail(new Error(`Chrome stopped (${code}) before it drew the bodies.`)));
      });
    });
    if (!answer.startsWith("{")) throw new Error(`Chrome could not draw the bodies. ${answer}`);
    return seenSchema.parse(JSON.parse(answer));
  } finally {
    clearTimeout(stalled);
    clearTimeout(tooLong);
    const open = browser as ChildProcess | null;
    if (open && open.exitCode === null) { open.removeAllListeners("exit"); const gone = once(open, "exit"); open.kill("SIGKILL"); await gone; }
    server.close();
    server.closeAllConnections();
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const tilt = { at: { x: 0, y: 0 }, rise: { x: 0, y: 1 / 48 } };
const membrane = (group: Body["group"]): Body => ({ group, block: { outline: rect(0, 0, 24000, 16000), z0: 6000.3, z1: 6001.8, tilt0: tilt, tilt1: tilt } });
const insulation: Body = { group: "furnishing", block: { outline: rect(300, 300, 23700, 15700), z0: 5995, z1: 6000, tilt0: tilt, tilt1: tilt } };
const floor: Body = { group: "slab", block: { outline: rect(0, 0, 12000, 8000), z0: -300, z1: 0 } };
const wall: Body = { group: "wall", block: { outline: rect(1300, 0, 9100, 200), z0: -290, z1: 3000 } };

const LAYERS = (["slab", "structure"] as const).flatMap((group) => [10, 25, 55].flatMap((elevationDeg) => [5, 30, 60, 90].map((distanceM) => ({ group, elevationDeg, distanceM }))));
/** From 3 m and 8 m the bodies run past the window's edge, or behind the camera, and are cut there. */
const FLUSH = [
  { name: "a finish over a floor of the same height", front: { group: "furnishing", block: { outline: rect(2100, 1300, 9700, 6100), z0: -10, z1: 0 } } as Body, back: floor, at: [6000, 4000, 0] as const },
  { name: "a wall's outside face over a floor's edge", front: wall, back: floor, at: [6000, 0, 1000] as const },
  { name: "a wall's outside face over a flush beam", front: wall, back: { ...floor, group: "structure" } as Body, at: [6000, 0, 1000] as const },
  { name: "a column's face over a floor's edge", front: { group: "structure", block: { outline: rect(3000, 0, 5600, 600), z0: -290, z1: 3000 } } as Body, back: floor, at: [6000, 0, 1000] as const },
  { name: "a see-through envelope over a floor of the same height", front: { group: "translucent", block: { outline: rect(2100, 1300, 9700, 6100), z0: -10, z1: 0 } } as Body, back: floor, at: [6000, 4000, 0] as const },
].flatMap((faces) => [true, false].flatMap((closeBy) => [[10, 30], [25, 30], [10, 3], [25, 3], [10, 8]].map(([elevationDeg, distanceM]) => ({ ...faces, closeBy, elevationDeg: elevationDeg!, distanceM: distanceM! }))));
const GRADED = [["flat", 0], ["sloped", 0.05]].flatMap(([ground, pitch]) => [true, false].flatMap((closeBy) => [8, 25, 50, 90].flatMap((elevationDeg) => [4, 8, 60].map((distanceM) => ({ ground: String(ground), pitch: Number(pitch), closeBy, elevationDeg, distanceM })))));
/** Somebody 1.65 m tall looks straight ahead from where a body has corners exactly level with their eyes. */
const square = (n: number): Body => ({ group: "slab", block: { outline: rect(0, 0, n, n), z0: -200, z1: 0 } });
const LEVEL: readonly { readonly name: string; readonly body: Body; readonly eye: Shot["look"]["at"]; readonly at: Shot["look"]["at"] }[] = [
  { name: "a floor, from its edge", body: floor, eye: [6000, 0, 1650], at: [6000, 8000, 1650] },
  { name: "a square floor, from its middle towards a corner", body: square(6000), eye: [3000, 3000, 1650], at: [6000, 6000, 1650] },
  { name: "a floor of 60 m, a hair's breadth from its edge", body: square(60_000), eye: [30_000, 0.01, 1650], at: [30_000, 60_000, 1650] },
  { name: "a floor of 60 m, 1 mm from its edge", body: square(60_000), eye: [1, 30_000, 1650], at: [60_000, 30_000, 1650] },
];
/** The same over a floor of the same height, for whoever stands level with the finish's edge. */
const LEVEL_FLUSH: Look = { at: [6000, 8000, 1650], eye: [6000, 1300, 1650], bumps: true, elevationDeg: 0, distanceM: 0, closeBy: true };
const drawn = ({ group, center, mesh }: Solid): Drawn => ({ group, center, positions: [...mesh!.positions], indices: [...mesh!.indices] });
/** Far off to the side, so the other body is drawn alone. */
const nowhere: Body = { group: "duct", block: { outline: rect(-9_000_000, 0, -8_999_000, 1000), z0: 0, z1: 1000 } };

const from = ({ elevationDeg, distanceM, closeBy }: Pick<Look, "elevationDeg" | "distanceM" | "closeBy">) => `${elevationDeg} degrees up, ${distanceM} m away, ${closeBy ? "closest" : "adaptive"} near limit`;
const threeWays = (name: string, shots: readonly [Shot, Shot, Shot]): Named[] => shots.map((shot, i) => ({ name: `${name}, ${["alone", "front first", "back first"][i]!}`, shot }));

(chrome ? describe : describe.skip)("in Chrome's software WebGL", () => {
  let seen: Seen;
  beforeAll(async () => {
    installFirstPartyAddOns();
    seen = await drawInChrome([
      ...LAYERS.map(({ group, elevationDeg, distanceM }): Named => ({ name: `a ${group} membrane, ${from({ elevationDeg, distanceM, closeBy: false })}`, shot: { first: insulation, second: membrane(group), look: { at: [12000, 8000, 6170], elevationDeg, distanceM, closeBy: false } } })),
      ...FLUSH.flatMap(({ name, front, back, at, closeBy, elevationDeg, distanceM }): Named[] => {
        const look = { at, elevationDeg, distanceM, closeBy };
        return threeWays(`${name}, ${from(look)}`, [{ first: front, second: nowhere, look }, { first: front, second: back, look }, { first: back, second: front, look }]);
      }),
      ...GRADED.flatMap(({ ground: grade, pitch, closeBy, elevationDeg, distanceM }): Named[] => {
        const site = gradedSite(pitch, 0), slab = drawn(site.slab), ground = drawn(site.ground);
        const look = { at: [5 * FT, 5 * FT, 5 * FT * pitch] as const, elevationDeg, distanceM, closeBy };
        return threeWays(`a slab on ${grade} ground, ${from(look)}`, [{ first: slab, second: drawn(lowered(site.ground)), look }, { first: slab, second: ground, look }, { first: ground, second: slab, look }]);
      }),
      // With their bumps, and then without.
      ...LEVEL.flatMap(({ name, body, eye, at }) => [true, false].map((bumps): Named => ({ name, shot: { first: body, second: nowhere, look: { at, eye, bumps, elevationDeg: 0, distanceM: 0, closeBy: true } } }))),
      ...threeWays("a finish over a floor, from level with its edge", [{ first: FLUSH[0]!.front, second: nowhere, look: LEVEL_FLUSH }, { first: FLUSH[0]!.front, second: floor, look: LEVEL_FLUSH }, { first: floor, second: FLUSH[0]!.front, look: LEVEL_FLUSH }]),
    ]);
  }, DRAWING_MS + 60_000);

  it("draws with the renderer that rounds corners coarsely, and with both near limits", () => {
    expect(seen.renderer).toMatch(/swiftshader/i);
    expect(Math.min(...seen.near)).toBe(0.15);
    expect(Math.max(...seen.near)).toBeGreaterThan(3);
  });

  it.each(LAYERS.map((layer, i) => ({ ...layer, i })))("a $group membrane hides the insulation 0.3 mm under it, $elevationDeg degrees up and $distanceM m away", ({ i }) => {
    // From far off, the smoothed edge row of the roof is about 1% of it.
    const [insulationShown, roof] = seen.shots[i]!;
    expect(roof).toBeGreaterThan(5000);
    expect(insulationShown / (insulationShown + roof)).toBeLessThan(0.02);
  });

  it.each(FLUSH.map((faces, i) => ({ ...faces, limit: faces.closeBy ? "closest" : "adaptive", i })))("$name, $elevationDeg degrees up and $distanceM m away with the $limit near limit, whichever is drawn first", ({ i }) => {
    const [alone, first, second] = seen.shots.slice(LAYERS.length + i * 3);
    expect(alone![0]).toBeGreaterThan(5000);
    expect(first![0] / alone![0]).toBeGreaterThan(0.95);
    expect(second![1] / alone![0]).toBeGreaterThan(0.95);
  });

  it.each(GRADED.map((site, i) => ({ ...site, limit: site.closeBy ? "closest" : "adaptive", i })))("a slab built to $ground finished grade shows whole, $elevationDeg degrees up and $distanceM m away with the $limit near limit, whichever is drawn first", ({ distanceM, i }) => {
    const [clear, first, second] = seen.shots.slice(LAYERS.length + (FLUSH.length + i) * 3);
    expect(clear![0]).toBeGreaterThan(distanceM < 60 ? 1000 : 20);
    for (const shown of [first![0], second![1]]) expect(Math.abs(shown - clear![0])).toBeLessThanOrEqual(0.2 * clear![0]);
  });

  const levelFrom = LAYERS.length + (FLUSH.length + GRADED.length) * 3;
  it.each(LEVEL.map((view, i) => ({ ...view, i })))("$name, keeps its light with corners level with the eye", ({ i }) => {
    const [bumps, plain] = seen.shots.slice(levelFrom + i * 2);
    expect(plain![0]).toBeGreaterThan(50_000);
    expect(bumps![0] / plain![0]).toBeGreaterThan(0.99);
  });

  it("a finish still shows over a floor of the same height, from level with its edge", () => {
    const [alone, first, second] = seen.shots.slice(levelFrom + LEVEL.length * 2);
    expect(alone![0]).toBeGreaterThan(50_000);
    expect(first![0] / alone![0]).toBeGreaterThan(0.95);
    expect(second![1] / alone![0]).toBeGreaterThan(0.95);
  });
});
