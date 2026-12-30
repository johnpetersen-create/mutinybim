/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// One linked file that can't be drawn, beside one that can: the editor's sheet, its Print PDF, and a script's picture and PDF.
import type { ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { basename } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_SETTINGS, asRevision, commandSchema, planCommit, type ModelState, type SheetReference, type ViewElement } from "@permitzip/bim-kernel";
import { exportScriptRequests, printPdfsApart, renderViewsApart } from "@permitzip/bim-mcp";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { backgroundCutFor } from "@permitzip/bim-editor/contracts/building-model/view-background-request";
import { backgroundForFrom, clearViewBackgroundCache, sheetBackgroundNotice, sheetPrintBackgrounds } from "../../../packages/bim-editor/src/editor/views-sheets/view-backgrounds";
import { servicesIfc } from "../../../packages/bim-sheets/__tests__/fixtures/services-link-ifc";
import { slowIfc } from "../../../packages/bim-sheets/__tests__/fixtures/slow-link-ifc";
import { PlanCutFailure, hostedPlans, scriptPlans } from "../src/ifc-plan-backgrounds";

type Files = Readonly<Record<string, Uint8Array>>;
const allow = async () => true;
const studio = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../scripts/bim/studio.ifc", import.meta.url))));
const services = () => servicesIfc({ bodies: ["extruded", "faceted"] });
const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytesOf = (text: string) => new TextEncoder().encode(text);

const link = (id: string, bytes: number): IfcReference => ({
  id, label: id, currentVersionId: `${id}-v1`, disciplines: [id === "Services" ? "mechanical" : "architecture"], contributor: null,
  adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
  versions: [{ id: `${id}-v1`, number: 1, bytes, fragBytes: 2, fileId: `${id}-file`, originalFileName: `${id}.ifc`, createdAt: "now", suppliedBy: { name: "Test", organization: null } }],
});

/** The hosted cutter with its real worker process, over files held in memory. */
function plansOf(files: Files, workerMs?: number) {
  const refs = Object.entries(files).map(([id, bytes]) => link(id, bytes.byteLength));
  const opened: string[] = [];
  const bytesFor = (fileId: string) => files[fileId.slice(0, -"-file".length)];
  const read = hostedPlans(async () => refs, {
    find: async (model, id) => {
      const bytes = bytesFor(id);
      return bytes ? { id, model_id: model, name: "linked.ifc", category: "ifc", size_bytes: bytes.byteLength, storage_backend_id: "memory", committed: true, audience: "all" } : null;
    },
    open: async (upload) => {
      const bytes = bytesFor(upload.id);
      opened.push(upload.id);
      return bytes ? { body: new Blob([Buffer.from(bytes)]).stream(), info: { key: upload.id, sizeBytes: bytes.byteLength, modifiedAt: "2026-12-28T00:00:00.000Z" } } : null;
    },
  }, () => null, ...(workerMs === undefined ? [] : [{ workerMs }]));
  return { read, opened, ids: refs.map((r) => r.id) };
}

let seq = 0;
function commit(head: ModelState, command: { readonly type: string } & Record<string, unknown>): ModelState {
  const d = planCommit(head, [], { idempotencyKey: `one-bad-${++seq}`, baseRevision: head.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command: commandSchema.parse(command) }, () => "2026-12-28T00:00:00.000Z");
  if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
  return d.model;
}

