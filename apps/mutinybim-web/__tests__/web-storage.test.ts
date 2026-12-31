/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentSession, agentActor, builtinWebSocketFactory } from "@permitzip/bim-sync";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { createLocalWebStorage, type WebModels, type WebStorage, type WebStorageFactory } from "../src/web-storage";

let root: string;
let app: App<WebModels> | undefined;
const config = (dataDir: string): WebConfig => ({
  port: 0, host: "127.0.0.1", origin: "http://127.0.0.1:3100", dataDir,
  modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false, scripts: { mode: "off" },
});

beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "web-storage-")); });
afterEach(async () => { await app?.close(); app = undefined; await rm(root, { recursive: true, force: true }); });

async function start(settings: WebConfig, storage?: WebStorageFactory, editor = false) {
  app = storage ? createApp(settings, { editor, storage }) : createApp(settings, { editor });
  await app.listen();
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("No app listener");
  const base = `http://127.0.0.1:${address.port}`;
  const post = (route: string, form: Record<string, string>, cookie = "") => fetch(base + route, {
    method: "POST", redirect: "manual", headers: { origin: settings.origin, cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  const signup = await post("/signup", { name: "Storage Example", email: "storage@example.test", password: "correct-horse" });
  expect(signup.status).toBe(303);
  const cookie = signup.headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
  if (!cookie) throw new Error("No session");
  const created = await post("/models", { name: "Storage sample", start: "blank" }, cookie);
  expect(created.status).toBe(303);
  const modelId = created.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!modelId) throw new Error("No model");
  return { base, cookie, modelId, post };
}

test("omitting the factory preserves the local model layout and restart", async () => {
  const settings = config(root);
  const { modelId } = await start(settings);
  const head = await app!.models.head(modelId);
  expect(head.revision).toBe(0);
  expect(head.elements["level-1"]).toMatchObject({ name: "Level 1" });
  await app!.close(); app = undefined;
  // A newly created, unedited model retains the original bare-head format.
  expect(JSON.parse(await readFile(path.join(root, "models", `${modelId}.json`), "utf8"))).toEqual(head);
  app = createApp(settings, { editor: false });
  expect(await app.models.head(modelId)).toEqual(head);
});

test("one injected bundle owns model creation, reads, files, library and close", async () => {
  const settings = config(path.join(root, "app-records"));
  const backendDir = path.join(root, "chosen-backend");
  let bundle: WebStorage | undefined;
  let constructions = 0;
  const seen: string[] = [];
  const factory: WebStorageFactory = ({ config: supplied, db }) => {
    constructions += 1;
    expect(supplied).toBe(settings);
    const local = createLocalWebStorage({ config: { ...supplied, dataDir: backendDir }, db });
    // A structural implementation: no ModelStore subclass or full branch host is needed.
    const models: WebModels = {
      head: async (id) => { seen.push("head"); return local.models.head(id); },
      headFor: local.models.headFor.bind(local.models),
      hubFor: async (...args) => {
        const hub = await local.models.hubFor(...args);
        return hub ? {
          join: (...input) => { seen.push("join"); hub.join(...input); },
          handle: async (...input) => { seen.push("handle"); await hub.handle(...input); },
          leave: (...input) => { seen.push("leave"); hub.leave(...input); },
        } : null;
      },
      copyAdmission: local.models.copyAdmission.bind(local.models), copySharing: local.models.copySharing.bind(local.models),
      changeCopyShare: local.models.changeCopyShare.bind(local.models), filesCanPublishFrom: local.models.filesCanPublishFrom.bind(local.models),
      keepExactCopyRevision: local.models.keepExactCopyRevision.bind(local.models), confirmSavedRevision: local.models.confirmSavedRevision.bind(local.models),
      remove: local.models.remove.bind(local.models), saveNow: local.models.saveNow.bind(local.models),
      host: async (id) => {
        seen.push("publication");
        const { main: { sequencer } } = await local.models.host(id);
        return { main: { sequencer: {
          head: sequencer.head.bind(sequencer), changesSince: sequencer.changesSince.bind(sequencer), submit: sequencer.submit.bind(sequencer),
        } } };
      },
    };
    bundle = {
      models,
      creator: {
        create: async (...args) => { seen.push("create"); return local.creator.create(...args); },
        recover: local.creator.recover.bind(local.creator), cancel: local.creator.cancel.bind(local.creator),
        fork: local.creator.fork.bind(local.creator), forkReceipt: local.creator.forkReceipt.bind(local.creator),
        fromTemplate: local.creator.fromTemplate.bind(local.creator), template: local.creator.template.bind(local.creator),
      },
      files: { ...local.files, open: async (file) => { seen.push("file"); return local.files.open(file); } },
      library: { ...local.library, handleNodeRequest: async (...args) => { seen.push("library"); return local.library.handleNodeRequest(...args); } },
      close: async () => { seen.push("close"); await local.close(); },
    };
    return bundle;
  };
  const { base, cookie, modelId, post } = await start(settings, factory);
  expect(app!.models).toBe(bundle!.models);
  const get = (route: string, auth = cookie) => fetch(base + route, { headers: { cookie: auth } });
  expect(await (await get(`/api/hosted/models/${modelId}/summary`)).json()).toMatchObject({ revision: 0 });
  const keyPage = await (await post("/connect/keys", { label: "Storage test" }, cookie)).text();
  const key = keyPage.match(/data-testid="new-agent-key">(mbk_[A-Za-z0-9_-]+)</)?.[1];
  if (!key) throw new Error("No test agent key");
  const session = await AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync?key=${key}`, token: "local", modelId,
    actor: agentActor("local-user", "storage-test", "Storage test"), socketFactory: builtinWebSocketFactory(),
  });
  try {
    expect(await session.edit({ type: "create_level", levelId: "upper", name: "Upper level", elevationMm: 3000 },
      { idempotencyKey: "storage-upper" })).toMatchObject({ status: "saved" });
  } finally { session.close(); }
  expect(await (await get(`/api/hosted/models/${modelId}/summary`)).json()).toMatchObject({ revision: 1, byKind: { level: 2 } });
  expect((await get(`/models/${modelId}/publish-notes`)).status).toBe(200);
  expect((await get("/api/library/assets")).status).toBe(200);
  const owner = await app!.db.userByEmail("storage@example.test");
  const bytes = new TextEncoder().encode("a synthetic model export");
  const saved = await bundle!.files.saveExport({
    personId: owner!.id, modelId, target: "ifc", fileName: "sample.ifc", mime: "application/x-step", bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"), revision: 1,
  });
  const downloaded = await get(`/files/${saved.fileId}`);
  expect(downloaded.status).toBe(200);
  expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(bytes);
  const fileReads = seen.filter((item) => item === "file").length;
  expect((await get(`/files/${saved.fileId}`, "")).url).toContain("/login");
  expect(seen.filter((item) => item === "file")).toHaveLength(fileReads);
  await app!.close(); app = undefined;
  expect(seen).toEqual(expect.arrayContaining(["create", "head", "join", "handle", "leave", "publication", "file", "library", "close"]));
  expect(constructions).toBe(1);
  expect(seen.filter((item) => item === "close")).toHaveLength(1);
  const localStores = new Set(["models", "assistant-files", "library-blobs", "library-index.json"]);
  expect((await readdir(settings.dataDir)).filter((entry) => localStores.has(entry))).toEqual([]);
  expect(await readdir(path.join(backendDir, "models"))).toContain(`${modelId}.json`);
});

test("shutdown ends local write retries before draining the waiting socket", async () => {
  const { base, cookie, modelId, post } = await start(config(root));
  const keyPage = await (await post("/connect/keys", { label: "Failed disk" }, cookie)).text();
  const key = keyPage.match(/data-testid="new-agent-key">(mbk_[A-Za-z0-9_-]+)</)?.[1];
  if (!key) throw new Error("No test agent key");
  const session = await AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync?key=${key}`, token: "local", modelId, timeoutMs: 2000,
    actor: agentActor("local-user", "storage-test", "Storage test"), socketFactory: builtinWebSocketFactory(),
  });
  const models = path.join(root, "models");
  const unavailable = path.join(root, "unavailable");
  const failed = Promise.withResolvers<void>();
  const retried = Promise.withResolvers<string>();
  let attempts = 0;
  const log = jest.spyOn(console, "error").mockImplementation((message: unknown) => {
    if (typeof message !== "string" || !message.includes("saving a model failed")) return;
    if (++attempts === 1) failed.resolve();
    else retried.resolve(message);
  });
  try {
    await rename(models, unavailable);
    const edit = session.edit({ type: "create_level", levelId: "upper", name: "Upper level", elevationMm: 3000 },
      { idempotencyKey: "failed-disk" });
    await failed.promise;
    const done = app!.close();
    // Restore the path after the next attempt so a regressed implementation can finish.
    const next = await retried.promise;
    await rename(unavailable, models);
    await done;
    app = undefined;
    expect(next).toContain("app is stopping");
    expect((await edit).status).not.toBe("saved");
    const stored: unknown = JSON.parse(await readFile(path.join(models, modelId + ".json"), "utf8"));
    expect(stored).toMatchObject({ revision: 0 });
  } finally {
    session.close();
    log.mockRestore();
  }
});

