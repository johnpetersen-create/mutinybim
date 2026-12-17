// Run against a fresh, isolated local Showcase dev server.
// Supply PLAYWRIGHT_PACKAGE when Playwright lives outside this checkout.
import assert from "node:assert/strict";
import { mkdir, writeFile, mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
const require = createRequire(import.meta.url);
const {
  chromium
} = require(process.env.PLAYWRIGHT_PACKAGE ?? "playwright");
const out = process.env.U3_OUTPUT;
assert.ok(out, "Set U3_OUTPUT to a directory for the replay and clip.");
await mkdir(out, {
  recursive: true
});
const metrics = async () => (await fetch(base + "/metrics")).json();
// Each run owns a new in-memory authority and a kernel-assigned loopback port.
const server = spawn(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/server.ts"], {
  env: {
    ...process.env,
    BIM_DEV_MODEL: "showcase",
    BIM_DEV_PORT: "0",
    BIM_DEV_BIND_HOST: "127.0.0.1",
    BIM_DEV_SHOWCASE_COPIES: "0",
    BIM_DEV_SHOWCASE_PROPOSALS: "0",
    MUTINYBIM_DEMO_OUT: await mkdtemp(join(tmpdir(), "showcase-travel-build-"))
  },
  stdio: ["ignore", "pipe", "pipe"]
});
process.on("exit", () => server.kill());
const base = await new Promise((resolve, reject) => {
  let log = "";
  server.once("exit", code => reject(new Error("Server exited " + code + " " + log.slice(-800))));
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => {
    log = (log + chunk).slice(-3000);
    const match = /model showcase-demo at ws:\/\/127\.0\.0\.1:(\d+)/.exec(log);
    if (match) resolve("http://127.0.0.1:" + match[1]);
  });
});
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-background-timer-throttling"]
});
const report = {};
let frames = 0;
async function frame(page) {
  await page.bringToFront();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: join(out, "frame-" + String(frames++).padStart(3, "0") + ".png")
  });
}
const door = "showcase-hinge-door";
// Observe the live renderer only to locate the door on screen. All camera
// changes go through the editor's ordinary scroll-wheel zoom.
function observeDoor() {
  const hook = window.__THREE_DEVTOOLS__ ?? new EventTarget();
  window.__THREE_DEVTOOLS__ = hook;
  hook.addEventListener("observe", ({
    detail: scene
  }) => {
    if (!scene?.isScene) return;
    const previous = scene.onAfterRender;
    scene.onAfterRender = function (renderer, drawn, camera) {
      previous.apply(this, arguments);
      if (drawn !== scene || !renderer.domElement.closest('[data-testid="building-model-canvas"]')) return;
      const rect = renderer.domElement.getBoundingClientRect();
      let left = Infinity,
        right = -Infinity,
        top = Infinity,
        bottom = -Infinity;
      const point = camera.position.clone();
      for (const root of scene.children) for (const mesh of root.children) {
        if (mesh.userData.elementId !== "showcase-hinge-door") continue;
        const attr = mesh.geometry?.getAttribute("position");
        for (let i = 0; i < (attr?.count ?? 0); i++) {
          point.fromBufferAttribute(attr, i).applyMatrix4(mesh.matrixWorld).project(camera);
          const x = rect.x + (point.x + 1) * rect.width / 2,
            y = rect.y + (1 - point.y) * rect.height / 2;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
      if (Number.isFinite(left)) window.u3DoorRect = {
        x: (left + right) / 2,
        y: (top + bottom) / 2,
        width: right - left,
        height: bottom - top
      };
    };
  });
}
async function focusDoor(page) {
  await page.bringToFront();
  await page.waitForFunction(() => window.u3DoorRect, null, {
    timeout: 20000
  });
  for (let i = 0; i < 14; i++) {
    const box = await page.evaluate(() => window.u3DoorRect);
    if (Math.max(box.width, box.height) > 160) break;
    await page.mouse.move(box.x, box.y);
    await page.mouse.wheel(0, -430);
    await page.waitForTimeout(400);
  }
}
async function open(page, name, view, select = door) {
  await page.bringToFront();
  await page.goto(base + "/m/showcase-demo?" + new URLSearchParams({
    name,
    view,
    select
  }), {
    waitUntil: "domcontentloaded",
    timeout: 120000
  });
  try {
    await page.getByTestId("part-properties").waitFor({
      timeout: 90000
    });
  } catch (error) {
    console.error("Opening", name, view, select, await page.locator("body").innerText());
    throw error;
  }
}
const slider = page => page.getByTestId("part-travel-slider-swing");
const reading = page => page.getByTestId("part-travel-value-swing").innerText();
const status = page => page.getByTestId("part-contact-status").innerText();
async function scrub(page, key) {
  await slider(page).focus();
  await slider(page).press(key);
}
try {
  // Each server builds the editor in its own temporary output directory.
  // Warm it before either window opens so both load the same assets.
  const asset = await fetch(base + "/dist/app.js");
  assert.ok(asset.ok, "The Showcase editor bundle must be available.");
  await asset.arrayBuffer();
  const a = await browser.newContext({
    viewport: {
      width: 1280,
      height: 800
    },
    colorScheme: "light"
  });
  const b = await browser.newContext({
    viewport: {
      width: 1280,
      height: 800
    },
    colorScheme: "dark"
  });
  await a.addInitScript(observeDoor);
  await b.addInitScript(observeDoor);
  const owner = await a.newPage(),
    observer = await b.newPage();
  for (const page of [owner, observer]) {
    page.setDefaultTimeout(90000);
    page.on("pageerror", error => console.error("Browser error", error.message));
    page.on("crash", () => console.error("Page crashed", page.url()));
    page.on("requestfailed", request => console.error("Request failed", request.url(), request.failure()));
  }
  await open(owner, "Owner", "plan");
  await open(observer, "Observer", "3d");
  const baseline = await metrics();
  const initial = await reading(observer);
  console.log("ready", baseline.commits, initial);
  const set = owner.getByTestId("part-position-set");
  await owner.getByTestId("part-show-travel").click();
  await focusDoor(owner);
  await frame(owner);
  const cast = await a.newCDPSession(owner);
  const movieFrames = [];
  cast.on("Page.screencastFrame", event => {
    movieFrames.push({
      time: event.metadata.timestamp,
      jpeg: Buffer.from(event.data, "base64")
    });
    void cast.send("Page.screencastFrameAck", {
      sessionId: event.sessionId
    }).catch(() => {});
  });
  await cast.send("Page.startScreencast", {
    format: "jpeg",
    quality: 82,
    maxWidth: 1280,
    maxHeight: 800
  });
  const range = await slider(owner).boundingBox();
  assert.ok(range);
  await owner.mouse.move(range.x + 5, range.y + range.height / 2);
  await owner.mouse.down();
  for (let step = 1; step <= 20; step++) {
    await owner.mouse.move(range.x + 5 + (range.width - 10) * step / 20, range.y + range.height / 2);
    await owner.waitForTimeout(90);
  }
  await owner.mouse.up();
  await scrub(owner, "End");
  await frame(owner);
  report.preview = {
    label: await status(owner),
    value: await reading(owner),
    observer: await reading(observer)
  };
  console.log("preview", report.preview);
  assert.match(report.preview.label, /Stopped before contact.*showcase-hinge-stop/);
  assert.equal(report.preview.observer, initial);
  assert.equal((await metrics()).commits, baseline.commits);
  report.scrubSaves = 0;
  await owner.waitForTimeout(500);
  await set.click();
  await owner.waitForTimeout(750);
  await cast.send("Page.stopScreencast");
  await cast.detach();
  assert.ok(movieFrames.length > 2, "A live clip needs rendered frames");
  const movieDir = await mkdtemp(join(tmpdir(), "showcase-travel-film-"));
  const timeline = [];
  for (const [i, f] of movieFrames.entries()) {
    const name = "frame-" + i + ".jpg";
    await writeFile(join(movieDir, name), f.jpeg);
    timeline.push("file '" + name + "'", "duration " + (i + 1 < movieFrames.length ? Math.min(1, Math.max(0.04, movieFrames[i + 1].time - f.time)) : 0.8));
  }
  timeline.push("file 'frame-" + (movieFrames.length - 1) + ".jpg'");
  await writeFile(join(movieDir, "frames.txt"), timeline.join("\n") + "\n");
  const encoded = spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "concat", "-safe", "1", "-i", join(movieDir, "frames.txt"), "-r", "24", "-pix_fmt", "yuv420p", join(out, "showcase.mp4")]);
  assert.equal(encoded.status, 0);
  report.clipFrames = movieFrames.length;
  await observer.waitForFunction(value => document.querySelector('[data-testid="part-travel-value-swing"]')?.textContent === value, report.preview.value);
  await frame(observer);
  assert.equal((await metrics()).commits, baseline.commits + 1);
  report.setSaves = 1;
  const previousDocument = await observer.evaluate(() => performance.timeOrigin);
  await observer.evaluate(id => {
    const url = new URL(location.href);
    url.searchParams.set("select", id);
    url.searchParams.set("view", "3d");
    history.replaceState(history.state, "", url);
  }, door);
  await observer.reload({
    waitUntil: "domcontentloaded"
  });
  await observer.getByTestId("part-properties").waitFor({
    timeout: 60000
  });
  assert.notEqual(await observer.evaluate(() => performance.timeOrigin), previousDocument);
  assert.equal(await reading(observer), report.preview.value);
  report.reload = await reading(observer);
  console.log("observer reload", report.reload);
  await frame(observer);

  // Reset the isolated demo, then check a 3D preview while the second session
  // removes the native stop through its normal inspector command.
  if ((await owner.getByTestId("part-show-travel").getAttribute("aria-pressed")) === "true") await owner.getByTestId("part-show-travel").click();
  await owner.getByTestId("part-position-closed").click();
  await set.click();
  await observer.waitForFunction(v => document.querySelector('[data-testid="part-travel-value-swing"]')?.textContent === v, initial);
  await open(owner, "Owner", "3d");
  await owner.getByTestId("part-show-travel").click();
  await scrub(owner, "End");
  assert.match(await status(owner), /Stopped before contact/);
  report.stop3D = await reading(owner);
  assert.equal(report.stop3D, report.preview.value);
  console.log("3D stop", report.stop3D);
  await frame(owner);
  const beforeChange = await metrics();
  await open(observer, "Observer", "plan", "showcase-hinge-stop");
  await observer.getByTestId("part-properties").getByRole("button", {
    name: /^Delete/
  }).click();
  const confirm = observer.getByRole("button", {
    name: "Delete",
    exact: true
  });
  await confirm.press("Enter");
  await confirm.waitFor({
    state: "hidden"
  });
  await observer.getByTestId("part-properties").waitFor({
    state: "hidden"
  });
  assert.equal((await metrics()).commits, beforeChange.commits + 1);
  await owner.bringToFront();
  await set.click();
  assert.match(await status(owner), /Review the updated stop/);
  assert.equal((await metrics()).commits, beforeChange.commits + 1);
  report.obstacleChanged = {
    old: report.preview.value,
    updated: await reading(owner),
    firstSetSaves: 0
  };
  assert.equal(report.obstacleChanged.updated, "90°");
  await frame(owner);
  await set.click();
  await open(observer, "Observer", "3d");
  assert.equal(await reading(observer), report.obstacleChanged.updated);
  assert.equal((await metrics()).commits, beforeChange.commits + 2);
  report.obstacleChanged.reviewedSetSaves = 1;
  await frame(observer);
  report.final = await reading(observer);
} finally {
  server.kill();
  await writeFile(join(out, "replay.json"), JSON.stringify(report, null, 2));
  await browser.close();
}