function sheetModel(hidden: readonly string[] = []) {
  let model: ModelState = { modelId: "m-1", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const references = Object.fromEntries(hidden.map((id) => [id, { visible: false, halftone: true }]));
  model = commit(model, { type: "create_view", viewId: "v-plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", ...(hidden.length ? { references } : {}) } });
  model = commit(model, { type: "set_view_crop", viewId: "v-plan", crop: { min: { x: -4000, y: -1000 }, max: { x: 9000, y: 8000 } } });
  model = commit(model, { type: "create_sheet", sheetId: "s-1", number: "M-101", name: "Level 1" });
  model = commit(model, { type: "place_viewport", viewportId: "vp", sheetId: "s-1", viewId: "v-plan", center: { x: 400, y: 300 }, scale: 48 });
  const view = model.elements["v-plan"];
  const sheet = model.elements["s-1"];
  if (view?.kind !== "view" || sheet?.kind !== "sheet") throw new Error("No sheet");
  return { model, view, sheet };
}

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What the editor's sheet and Print PDF show, or the words they stop with. `scripts` adds a script's rendered picture and PDF, which are slow. */
async function outputs(files: Files, { workerMs, hidden, scripts }: { workerMs?: number; hidden?: readonly string[]; scripts?: boolean } = {}) {
  clearViewBackgroundCache();
  const { model, view, sheet } = sheetModel(hidden);
  const { read, opened, ids } = plansOf(files, workerMs);
  const context = { projectReferenceIds: ids };
  // As the web route answers `?plan`.
  const cut = jest.fn(async ({ request }: { request: unknown }) => read("m-1", request, allow).then(
    (answer) => Response.json(answer),
    (error: unknown) => Response.json({ error: error instanceof PlanCutFailure ? error.message : "The linked plan is unavailable. Check access and reload the view." }, { status: 409 }),
  ));
  const port = { cut };
  const request = backgroundCutFor(view, [], [], { ...context, elements: model.elements });
  if (!request) throw new Error("Nothing to cut");
  const look = () => backgroundForFrom(port, "m-1", request, undefined, ids);
  const seen = await look().then((a) => ({ drawn: a.drawn, references: a.references, state: { state: "ready" as const, drawn: a.drawn, notes: a.notes, leftNothing: false } }),
    (error: unknown) => ({ drawn: [], references: [] as readonly SheetReference[], state: { state: "error" as const, message: words(error) } }));
  const print = await sheetPrintBackgrounds(port, "m-1", model, sheet, context).then((b) => (b["v-plan"] ?? []).map((r) => r.plan.id), words);
  await look().catch(() => undefined);
  const editor = { drawn: seen.drawn, references: seen.references, banner: sheetBackgroundNotice([view], { "v-plan": seen.state }) ?? "", print, asked: cut.mock.calls.length, opened };
  if (!scripts) return editor;
  const load = (onMissing?: (note: string) => void) => (views: readonly ViewElement[]) => scriptPlans(model, views, read, allow, onMissing);
  const notes: string[] = [];
  const picture = await renderViewsApart(model, [{ label: "M-101", kind: "sheet", targetId: "s-1" }], { loadBackgrounds: load((n) => notes.push(n)) }).then(([i]) => i?.png, words);
  const pdf = await exportScriptRequests(model, [{ label: "M-101", target: "pdf", scope: { kind: "sheet", sheetId: "s-1" } }], {
    loadBackgrounds: load(), pdfPrinter: printPdfsApart, project: { id: "m-1", name: "Test" },
  }).then(([f]) => f?.sha256 ?? "", words);
  return { ...editor, script: { picture, note: notes.join(" "), pdf } };
}

/** What a script's picture and PDF are told about the linked files, without drawing either. */
async function scriptSays(files: Files, model: ModelState, views: readonly ViewElement[]) {
  const { read, opened } = plansOf(files);
  const notes: string[] = [];
  const picture = await scriptPlans(model, views, read, allow, (n) => notes.push(n)).then((plans) => Object.keys(plans), words);
  const pdf = await scriptPlans(model, views, read, allow).then((plans) => Object.keys(plans), words);
  return { picture, notes, pdf, opened };
}

const padded = (bytes: Uint8Array, mib: number) => {
  const big = new Uint8Array(mib * 1024 ** 2).fill(32);
  big.set(bytes);
  return big;
};

/** Cut just after the data's `n`th object of `kind`, counted from the end. */
const cutAfter = (bytes: Uint8Array, kind: string, n: number) => {
  const text = textOf(bytes);
  const at = [...text.matchAll(new RegExp(`=${kind}\\([^;]*;`, "g"))].at(-n);
  if (!at) throw new Error(`No ${kind}`);
  return bytesOf(text.slice(0, at.index + at[0].length));
};