test("the app closes its records store when bundle cleanup fails", async () => {
  app = createApp(config(root), {
    editor: false,
    storage: (context) => {
      const local = createLocalWebStorage(context);
      return { ...local, close: async () => { await local.close(); throw new Error("Backend close failed"); } };
    },
  });
  const closeDb = jest.spyOn(app.db, "close");
  await expect(app.close()).rejects.toThrow("Backend close failed");
  app = undefined;
  expect(closeDb).toHaveBeenCalledTimes(1);
});

test("a rejected factory still releases the app records store", () => {
  const closed = jest.fn();
  const storage: WebStorageFactory = ({ db }) => {
    const close = db.close.bind(db);
    jest.spyOn(db, "close").mockImplementation(async () => { closed(); await close(); });
    throw new Error("Factory refused");
  };
  expect(() => createApp(config(root), { editor: false, storage })).toThrow("Factory refused");
  expect(closed).toHaveBeenCalledTimes(1);
});

test("shutdown waits for a disconnected HTTP handler and releases the bundle once", async () => {
  const events: string[] = [];
  const { base, cookie, modelId } = await start(config(root), (context) => {
    const local = createLocalWebStorage(context);
    return { ...local, close: async () => { events.push("bundle"); await local.close(); } };
  });
  const current = app!;
  await current.settled();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const summaryOf = current.models.summaryOf!.bind(current.models);
  jest.spyOn(current.models, "summaryOf").mockImplementationOnce(async (id) => {
    entered.resolve();
    await release.promise;
    const summary = await summaryOf(id);
    events.push("read");
    return summary;
  });
  const request = fetch(base + "/api/hosted/models/" + modelId + "/summary", { headers: { cookie } }).catch(() => null);
  await entered.promise;
  const closed = new Promise<void>((resolve) => current.server.once("close", resolve));
  const done = current.close();
  app = undefined;
  await closed;
  await new Promise<void>((resolve) => setImmediate(resolve));
  release.resolve();
  await Promise.all([request, done]);
  expect(events).toEqual(["read", "bundle"]);
  await current.close();
  expect(events).toEqual(["read", "bundle"]);
});

