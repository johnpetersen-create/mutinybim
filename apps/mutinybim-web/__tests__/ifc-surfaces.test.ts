/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_SETTINGS, asElementId, asRevision, referenceSurfaceContacts, type LinkedSurfaceElement, type ViewElement } from "@permitzip/bim-kernel";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { hostedPlans, scriptPlans } from "../src/ifc-plan-backgrounds";
import { webRest } from "../src/db-supabase";
import { ifcReferences } from "../src/ifc-references";
import { managedFiles } from "../src/managed-files";
import { createUploads } from "../src/uploads";
import { Elevations, OccurrenceFaces, fragmentReader, hostedSurfaces, linkedRegistrationManifestDigest, registeredRevisions } from "@permitzip/bim-mcp/linked-ifc";

const allow = async () => true;
function fixture(id: string): IfcReference {
  const version = (v: string) => ({
    id: v, number: 1, bytes: 1, fragBytes: 2, fileId: "private", originalFileName: "private",
    createdAt: "now", suppliedBy: { name: "private", organization: null },
  });
  return {
    id, label: id, currentVersionId: id + "-active", disciplines: ["architecture"], contributor: null,
    adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
    versions: [version(id + "-old"), version(id + "-active")],
  };
}

test("concurrent Main reads never use a shared project key, previous version or private metadata", async () => {
  const read = jest.fn(async (_version: string) => ({ elements: [], skipped: 0 }));
  const load = hostedSurfaces(async id => [fixture(id)], read);
  const [a, b] = await Promise.all([load("m-a", allow), load("m-b", allow)]);
  expect(a.sources[0]?.modelId).toBe("m-a");
  expect(b.sources[0]?.modelId).toBe("m-b");
  expect(read.mock.calls.map(c => c[0]).sort()).toEqual(["m-a-active", "m-b-active"]);
  expect(JSON.stringify([a, b])).not.toContain("private");
});

test("each linked model names every version of its link, so an element converted from an older one is still matched to it", async () => {
  const load = hostedSurfaces(async id => [fixture(id)], async () => ({ elements: [], skipped: 0 }));
  expect((await load("m-a", allow)).sources[0]).toMatchObject({ linkId: "m-a", versionId: "m-a-active", versionIds: ["m-a-old", "m-a-active"] });
});

test("a copy cannot inherit Main and revocation, version changes or errors release no geometry", async () => {
  let allowed = true;
  let current = "m-a";
  const list = jest.fn(async () => [fixture(current)]);
  const load = hostedSurfaces(list, async () => {
    allowed = false;
    current = "m-b";
    return { elements: [], skipped: 0 };
  });
  expect((await load("m-a~copy", allow)).sources).toEqual([]);
  expect((await load("m-a", async () => false)).sources).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  expect((await load("m-a", allow)).sources).toEqual([]);
  allowed = true;
  expect((await load("m-a", async () => allowed)).sources).toEqual([]);
  const unavailable = hostedSurfaces(list, async () => { throw new Error("private"); });
  expect(await unavailable("m-a", allow)).toMatchObject({ sources: [], note: expect.stringContaining("unverified") });
});

const wall = (globalId: string): LinkedSurfaceElement => ({ globalId, name: "Wall", kind: "wall", ifcClass: "IFCWALL", box: [0, 0, 0, 1000, 200, 3000] });

test("the linked geometry note distinguishes fitted runs from bounds alone", async () => {
  const pipe: LinkedSurfaceElement = {
    globalId: "pipe", name: "Water main", kind: "other", ifcClass: "IFCPIPESEGMENT", box: [0, -50, -50, 1000, 50, 50],
    straight: { from: [0, 0, 0], to: [1000, 0, 0], widthMm: 100, heightMm: 100, shape: "round" },
  };
  const read = (...elements: LinkedSurfaceElement[]) => hostedSurfaces(async () => [fixture("services")], async () => ({ elements, skipped: 0 }));
  const fitted = read(pipe, wall("w"));
  const roof: LinkedSurfaceElement = { ...wall("r"), kind: "roof", ifcClass: "IFCROOF", trianglesMm: [0, 0, 0, 10, 0, 0, 0, 10, 0] };
  const mixed = await read(pipe, roof)("m-a", allow);
  expect(mixed.note).toContain("roof/slab faces");
  for (const result of [await fitted("m-a", allow), await fitted("m-a", allow, [{ xMm: 0, yMm: 0 }]), mixed]) {
    expect(result.note).toContain("fitted axes and outside sizes");
    expect(result.note).not.toContain("bounds only");
  }
  expect((await read(wall("w"))("m-a", allow)).note).toContain("bounds only");
  expect((await fitted("m-a", async () => false)).note).not.toContain("fitted");
});

const labelled = (id: string, label: string, change: Partial<IfcReference> = {}): IfcReference => ({ ...fixture(id), label, ...change });
/** Reads every version but the ones named, whose file can't be opened. */
const readerWithout = (...broken: string[]) => async (version: string) => {
  if (broken.includes(version)) throw new Error("private path");
  return { elements: [wall(version)], skipped: 0 };
};