interface Bad { readonly name: string; readonly file: () => Uint8Array; readonly why: RegExp; readonly workerMs?: number; readonly asksAgain?: boolean; readonly scripts?: boolean }
const BAD: readonly Bad[] = [
  { name: "its placement can't be checked", file: () => servicesIfc({ bodies: ["unreadable"] }), why: /Could not verify the linked IFC placement/, scripts: true },
  { name: "its IFC version isn't one that can be read", file: () => bytesOf(textOf(services()).replace("('IFC2X3')", "('IFC4X4_DEV')")), why: /Could not verify the linked IFC placement/ },
  { name: "it isn't an IFC file", file: () => bytesOf("this is not an IFC file\n".repeat(50)), why: /could not be read/, asksAgain: true },
  { name: "it needs more memory than one file may use", file: () => servicesIfc({ bodies: ["dense-copies"], triangles: 20_000, copies: 800 }), why: /could not be read/, asksAgain: true },
  { name: "it has no storeys", file: () => servicesIfc({ bodies: ["extruded"], storeys: false }), why: /has no levels/, scripts: true },
  { name: "it takes too long", file: () => slowIfc(300_000), why: /time limit/, workerMs: 5_000, asksAgain: true, scripts: true },
  { name: "it was cut off after some of its objects", file: () => cutAfter(services(), "IFCFLOWSEGMENT", 1), why: /This file is incomplete\. Upload it again\./, scripts: true },
  { name: "it was cut off half way", file: () => { const all = services(); return all.slice(0, all.length / 2); }, why: /This file is incomplete/ },
  { name: "it was cut off in its header", file: () => bytesOf(textOf(services()).slice(0, 60)), why: /This file is incomplete/ },
  { name: "it is over 150 MiB by itself", file: () => padded(services(), 151), why: /over 150 MiB/ },
];

test.each(BAD)("the good file stays, and the other is named, when $name", async ({ file, why, workerMs, asksAgain, scripts = false }) => {
  const bad = file();
  const got = await outputs({ Architecture: studio, Services: bad }, { scripts, ...(workerMs === undefined ? {} : { workerMs }) });
  const alone = await outputs({ Architecture: studio, Services: bad }, { scripts, hidden: ["Services"] });

  expect(got.drawn).toEqual(["Architecture"]);
  // Drawn exactly as when the person hides the bad file.
  expect(got.references).toEqual(alone.references);
  expect(got.banner).toMatch(/Services/);
  expect(got.banner).toMatch(why);

  expect(got.print).toMatch(/Services/);
  expect(got.print).toMatch(why);
  expect(got.print).toMatch(/hide it in this view/);
  expect(alone.print).toEqual(["Architecture"]);

  // One cut serves the sheet, the print and another look, unless trying again could help.
  expect(got.asked).toBe(asksAgain ? 3 : 1);
  const plain = (text: unknown) => { expect(text).not.toMatch(/node|\/|-file|-v1|Command failed/i); };
  plain(got.banner);
  plain(got.print);
  if (!scripts) return;

  if (!("script" in got) || !("script" in alone)) throw new Error("No script outputs");
  expect(got.script.picture).toBeInstanceOf(Uint8Array);
  expect(got.script.picture).toEqual(alone.script.picture);
  expect(got.script.note).toMatch(/Services/);
  expect(got.script.note).toMatch(why);
  expect(alone.script.note).toBe("");

  expect(got.script.pdf).toMatch(/Services/);
  expect(got.script.pdf).toMatch(why);
  expect(got.script.pdf).toMatch(/hide it in the view/);
  expect(alone.script.pdf).toMatch(/^[0-9a-f]{64}$/);
  plain(got.script.note);
  plain(got.script.pdf);
}, 240_000);

test("order doesn't matter: a bad file listed first leaves the later one as it was", async () => {
  const bad = servicesIfc({ bodies: ["unreadable"] });
  const got = await outputs({ Services: bad, Architecture: studio, Pipes: services() });
  const alone = await outputs({ Services: bad, Architecture: studio, Pipes: services() }, { hidden: ["Services"] });
  expect(got.drawn).toEqual(["Architecture", "Pipes"]);
  expect(got.references).toEqual(alone.references);
}, 240_000);

test("with every file bad, each output refuses or is empty, and names them all", async () => {
  const files = { Services: servicesIfc({ bodies: ["unreadable"] }), Pipes: servicesIfc({ bodies: ["extruded"], storeys: false }) };
  const got = await outputs(files);
  const { model, view } = sheetModel();
  const said = await scriptSays(files, model, [view]);
  expect(got.drawn).toEqual([]);
  for (const text of [got.banner, got.print, said.picture, said.pdf]) {
    expect(text).toMatch(/Services/);
    expect(text).toMatch(/Pipes/);
  }
  expect(said.notes).toEqual([]);
}, 240_000);