test("hosted library keeps personal writes, shared entries and counters isolated", async () => {
  const settings = config(root);
  let library!: WebStorage["library"];
  const { base, cookie, post } = await start(settings, (context) => {
    const backend = createLocalWebStorage(context);
    library = backend.library;
    return backend;
  });
  const signup = await post("/signup", { name: "Second", email: "second@example.test", password: "correct-horse" });
  const second = signup.headers.get("set-cookie")?.split(";")[0];
  if (!second) throw new Error("No second session");
  const owner = (await app!.db.userByEmail("storage@example.test"))!.id;
  const request = (session: string, route: string, data?: object) => fetch(base + "/api/library/" + route, {
    headers: { cookie: session, origin: settings.origin, "content-type": "application/json" },
    ...(data ? { method: "POST", body: JSON.stringify(data) } : {}),
  });

  // Include legacy records created before the host had a publishing policy.
  await library.saveVisualAsset({ id: "legacy", scope: "firm", name: "Legacy", uri: "/legacy.glb" });
  await library.saveMaterial({ id: "shared", scope: "community", name: "Shared", color: "#123456", ownerUserId: owner });
  for (const kind of ["assets", "materials"] as const) {
    const key = kind === "assets" ? "asset" : "material";
    const input = kind === "assets" ? { name: "Light", uri: "/light.glb" } : { name: "Wood", color: "#123456" };
    expect((await request("", kind, input)).status).toBe(401);
    const created = await request(cookie, kind, input);
    expect(created.status).toBe(201);
    const item = (await created.json())[key];
    expect(item).toMatchObject({ ownerUserId: owner, scope: "personal", teamId: null });
    const update = { ...input, id: item.id, name: "Revision" };
    expect((await request(second, kind, update)).status).toBe(404);
    expect((await request(second, kind, { ...update, ownerUserId: owner })).status).toBe(403);
    expect((await request(second, kind, { ...input, id: "new-client-id" })).status).toBe(404);
    expect((await request(second, kind, { ...input, teamId: "unverified" })).status).toBe(403);
    for (const scope of ["firm", "community"]) {
      expect((await request(cookie, kind, { ...input, scope })).status).toBe(403);
      expect((await request(cookie, kind, { ...update, scope, teamId: "unverified" })).status).toBe(403);
    }
    expect((await request(second, kind + "/" + item.id + "/download", {})).status).toBe(404);
    expect(await (await request(second, kind + "?scope=personal,firm")).json()).toEqual({ [kind]: [] });
    expect(await (await request(cookie, kind + "?scope=personal")).json()).toEqual({ [kind]: [item] });
    expect((await request(cookie, kind, update)).status).toBe(200);
    expect((await request(cookie, kind + "/" + item.id + "/download", {})).status).toBe(200);
    expect((await request(second, kind, { ...input, id: kind === "assets" ? "legacy" : "shared" })).status).toBe(404);
  }
  expect((await request(cookie, "materials", { id: "shared", name: "Moved", color: "#000000" })).status).toBe(404);
  expect((await request(second, "assets/legacy/download", {})).status).toBe(404);
  await app!.close();
  app = undefined;
  const snapshot = JSON.parse(await readFile(path.join(root, "library-index.json"), "utf8"));
  for (const rows of [snapshot.materials, snapshot.visualAssets]) {
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ downloadCount: 0 });
    expect(rows[1]).toMatchObject({ ownerUserId: owner, name: "Revision", downloadCount: 1 });
  }
  expect(snapshot.materials[0]).toMatchObject({ name: "Shared", scope: "community" });
  expect(snapshot.visualAssets[0]).toMatchObject({ name: "Legacy", scope: "firm" });
});