test.each<[string, IfcReference, Parameters<typeof hostedSurfaces>[1], RegExp]>([
  ["its file can't be read", labelled("b", "Structure"), readerWithout("b-active"), /^Linked IFC not read: "Structure" couldn't be read\. Clashes with it are unverified\. /],
  ["it is still converting", labelled("b", "Structure", { currentVersionId: "b-new" }), readerWithout(), /"Structure" has no converted file to read/],
  ["its converted file is over the limit", labelled("b", "Structure", { versions: fixture("b").versions.map(v => ({ ...v, fragBytes: 129 * 1024 ** 2 })) }), readerWithout(), /"Structure" is too large to read/],
  ["it has too many elements", labelled("b", "Structure"), async id => ({ elements: id === "b-active" ? Array.from({ length: 50_001 }, () => wall("w")) : [wall(id)], skipped: 0 }), /"Structure" is too large to read/],
])("one link that isn't read leaves the others in, and is named: %s", async (_why, bad, read, words) => {
  const load = hostedSurfaces(async () => [labelled("a", "Architect"), bad, labelled("c", "Ductwork")], read);
  const got = await load("m-1", allow);
  expect(got.sources.map(s => [s.label, s.elements.length])).toEqual([["Architect", 1], ["Ductwork", 1]]);
  expect(got.unread).toEqual([{ linkId: "b", label: "Structure", revision: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  expect(got.note).toMatch(words);
  expect(got.note).toContain("2 indexed");
  expect(got).not.toHaveProperty("registrationEmpty");
  expect(JSON.stringify(got)).not.toContain("private path");
});

test("every link is named when none is read, and a long list is counted", async () => {
  const refs = ["a", "b", "c", "d", "e", "f"].map(id => labelled(id, id.toUpperCase()));
  const none = await hostedSurfaces(async () => refs, async () => { throw new Error("private"); })("m-1", allow);
  expect(none.sources).toEqual([]);
  expect(none.unread).toHaveLength(6);
  expect(none.note).toBe(`Linked IFC not read: "A" couldn't be read, "B" couldn't be read, "C" couldn't be read, "D" couldn't be read, and 2 more were not read. Clashes with them are unverified.`);
  // Eight links are read at once. The ninth used to hide the other eight.
  const nine = await hostedSurfaces(async () => Array.from({ length: 9 }, (_, i) => labelled(`l${i}`, `Link ${i}`)), readerWithout())("m-1", allow);
  expect(nine.sources).toHaveLength(8);
  expect(nine.unread?.map(l => l.label)).toEqual(["Link 8"]);
});

/** A host whose two read slots are both taken by files that never arrive. Its third read is refused. */
function busyReader(): { read: ReturnType<typeof fragmentReader>; free: () => Promise<void> } {
  const held = new AbortController();
  const read = fragmentReader({ open: () => new Promise(() => {}) });
  const at = fixture("x").adjustment;
  // A slot is released in finally, after asynchronous directory cleanup.
  const finished = Promise.allSettled(["one", "two"].map(id => read(id, 2, at, undefined, held.signal)));
  return { read, free: async () => { held.abort(); await finished; } };
}

test.each([[0], [1]])("a busy server is said of the server, not of a link (after %i links were read)", async readFirst => {
  const { read: busy, free } = busyReader();
  let reads = 0;
  const load = hostedSurfaces(async () => [labelled("a", "Architect"), labelled("b", "Structure"), labelled("c", "Ductwork")],
    async (...args) => ++reads <= readFirst ? { elements: [wall("w")], skipped: 0 } : busy(...args));
  const got = await load("m-1", allow);
  expect(got).toEqual({ sources: [], note: "The server is busy reading other linked models, so none were read here. Linked clashes are unverified. Run it again in a minute." });
  expect(reads).toBe(readFirst + 1);
  await free();
});

test("a read stopped by its run gives its slot back, even while its file never arrives", async () => {
  const { read, free } = busyReader();
  const at = fixture("x").adjustment;
  await expect(read("three", 2, at)).rejects.toThrow("busy");
  await free();
  const stop = new AbortController();
  const next = read("four", 2, at, undefined, stop.signal);
  stop.abort();
  await expect(next).rejects.not.toThrow("busy");
});

test("one run starts eight reads at most, whatever their result", async () => {
  const refs = Array.from({ length: 30 }, (_, i) => labelled(`l${i}`, `Link ${i}`));
  const fail = jest.fn(async () => { throw new Error("private"); });
  const none = await hostedSurfaces(async () => refs, fail)("m-1", allow);
  expect(fail).toHaveBeenCalledTimes(8);
  expect(none.unread).toHaveLength(30);
  // The ninth reads well, but eight reads were spent. A link with nothing to read spends none.
  const ninth = jest.fn(readerWithout(...refs.slice(0, 8).map(r => `${r.id}-active`)));
  const after = await hostedSurfaces(async () => refs.slice(0, 9), ninth)("m-1", allow);
  expect(ninth).toHaveBeenCalledTimes(8);
  expect(after.sources).toEqual([]);
  expect(after.unread?.map(l => l.label)).toEqual(refs.slice(0, 9).map(r => r.label));
  const waiting = labelled("w", "Waiting", { currentVersionId: "none" });
  const last = await hostedSurfaces(async () => [waiting, ...refs.slice(0, 8)], readerWithout())("m-1", allow);
  expect(last.sources).toHaveLength(8);
  const past = await hostedSurfaces(async () => refs.slice(0, 9), readerWithout())("m-1", allow);
  expect(past.note).toContain(`"Link 8" is past the 8 links one run tries`);
});

test("a file's bytes count once its read starts, and a full read starts no more", async () => {
  const sized = (id: string, mb: number) => labelled(id, id.toUpperCase(), { versions: fixture(id).versions.map(v => ({ ...v, fragBytes: mb * 1024 ** 2 })) });
  const read = jest.fn(readerWithout("b-active"));
  const spent = await hostedSurfaces(async () => [sized("a", 64), sized("b", 64), sized("c", 64)], read)("m-1", allow);
  expect(read.mock.calls.map(([id]) => id)).toEqual(["a-active", "b-active"]);
  expect(spent.sources.map(s => s.label)).toEqual(["A"]);
  expect(spent.unread?.map(l => l.label)).toEqual(["B", "C"]);
  expect(spent.note).toContain(`"B" couldn't be read, "C" was left out because this run reached its size limit.`);
  // A read that turns out too large keeps its charge too.
  const large = jest.fn(async (id: string) => ({ elements: id === "b-active" ? Array.from({ length: 50_001 }, () => wall("w")) : [wall(id)], skipped: 0 }));
  expect((await hostedSurfaces(async () => [sized("a", 64), sized("b", 64), sized("c", 64)], large)("m-1", allow)).unread?.map(l => l.label)).toEqual(["B", "C"]);
  expect(large).toHaveBeenCalledTimes(2);
  // A link skipped before its read starts uses nothing, so a later one that fits is read.
  const waiting = sized("w", 100);
  const fits = await hostedSurfaces(async () => [{ ...waiting, currentVersionId: "none" }, sized("a", 100), sized("b", 100), sized("c", 20)], readerWithout())("m-1", allow);
  expect(fits.sources.map(s => s.label)).toEqual(["A", "C"]);
  const full = jest.fn(async () => ({ elements: Array.from({ length: 50_000 }, () => wall("w")), skipped: 0 }));
  const kept = await hostedSurfaces(async () => [labelled("a", "A"), labelled("b", "B"), labelled("c", "C")], full)("m-1", allow);
  expect(full).toHaveBeenCalledTimes(1);
  expect(kept.sources.map(s => s.label)).toEqual(["A"]);
});

test("a hung link stops at the run's own time limit and costs none already read", async () => {
  jest.useFakeTimers();
  try {
    const signals: (AbortSignal | undefined)[] = [];
    const read = jest.fn(async (id: string, _bytes: number, _at: unknown, _points: unknown, signal?: AbortSignal) => {
      signals.push(signal);
      if (id === "b-active") await new Promise(() => {});
      await new Promise(resolve => setTimeout(resolve, 20_000));
      return { elements: [wall(id)], skipped: 0 };
    });
    const load = hostedSurfaces(async () => [labelled("a", "Architect"), labelled("b", "Structure"), labelled("c", "Ductwork")], read);
    let got: Awaited<ReturnType<typeof load>> | undefined;
    void load("m-1", allow).then(answer => { got = answer; });
    // The first took 20 s, so the hung one gets the 10 s left, not 30 more.
    await jest.advanceTimersByTimeAsync(29_900);
    expect(got).toBeUndefined();
    expect(signals.map(s => s?.aborted)).toEqual([false, false]);
    await jest.advanceTimersByTimeAsync(200);
    expect(got?.sources.map(s => s.label)).toEqual(["Architect"]);
    expect(got?.unread?.map(l => l.label)).toEqual(["Structure", "Ductwork"]);
    expect(got?.note).toContain(`"Structure" wasn't finished in time, "Ductwork" wasn't reached in time. Clashes with them are unverified.`);
    expect(signals.map(s => s?.aborted)).toEqual([true, true]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

test("one unread link keeps a pinned read empty, and a copy's recheck covers the unread one", async () => {
  let refs = [labelled("a", "Architect"), labelled("b", "Structure")];
  const load = hostedSurfaces(async () => refs, readerWithout("b-active"));
  const pins = registeredRevisions("m-1", refs);
  const pinned = await load("m-1", allow, undefined, pins);
  expect(pinned).toMatchObject({ sources: [], note: expect.stringContaining('"Structure"') });
  expect(pinned).not.toHaveProperty("verify");
  const copy = await load("m-1", allow, undefined, "current");
  expect(copy.sources.map(s => s.label)).toEqual(["Architect"]);
  expect(await copy.verify?.()).toBe(true);
  refs = [labelled("a", "Architect"), labelled("b", "Structure", { currentVersionId: "b-new" })];
  expect(await copy.verify?.()).toBe(false);
});

test("a sampled height is partial while a link over it may be unread", async () => {
  const load = hostedSurfaces(async () => [labelled("a", "Architect"), labelled("b", "Structure")], async id => {
    if (id === "b-active") throw new Error("private");
    return { elements: [wall("w")], skipped: 0, columns: [{ hits: [], partial: false }] as never };
  });
  expect((await load("m-1", allow, [{ xMm: 0, yMm: 0 }])).samples).toEqual([expect.objectContaining({ status: "partial" })]);
});

test("losing access while a link fails to read releases nothing, not even its name", async () => {
  let granted = true;
  const load = hostedSurfaces(async () => [labelled("a", "Architect"), labelled("b", "Structure")], async id => {
    if (id === "b-active") { granted = false; throw new Error("private"); }
    return { elements: [wall("w")], skipped: 0 };
  });
  const got = await load("m-1", async () => granted);
  expect(got.sources).toEqual([]);
  expect(JSON.stringify(got)).not.toContain("Structure");
});

test.each<[string, "current" | readonly string[] | undefined, IfcReference[]]>([
  ["Main", undefined, []],
  ["a copy", "current", []],
  ["a copy with stale pins", ["old"], [fixture("arch")]],
])("revoking access during the list withholds the IFC registration on %s", async (_name, expected, refs) => {
  let granted = true;
  const list = jest.fn(async () => { granted = false; return refs; });
  const read = jest.fn(async () => ({ elements: [], skipped: 0 }));
  const load = hostedSurfaces(list, read);
  const revoked = await load("m-1", async () => granted, undefined, expected);
  expect(list).toHaveBeenCalledWith("m-1");
  expect(revoked).toEqual({ sources: [], note: expect.stringContaining("unverified") });

  const admitted = await load("m-1", allow, undefined, expected);
  if (refs.length) expect(admitted.currentRevisions).toHaveLength(1);
  else expect(admitted).toMatchObject({ sources: [], note: null, registrationEmpty: true });
  expect(read).not.toHaveBeenCalled();
});

test("only a registration that was read and is empty says a hosted model has no links", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const { versions: [version], ...link } = fixture("arch");
  const stored = { revision: 1, data: { ...link, id, currentVersionId: id, versions: [{ ...version, id, fileId: id }] } };
  let reply = () => Response.json([]);
  let findUpload = () => {}, sendUpload = (_: Response) => {};
  const looking = new Promise<void>(done => { findUpload = done; });
  const upload = new Promise<Response>(done => { sendUpload = done; });
  const backend = { url: "https://example.test", secretKey: "test", fetchImpl: async (url: unknown) => {
    if (String(url).includes("/web_ifc_references?")) return reply();
    if (!String(url).includes("/storage_uploads?")) return new Response("", { status: 404 });
    findUpload();
    return upload;
  } };
  const db = webRest(backend), managed = managedFiles(backend);
  const references = ifcReferences(db, createUploads(db, { id: "test", managed }), managed);
  const none = { sources: [], note: null, registrationEmpty: true };
  expect(await references.surfaces("m-1", allow)).toEqual(none);
  const unproven = async () => {
    const read = await references.surfaces("m-1", allow);
    expect(read).toMatchObject({ sources: [], note: expect.stringContaining("unverified") });
    expect(read).not.toHaveProperty("registrationEmpty");
  };
  const unread = [
    () => Response.json({ message: "not a list" }), () => new Response(""), () => new Response("[]", { status: 503 }),
    // A row that can't be read, and a link whose converted file isn't there.
    () => Response.json([{ revision: 1, data: {} }]), () => Response.json([stored]),
  ];
  for (reply of unread) await unproven();
  reply = () => Response.json([]);
  expect(await references.surfaces("m-1", async () => false)).not.toHaveProperty("registrationEmpty");

  // The first link to m-1 is being converted and has no row yet.
  const adding = references.change("m-1", "u-1", "A", { action: "link", label: "Arch", discipline: "architecture", fileId: id }, allow);
  await looking;
  await unproven();
  expect(await references.surfaces("m-2", allow)).toEqual(none);
  sendUpload(Response.json([]));
  expect(await adding).toBeNull();
  expect(await references.surfaces("m-1", allow)).toEqual(none);
});

test.each([false, true])("a link that begins while the empty inventory is being read prevents attestation (finishes first = %s)", async finishesFirst => {
  const id = "00000000-0000-4000-8000-000000000001";
  let listStarted = () => {}, finishList = (_: Response) => {};
  let uploadStarted = () => {}, finishUpload = (_: Response) => {};
  const listing = new Promise<void>(done => { listStarted = done; });
  const listReply = new Promise<Response>(done => { finishList = done; });
  const finding = new Promise<void>(done => { uploadStarted = done; });
  const uploadReply = new Promise<Response>(done => { finishUpload = done; });
  let first = true;
  const backend = { url: "https://example.test", secretKey: "test", fetchImpl: async (url: unknown) => {
    if (String(url).includes("/web_ifc_references?")) {
      if (!first) return Response.json([]);
      first = false;
      listStarted();
      return listReply;
    }
    if (!String(url).includes("/storage_uploads?")) return new Response("", { status: 404 });
    uploadStarted();
    return uploadReply;
  } };
  const db = webRest(backend), managed = managedFiles(backend);
  const references = ifcReferences(db, createUploads(db, { id: "test", managed }), managed);
  const reading = references.surfaces("m-1", allow);
  await listing;
  const adding = references.change("m-1", "u-1", "A", { action: "link", label: "Arch", discipline: "architecture", fileId: id }, allow);
  await finding;
  if (finishesFirst) {
    finishUpload(Response.json([]));
    await adding;
  }
  finishList(Response.json([]));
  const raced = await reading;
  const other = await references.surfaces("m-2", allow);
  if (!finishesFirst) {
    finishUpload(Response.json([]));
    await adding;
  }
  expect(await references.surfaces("m-1", allow)).toMatchObject({ registrationEmpty: true });
  expect(other).toMatchObject({ registrationEmpty: true });
  expect(raced).not.toHaveProperty("registrationEmpty");
  expect(raced.note).toContain("unverified");
});

test("the viewer's synthetic studio wall is recentered, rotated, translated and measured in host mm", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ifc-surface-test-"));
  try {
    const output = join(folder, "studio.frag");
    await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/linked-convert.ts", "scripts/bim/studio.ifc", output]);
    const bytes = await readFile(output);
    const read = fragmentReader({ open: async (key, sizeBytes) => ({
      info: { key, sizeBytes, modifiedAt: new Date(0).toISOString() }, body: new Response(Uint8Array.from(bytes)).body!,
    }) });
    const index = await read("active", bytes.length, { x: 10, y: 4, z: 1, rotationDeg: 90 });
    expect(index.elements).toHaveLength(1);
    expect(index.elements[0]).toMatchObject({ kind: "wall", globalId: "7YvctVUKr0kugbFTf53O9L" });
    expect(index.elements[0]?.box.map(Math.round)).toEqual([2685, 1866, 1000, 4818, 1993, 4658]);
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 30000);

test("a rotated and translated pitched roof returns local mesh elevations, including the eave", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ifc-slope-"));
  try {
    // Synthetic 4 m roof at z = 3 + 0.75 y, 0.2 m thick along its normal.
    const source = (await readFile("scripts/bim/studio.ifc", "utf8"))
      .replace("0.127,2.133", "4.,4.")
      .replace("-2.0705,6.2485,0.", "0.,0.,3.")
      .replace("#45=IFCAXIS2PLACEMENT3D(#44,#11", "#110=IFCDIRECTION((0.,-0.6,0.8));\n#45=IFCAXIS2PLACEMENT3D(#44,#110")
      .replace("#11,3.658", "#11,0.2")
      .replace("IFCWALL(", "IFCROOF(").replace(".STANDARD.", ".SHED_ROOF.");
    const input = join(folder, "roof.ifc"), output = join(folder, "roof.frag");
    await writeFile(input, source);
    await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/linked-convert.ts", input, output]);
    const bytes = await readFile(output);
    const read = fragmentReader({ open: async (key, sizeBytes) => ({
      info: { key, sizeBytes, modifiedAt: new Date(0).toISOString() }, body: new Response(Uint8Array.from(bytes)).body!,
    }) });
    const ref = fixture("roof");
    const load = hostedSurfaces(async () => [{ ...ref,
      versions: ref.versions.map(v => ({ ...v, fragBytes: bytes.length })),
      adjustment: { x: 10, y: 4, z: 1, rotationDeg: 90 },
    }], read);
    const result = await load("m-1", allow, [10000, 9200, 8490, 8390].map(xMm => ({ xMm, yMm: 4000 })));
    if (!result.samples) throw new Error("Missing hosted samples");
    const roof = result.sources[0]?.elements.find(e => e.kind === "roof");
    if (!roof?.trianglesMm) throw new Error("Missing transformed roof faces");
    // A pinned branch read keeps the same geometry without point samples
    // and must still recheck the registration and access before publication.
    let allowed = true;
    const pinned = await load("m-1", async () => allowed, undefined, result.sources.map(s => String(s.revision)));
    expect(pinned.sources[0]?.elements.find(e => e.kind === "roof")?.trianglesMm).toEqual(roof.trianglesMm);
    expect(await pinned.verify?.()).toBe(true);
    allowed = false;
    expect(await pinned.verify?.()).toBe(false);
    const verts = roof.trianglesMm;
    for (let axis = 0; axis < 3; axis++) {
      const column = verts.filter((_, i) => i % 3 === axis);
      expect(Math.min(...column)).toBeCloseTo(roof.box[axis]!, 2);
      expect(Math.max(...column)).toBeCloseTo(roof.box[axis + 3]!, 2);
    }
    // Both probes overlap the adjusted occurrence box. Only one intersects
    // the actual slope after the link and instance transforms.
    const triangles = Array.from({ length: verts.length / 9 }, (_, i) => [0, 3, 6].map(offset => {
      const j = 9 * i + offset;
      return { x: verts[j]!, y: verts[j + 1]!, z: verts[j + 2]! };
    }));
    const contacts = (x: number) => referenceSurfaceContacts({
      min: { x: x - 25, y: 3975, z: 4550 }, max: { x: x + 25, y: 4025, z: 4900 },
    }, triangles).contacts;
    expect(contacts(9200).some(c => c.kind === "interior")).toBe(true);
    expect(contacts(9870)).toHaveLength(0);
    expect(result.samples.map(s => s.status)).toEqual(["hit", "hit", "hit", "no_hit"]);
    expect(result.samples[0]?.hits[0]).toMatchObject({
      modelId: "roof", ifcClass: "IFCROOF", globalId: "7YvctVUKr0kugbFTf53O9L", revision: result.sources[0]?.revision,
    });
    expect(result.samples.map(s => s.hits.flatMap(h => h.zMm))).toEqual([
      [4000, 4250], [4600, 4850], [5132.5, 5320], [],
    ].map(values => values.map(z => expect.closeTo(z, 1))));
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 60000);

test("a vertical line through an opening misses, and a shared triangle edge gives one hit", () => {
  const mesh = new Elevations([{ xMm: 150, yMm: 150 }, { xMm: 50, yMm: 150 }]);
  // Four strips around the missing centre. The second probe lies on the first strip's diagonal.
  for (const [x, y, w, h] of [[0, 0, 100, 300], [200, 0, 100, 300], [100, 0, 100, 100], [100, 200, 100, 100]] as const) {
    const xyz = new Float64Array([x,y,50, x+w,y,50, x+w,y+h,50, x,y+h,50]);
    mesh.add(42, "ceiling", "IFCCOVERING", xyz, [0,1,2, 0,2,3]);
  }
  expect(mesh.columns.map(c => c.hits)).toEqual([[], [{ globalId: "ceiling", ifcClass: "IFCCOVERING", zMm: [50] }]]);
});

test("a repeated GlobalId cannot collapse separate occurrences or duplicate one occurrence's face", () => {
  const mesh = new Elevations([{ xMm: 1, yMm: 1 }]);
  const triangle = new Float64Array([0, 0, 50, 10, 0, 50, 0, 10, 50]);
  for (const id of [1, 1, 2]) mesh.add(id, "same", "IFCSLAB", triangle);
  const hit = { globalId: "same", ifcClass: "IFCSLAB", zMm: [50] };
  expect(mesh.columns).toEqual([{ partial: false, hits: [hit, hit] }]);
});

test("a roof without a mesh cannot establish a clear vertical line", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ifc-no-mesh-"));
  try {
    const input = join(folder, "empty.ifc"), output = join(folder, "empty.frag");
    const source = (await readFile("scripts/bim/studio.ifc", "utf8"))
      .replace("IFCWALL(", "IFCROOF(").replace(".STANDARD.", ".SHED_ROOF.").replace("#49,#48", "#49,$");
    await writeFile(input, source);
    await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/linked-convert.ts", input, output]);
    const bytes = await readFile(output);
    const read = fragmentReader({ open: async (key, sizeBytes) => ({
      info: { key, sizeBytes, modifiedAt: new Date(0).toISOString() }, body: new Response(Uint8Array.from(bytes)).body!,
    }) });
    const index = await read("active", bytes.length, fixture("roof").adjustment, [{ xMm: 0, yMm: 0 }]);
    expect(index.columns).toEqual([{ partial: true, hits: [] }]);
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 30000);

test("multiple references stay distinct, incomplete reads stay partial and revoked reads release no samples", async () => {
  const points = [{ xMm: 10, yMm: 20 }];
  const load = hostedSurfaces(async () => [fixture("one"), fixture("two")], async () => ({
    elements: [], skipped: 0, columns: [{ partial: false, hits: [{ globalId: "same", ifcClass: "IFCROOF", zMm: [4000] }] }],
  }));
  expect(await load("m-1", allow, points)).toMatchObject({ samples: [{
    status: "ambiguous", hits: [{ modelId: "one" }, { modelId: "two" }],
  }] });
  const partial = hostedSurfaces(async () => [fixture("one")], async () => ({ elements: [], skipped: 1, columns: [] }));
  expect(await partial("m-1", allow, points)).toMatchObject({ samples: [{ status: "partial", hits: [] }] });
  let stillAllowed = true;
  const revoked = hostedSurfaces(async () => [fixture("one")], async () => {
    stillAllowed = false;
    return { elements: [], skipped: 0, columns: [{ partial: false, hits: [{ globalId: "hidden", ifcClass: "IFCROOF", zMm: [4000] }] }] };
  });
  expect(await revoked("m-1", async () => stillAllowed, points)).not.toHaveProperty("samples");
  expect(await load("m-1~copy", allow, points)).not.toHaveProperty("samples");
  expect(await load("m-1", allow, Array(33).fill(points[0]))).not.toHaveProperty("samples");
});

test("branch pins bind the full active set, Main identity, file revision and transform before reading", async () => {
  const first = fixture("a"), second = fixture("b");
  let refs = [first, second];
  const read = jest.fn(async () => ({ elements: [], skipped: 0 }));
  const load = hostedSurfaces(async () => refs, read);
  const pins = (await load("m-1", allow)).sources.map(s => String(s.revision));
  expect(pins).toHaveLength(2);
  read.mockClear();
  const rejected = async (expected: string[], id = "m-1") => {
    expect((await load(id, allow, undefined, expected)).sources).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  };
  await rejected(pins, "m-2");
  await rejected([]);
  await rejected(pins.slice(1));
  await rejected([...pins, ...pins]);
  await rejected([pins[0]!, pins[0]!]);
  refs = [first, { ...second, currentVersionId: "b-old" }];
  await rejected(pins);
  refs = [first, { ...second, adjustment: { ...second.adjustment, rotationDeg: 17 } }];
  await rejected(pins);
  refs = [second, first];
  let allowed = true;
  const result = await load("m-1", async () => allowed, undefined, pins);
  expect(result.sources).toHaveLength(2);
  expect(await result.verify?.()).toBe(true);
  allowed = false;
  expect(await result.verify?.()).toBe(false);
  allowed = true;
  refs = [second];
  expect(await result.verify?.()).toBe(false);
});

test("a copy's read is rechecked whether pinned or as registered, and only an admitted caller learns the current revisions", async () => {
  const first = fixture("a"), second = fixture("b");
  let refs = [first, second];
  const read = jest.fn(async () => ({ elements: [], skipped: 0 }));
  const load = hostedSurfaces(async () => refs, read);
  const main = await load("m-1", allow);
  const pins = main.sources.map(s => String(s.revision));
  // Main reads its own registration with no recheck handed back, as before.
  expect(main).not.toHaveProperty("verify");
  expect(main).not.toHaveProperty("currentRevisions");
  let allowed = true;
  const asRegistered = await load("m-1", async () => allowed, undefined, "current");
  expect(asRegistered.sources.map(s => s.revision)).toEqual(pins);
  expect(asRegistered).not.toHaveProperty("currentRevisions");
  expect(await asRegistered.verify?.()).toBe(true);
  allowed = false;
  expect(await asRegistered.verify?.()).toBe(false);
  allowed = true;
  refs = [first, { ...second, currentVersionId: "b-old" }];
  expect(await asRegistered.verify?.()).toBe(false);
  // The second file was replaced. The stale pins read nothing and are answered with the registration to pin.
  read.mockClear();
  const stale = await load("m-1", allow, undefined, pins);
  expect(stale).toMatchObject({ sources: [], note: expect.stringContaining("unverified") });
  expect(stale).not.toHaveProperty("verify");
  expect(stale.currentRevisions).toHaveLength(2);
  expect(stale.currentRevisions?.[0]).toBe(pins[0]);
  expect(stale.currentRevisions?.[1]).not.toBe(pins[1]);
  expect(read).not.toHaveBeenCalled();
  expect((await load("m-1", allow, undefined, [...(stale.currentRevisions ?? [])])).sources).toHaveLength(2);
  // Someone the host does not admit learns neither the geometry nor the revisions.
  for (const expected of [pins, "current"] as const) {
    const denied = await load("m-1", async () => false, undefined, expected);
    expect(denied).toEqual({ sources: [], note: expect.stringContaining("unverified") });
  }
  expect((await load("m-1~copy", allow, undefined, "current")).sources).toEqual([]);
});


test("a stale or partial branch registration never opens IFC source bytes to cut a plan", async () => {
  const refs = [fixture("north"), fixture("south")];
  const list = async () => refs;
  const load = hostedSurfaces(list, async () => ({ elements: [], skipped: 0 }));
  const pins = (await load("m-1", allow)).sources.map(s => String(s.revision));
  const find = jest.fn(async () => null);
  const plans = hostedPlans(list, { find, open: async () => null }, () => null);
  const cut = { kind: "plan", level: "Level 1", cutHeightMm: 1200 };
  await expect(plans("m-1", cut, allow, pins.slice(1))).rejects.toThrow("Plan changed.");
  await expect(plans("m-2", cut, allow, pins)).rejects.toThrow("Plan changed.");
  await expect(plans("m-1", cut, async () => false, pins)).rejects.toThrow("Plan unavailable.");
  // No file is registered under a copy's own id. Refuse it rather than answer that nothing is linked.
  await expect(hostedPlans(async () => [], { find, open: async () => null }, () => null)("m-1~copy", cut, allow)).rejects.toThrow("from its Main model");
  expect(find).not.toHaveBeenCalled();
  await expect(plans("m-1", cut, allow, pins)).rejects.toThrow("Missing IFC.");
  expect(find).toHaveBeenCalledWith("m-1", "private", "edit");
});

test("a missing or over-budget instance part withholds the whole occurrence mesh", () => {
  const xyz = new Float64Array([1,2,3, 4,5,6, 7,8,12]);
  const faces = new OccurrenceFaces(9);
  faces.add(xyz, [1,2,0]);
  expect(faces.trianglesMm).toEqual([4,5,6, 7,8,12, 1,2,3]);
  faces.add(xyz);
  expect(faces.trianglesMm).toBeUndefined();
  for (const bad of [[0,1,3], [0,1], []]) {
    const broken = new OccurrenceFaces(54);
    broken.add(xyz);
    broken.add(xyz, bad);
    expect(broken.trianglesMm).toBeUndefined();
  }
});

test("a single plan names its source budget only with a current grant and never exposes worker details", async () => {
  const model = { modelId: "m-1", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const view: ViewElement = {
    id: asElementId("v"), kind: "view", name: "Test", version: 1, authoredRev: {},
    cropMin: { x: 0, y: 0 }, cropMax: { x: 3000, y: 3000 }, viewType: "floor_plan", props: { level: "Level 1" },
  };
  const link = fixture("a");
  const huge = { ...link, versions: link.versions.map(v => ({ ...v, bytes: 150 * 1024 ** 2 + 1 })) };
  let refs = [huge];
  const find = jest.fn(async () => null);
  const load = hostedPlans(async () => refs, { find, open: async () => null }, () => null);
  const render = (check = allow) => scriptPlans(model, [view], load, check);
  await expect(render()).rejects.toThrow("150 MiB");
  await expect(render(async () => false)).rejects.toThrow("The linked plan is unavailable.");
  let calls = 0;
  await expect(render(async () => ++calls === 1)).rejects.toThrow("The linked plan is unavailable.");
  // The combined budget must be checked before opening even the smallest source.
  const atLimit = { ...huge, versions: huge.versions.map(v => ({ ...v, bytes: 150 * 1024 ** 2 })) };
  refs = [fixture("tiny"), atLimit];
  await expect(render()).rejects.toThrow("150 MiB");
  expect(find).not.toHaveBeenCalled();
  await expect(load("m-1", { kind: "plan", level: "Level 1", cutHeightMm: 1200,
    excludeReferenceIds: ["tiny", link.id] }, allow)).resolves.toEqual({ backgrounds: [], skipped: [] });
  refs = Array.from({ length: 9 }, (_, i) => fixture(String(i)));
  await expect(render()).rejects.toThrow("8 linked");
  await expect(scriptPlans(model, [view], async () => { throw new Error("private worker path"); }, allow))
    .rejects.toThrow(/^The linked plan is unavailable\. Check access and the current IFC revision before retrying\.$/);
  expect(find).not.toHaveBeenCalled();
  // Exactly the limit is admissible when the small link is hidden.
  refs = [fixture("tiny"), atLimit];
  await expect(load("m-1", { kind: "plan", level: "Level 1", cutHeightMm: 1200,
    excludeReferenceIds: ["tiny"] }, allow)).rejects.toThrow("Missing IFC.");
  expect(find).toHaveBeenCalledTimes(1);
  refs = [];
  await expect(render()).resolves.toEqual({ v: [] });
});

test("a burst of plans waits in order behind two cuts and checks access again before reading links", async () => {
  let release!: () => void, occupied!: () => void;
  const block = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { occupied = resolve; });
  const listed: string[] = [];
  const opened: string[] = [];
  const load = hostedPlans(async model => {
    listed.push(model);
    return [fixture("a")];
  }, {
    find: async model => {
      opened.push(model);
      if (opened.length === 2) occupied();
      await block;
      return null;
    },
    open: async () => null,
  }, () => null);
  const cut = { kind: "plan", level: "Level 1", cutHeightMm: 1200 };
  const render = (model: string, check = allow) => load(model, cut, check).catch((e: Error) => e.message);
  const first = Promise.all([render("first"), render("second")]);
  await ready;
  let granted = true;
  const next = Promise.all([render("third"), render("revoked", async () => granted), render("fourth")]);
  try {
    expect(await render("unrelated", async () => false)).toBe("Plan unavailable.");
    expect(listed).toEqual(["first", "second"]);
    granted = false;
  } finally {
    release();
    await first;
  }
  expect(await next).toEqual(["Missing IFC.", "Plan unavailable.", "Missing IFC."]);
  expect(listed).toEqual(["first", "second", "third", "fourth"]);
  expect(opened).toEqual(listed);
});

test("a full or expired plan queue reports busy and abandoned requests never open a file", async () => {
  jest.useFakeTimers();
  let release!: () => void;
  const block = new Promise<void>(resolve => { release = resolve; });
  const find = jest.fn(async () => { await block; return null; });
  const load = hostedPlans(async () => [fixture("a")], { find, open: async () => null }, () => null);
  const render = (check = allow) => load("m-1", { kind: "plan", level: "Level 1", cutHeightMm: 1200 }, check)
    .catch((e: Error) => e.message);
  const first = Promise.all([render(), render()]);
  try {
    await jest.advanceTimersByTimeAsync(0);
    let granted = true;
    const revoked = render(async () => granted);
    const waiting = Array.from({ length: 15 }, () => render());
    await jest.advanceTimersByTimeAsync(0);
    expect(find).toHaveBeenCalledTimes(2);
    expect(await render()).toContain("renderer is busy");
    granted = false;
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await revoked).toBe("Plan unavailable.");
    for (const result of await Promise.all(waiting)) expect(result).toContain("renderer is busy");
    const last = render();
    await jest.advanceTimersByTimeAsync(0);
    release();
    await first;
    expect(await last).toBe("Missing IFC.");
    expect(find).toHaveBeenCalledTimes(3);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    release();
    jest.useRealTimers();
  }
});

test("linkedRegistrationManifestDigest pins the complete Main link set with CNSA 2.0 sha384, independent of list order", async () => {
  const first = fixture("a");
  const second = fixture("b");
  const digest = linkedRegistrationManifestDigest("m-1", [first, second]);
  expect(digest).toMatch(/^sha384:[a-f0-9]{96}$/);
  // Reordered complete sets produce the identical canonical manifest digest.
  expect(linkedRegistrationManifestDigest("m-1", [second, first])).toBe(digest);
  // Any change to model, linkId, source version, placement, or link count changes the digest.
  expect(linkedRegistrationManifestDigest("m-2", [first, second])).not.toBe(digest);
  expect(linkedRegistrationManifestDigest("m-1", [first])).not.toBe(digest);
  expect(linkedRegistrationManifestDigest("m-1", [first, { ...second, id: "c" }])).not.toBe(digest);
  expect(linkedRegistrationManifestDigest("m-1", [first, { ...second, currentVersionId: "b-old" }])).not.toBe(digest);
  expect(linkedRegistrationManifestDigest("m-1", [first, { ...second, adjustment: { ...second.adjustment, x: 1 } }])).not.toBe(digest);
  expect(linkedRegistrationManifestDigest("m-1", [first, { ...second, adjustment: { ...second.adjustment, rotationDeg: 90 } }])).not.toBe(digest);

  // hostedSurfaces exposes the sha384 manifestDigest on guarded reads and fails closed on drift.
  let refs = [first, second];
  const load = hostedSurfaces(async () => refs, async () => ({ elements: [wall("w")], skipped: 0 }));
  const pins = registeredRevisions("m-1", refs);
  const read = await load("m-1", allow, undefined, pins);
  expect(read.manifestDigest).toBe(digest);
  expect(await read.verify?.()).toBe(true);
  refs = [first, { ...second, adjustment: { ...second.adjustment, z: 2 } }];
  expect(await read.verify?.()).toBe(false);
});