test("every view that lacks a file is named, though views alike share one cut", async () => {
  const { model: one, view } = sheetModel();
  const model = commit(one, { type: "create_view", viewId: "v-second", name: "Second plan", viewType: "floor_plan", props: { level: "Level 1" } });
  const second = model.elements["v-second"];
  if (second?.kind !== "view") throw new Error("No view");
  const said = await scriptSays({ Architecture: studio, Services: servicesIfc({ bodies: ["unreadable"] }) }, model, [view, second]);
  expect(said.picture).toEqual(["v-plan", "v-second"]);
  expect(said.notes).toEqual([expect.stringMatching(/missing from "Plan": "Services"/), expect.stringMatching(/missing from "Second plan": "Services"/)]);
  // Both files once for the pictures and once for the PDF.
  expect(said.opened).toHaveLength(4);
}, 120_000);

test("a worker the system stops for memory is the server's trouble, and no file is blamed", async () => {
  const id = "Memory-test-service";
  const { read } = plansOf({ Architecture: studio, [id]: services() });
  // Stop this cut's own worker as soon as it starts. Polling all children
  // also matched other processes and could miss a fast cut entirely.
  const children = channel("child_process");
  let stopped = false;
  const observe = (message: unknown) => {
    const child = (message as { process: ChildProcess }).process;
    child.once("spawn", () => {
      const [, , worker, , spec] = child.spawnargs;
      if (!worker || basename(worker) !== "ifc-plan-worker.mjs" || !spec || JSON.parse(spec).id !== id) return;
      // An external signal leaves child.killed false, unlike a timeout.
      if (child.pid !== undefined) stopped = process.kill(child.pid, "SIGKILL");
    });
  };
  children.subscribe(observe);
  try {
    const cut = read("m-1", { kind: "plan", level: "Level 1", cutHeightMm: 1200, excludeReferenceIds: ["Architecture"] }, allow);
    await expect(cut).rejects.toThrow(/^The server is short of memory for this linked plan right now\./);
    expect(stopped).toBe(true);
  } finally {
    children.unsubscribe(observe);
  }
}, 60_000);

test("after two files that take too long, the rest are named as not reached and never opened", async () => {
  const slow = slowIfc(300_000);
  const { read, opened } = plansOf({ One: slow, Two: slow, Architecture: studio }, 5_000);
  const answer = await read("m-1", { kind: "plan", level: "Level 1", cutHeightMm: 1200 }, allow);
  expect(answer.backgrounds).toEqual([]);
  expect(answer.skipped.map((s) => s.label)).toEqual(["One", "Two", "Architecture"]);
  expect(answer.skipped[2]?.reason).toMatch(/was not reached/);
  expect(opened).toEqual(["One-file", "Two-file"]);
}, 120_000);

test("a storey still to be chosen is asked for by name", async () => {
  const other = bytesOf(textOf(services()).replaceAll("'Level 1'", "'Roof'"));
  const { model, view } = sheetModel();
  const said = await scriptSays({ Architecture: studio, Services: other }, model, [view]);
  expect(said.picture).toEqual(["v-plan"]);
  for (const text of [said.notes.join(" "), said.pdf]) expect(text).toMatch(/Which level of Services is Level 1\?.*Choose it in the view's properties\./);
}, 120_000);

test("losing access while a file fails refuses everything and names nothing", async () => {
  const { read } = plansOf({ Architecture: studio, Services: servicesIfc({ bodies: ["unreadable"] }) });
  let looks = 0;
  // Before the work, before each file and after each download: the look after the last file is the seventh.
  const cut = () => read("m-1", { kind: "plan", level: "Level 1", cutHeightMm: 1200 }, async () => ++looks < 6);
  await expect(cut()).rejects.toThrow(/^Plan changed\.$/);
  const { model, view } = sheetModel();
  looks = 0;
  const said = await scriptPlans(model, [view], read, async () => ++looks < 6, () => { throw new Error("Named a file"); }).catch(words);
  expect(said).toBe("The linked plan is unavailable. Check access and the current IFC revision before retrying.");
}, 120_000);

test("files over 150 MiB together are still refused whole", async () => {
  const { read, opened } = plansOf({ Architecture: padded(studio, 80), Services: padded(services(), 80) });
  await expect(read("m-1", { kind: "plan", level: "Level 1", cutHeightMm: 1200 }, allow)).rejects.toThrow("150 MiB");
  expect(opened).toEqual([]);
});