test("hosted uploads charge the session account and throttle repeated attempts", async () => {
  const settings = config(root);
  const { base, cookie } = await start(settings);
  const upload = () => fetch(base + "/api/library/blobs", {
    method: "POST", headers: { origin: settings.origin, cookie, "content-type": "model/gltf-binary" },
    body: Buffer.from("glTF-test"),
  });
  const saved = await upload();
  expect(saved.status).toBe(201);
  const owner = (await app!.db.userByEmail("storage@example.test"))!.id;
  expect(await saved.json()).toMatchObject({ blob: { uploadedBy: owner } });
  for (let i = 1; i < 12; i++) expect((await upload()).status).toBe(200);
  expect((await upload()).status).toBe(429);
});

test.each(["fromTemplate", "template"])("a host missing only %s gives quota advice for the records actually present", async missing => {
  const settings = { ...config(root), modelLimit: 2 };
  const { base, cookie, modelId, post } = await start(settings, context => {
    const local = createLocalWebStorage(context);
    const creator: WebStorage["creator"] = local.creator;
    if (missing === "fromTemplate") creator.fromTemplate = undefined;
    else creator.template = undefined;
    return local;
  });
  const page = async () => (await fetch(base + "/models", { headers: { cookie } })).text();
  expect(await page()).not.toContain("New template");
  expect((await post("/models", { name: "Second", start: "blank", creation_key: randomUUID() }, cookie)).status).toBe(303);
  const full = await page();
  expect(full).toContain("All 2 of your model slots are in use.");
  expect(full).toContain("choose Delete");
  expect(full).not.toContain("or template");

  // A template created on a previous host still takes a slot and can be opened.
  const owner = (await app!.db.userByEmail("storage@example.test"))!;
  expect(await app!.db.markTemplate?.(modelId, owner.id)).toBe(true);
  const retained = await page();
  expect(retained).toContain('data-testid="own-template"');
  expect(retained).toContain("or template");
  expect(retained).not.toContain("New template");
  expect(retained).not.toContain("Start a model from");
});

test("a retained template still opens on a limited host with room for new models", async () => {
  const settings = config(root);
  const { base, cookie, modelId, post } = await start(settings, context => {
    const local = createLocalWebStorage(context);
    const creator: WebStorage["creator"] = local.creator;
    creator.fromTemplate = undefined;
    return local;
  }, true);
  const owner = (await app!.db.userByEmail("storage@example.test"))!;
  expect(await app!.db.markTemplate?.(modelId, owner.id)).toBe(true);
  const headers = { cookie };
  const html = await (await fetch(base + "/models", { headers })).text();
  expect(html).toContain('data-testid="own-template"');
  expect(html).toContain('href="/m/' + modelId + '?view=plan"');
  expect(html).not.toContain("New template");
  expect(html).not.toContain("Start a model from");
  expect(html).not.toContain('value="template:' + modelId + '"');
  expect((await fetch(base + "/m/" + modelId, { headers })).status).toBe(200);
  const stale = await post("/models", { name: "Stale", start: "template:" + modelId, creation_key: randomUUID() }, cookie);
  expect(stale.status).toBe(400);
  expect(await stale.text()).toContain("Templates are unavailable on this host.");
  expect(await app!.db.modelsOf(owner.id)).toHaveLength(1);
});

test.each([true, false])("the hosted editor advertises saved version sharing only with a summary reader (available: %s)", async available => {
  const { base, cookie, modelId } = await start(config(root), context => {
    const local = createLocalWebStorage(context);
    const models: WebModels = local.models;
    if (!available) models.savedVersionSummary = undefined;
    return local;
  }, true);
  const page = await fetch(base + "/m/" + modelId, { headers: { cookie } });
  expect(page.status).toBe(200);
  expect((await page.text()).includes('"canShareSavedVersions":' + available)).toBe(true);
});

test.each(["mainReviewMarker", "setMainReviewMarker", "savedVersions"])("without %s a host still checks the account and never offers a partial marker", async missing => {
  const settings = config(root);
  const { base, cookie, modelId } = await start(settings, context => {
    const local = createLocalWebStorage(context);
    const models: WebModels = local.models;
    if (missing === "mainReviewMarker") delete context.db.mainReviewMarker;
    else if (missing === "setMainReviewMarker") delete context.db.setMainReviewMarker;
    else models.savedVersions = undefined;
    return local;
  });
  const owner = (await app!.db.userByEmail("storage@example.test"))!;
  const url = base + "/api/hosted/models/" + modelId + "/main-review-marker";
  const headers = { cookie, origin: settings.origin, "x-expected-user-id": owner.id, "content-type": "application/json" };
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url, { headers: { ...headers, "x-expected-user-id": "other" } })).status).toBe(409);
  expect(await (await fetch(url, { headers })).json()).toEqual({ marker: null });
  const answer = await fetch(url, { method: "POST", headers, body: JSON.stringify({ revision: 0, versionId: "v1" }) });
  expect(answer.status).toBe(409);
  expect(await answer.text()).toContain("private review marker");
  const html = await (await fetch(base + "/models", { headers: { cookie } })).text();
  expect(html).toContain("New template");
});

test.each(["records", "creator"])("optional host without template %s keeps models accessible and refuses stale forms", async missing => {
  const settings = config(root);
  const { base, cookie, modelId, post } = await start(settings, context => {
    const local = createLocalWebStorage(context);
    if (missing === "records") {
      delete context.db.markTemplate;
      delete context.db.mainReviewMarker;
      delete context.db.setMainReviewMarker;
      return local;
    }
    const creator = local.creator;
    return { ...local, creator: {
      create: creator.create.bind(creator), recover: creator.recover.bind(creator), cancel: creator.cancel.bind(creator),
      fork: creator.fork.bind(creator), forkReceipt: creator.forkReceipt.bind(creator),
    } };
  }, true);
  const html = await (await fetch(base + "/models", { headers: { cookie } })).text();
  expect(html).toContain("Storage sample");
  const page = await fetch(base + "/m/" + modelId, { headers: { cookie } });
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('"accountReviewMarkers":' + (missing === "creator"));
  expect(html).not.toContain("New template");
  expect(html).not.toContain('action="/models/templates"');
  for (const route of ["/models", "/models/templates"]) {
    const response = await post(route, { name: "Stale", start: "template:" + modelId, keeps: "setup",
      creation_key: randomUUID() }, cookie);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Templates are unavailable on this host.");
  }
  const owner = (await app!.db.userByEmail("storage@example.test"))!;
  expect((await app!.db.modelsOf(owner.id)).map(m => m.name)).toEqual(["Storage sample"]);
  if (missing === "records") {
    const url = base + "/api/hosted/models/" + modelId + "/main-review-marker";
    const headers = { cookie, origin: settings.origin, "x-expected-user-id": owner.id, "content-type": "application/json" };
    expect(await (await fetch(url, { headers })).json()).toEqual({ marker: null });
    expect((await fetch(url, { method: "POST", headers, body: JSON.stringify({ revision: 0, versionId: "v1" }) })).status).toBe(409);
    expect((await fetch(url, { headers: { ...headers, "x-expected-user-id": "other" } })).status).toBe(409);
  }
});

test.each(["branchReviewMarker", "setBranchReviewMarker"])("without %s Main markers stay available while branch markers degrade cleanly", async missing => {
  const settings = config(root);
  let localModels: ReturnType<typeof createLocalWebStorage>["models"] | null = null;
  const { base, cookie, modelId } = await start(settings, context => {
    const local = createLocalWebStorage(context);
    localModels = local.models;
    if (missing === "branchReviewMarker") delete context.db.branchReviewMarker;
    else delete context.db.setBranchReviewMarker;
    return local;
  }, true);
  const owner = (await app!.db.userByEmail("storage@example.test"))!;
  const host = await localModels!.host(modelId);
  const head = await host.main.sequencer.head();
  const branch = await host.registry.create({ baseModelId: modelId, name: "Fallback branch", baseRevision: head.revision, createdBy: owner.id });
  const page = await fetch(base + "/m/" + modelId, { headers: { cookie } });
  const pageHtml = await page.text();
  expect(pageHtml).toContain('"accountReviewMarkers":true');
  expect(pageHtml).toContain('"accountBranchReviewMarkers":false');
  const branchUrl = `${base}/api/hosted/models/${modelId}/review-marker?branch=${encodeURIComponent(branch.branchId)}`;
  const headers = { cookie, origin: settings.origin, "x-expected-user-id": owner.id, "content-type": "application/json" };
  expect(await (await fetch(branchUrl, { headers })).json()).toEqual({ marker: null });
  expect((await fetch(branchUrl, { method: "POST", headers, body: JSON.stringify({ revision: 0, versionId: "v1" }) })).status).toBe(409);
});
