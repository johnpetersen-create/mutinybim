/**
 * @jest-environment node
 *
 * Hosted native IFC mesh import (#1827):
 * - Generic IFC proxies (`IfcBuildingElementProxy`) with closed, non-box meshes
 *   land as native parts backed by the private model content store with quota
 *   reserved BEFORE any model record lands.
 * - Fresh authorized sessions (owner, editor, viewer) retrieve the exact stored
 *   mesh bytes when reopening the branch or merged Main; unauthorized and
 *   revoked callers are denied.
 * - Quota exhaustion, storage write failures, mid-write access revocation,
 *   unready DB ("off"), and invalid/oversized meshes fail closed with NO broken
 *   native part, NO leaked quota, and a plain refusal message.
 * - Both proposal-branch (`/api/models/:id/ifc-import`) and direct hosted
 *   landing (`models.importLandDeps`) paths are verified.
 */
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readIfcSource } from "@permitzip/bim-ifc";
import {
  decodeMeshFile,
  matchesContentDigest,
  MESH_FILE_KIND,
  MESH_FILE_MAX_BYTES,
  meshFileInfoOf,
  meshFileOf,
  type Actor,
} from "@permitzip/bim-kernel";
import { AgentSession } from "@permitzip/bim-sync";
import { ImportRefusal, landImportOnBranch } from "@permitzip/bim-sync/import-land";
import { proposeProgressSchema, proposeStartedSchema, proposeStateSchema } from "@permitzip/bim-editor/contracts/building-model/ifc-import/contract";
import { decideMergePartFrom, proposeMergeFrom } from "@permitzip/bim-editor/contracts/bim/responsibilities/client";
import WebSocket from "ws";
import { IfcText } from "../../../packages/bim-ifc/__tests__/i9-fixtures";
import { shareByInvitation } from "../__fixtures__/invitation";
import { hostedResponsibilities } from "../client/merges";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import type { WebLinkedReader } from "../src/ifc-proposals";
import { importMeshFiles } from "../src/model-mesh-files";
import { createLocalWebStorage, type WebModels, type WebStorage, type WebStorageContext } from "../src/web-storage";
import { hostedStandIn } from "./hosted-content";

/** Synthetic IFC with one closed, non-box pyramid proxy (and optional second proxy sharing the same shape). */
function pyramidProxyIfc(duplicate = false): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const corners: readonly (readonly [number, number, number])[] = [
    [0, 0, 0], [1000, 0, 0], [1000, 800, 0], [0, 800, 0], [500, 400, 1200],
  ];
  const tris: readonly (readonly [number, number, number])[] = [
    [0, 2, 1], [0, 3, 2], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4],
  ];
  const pointList = t.add("IFCCARTESIANPOINTLIST3D", `(${corners.map(c => `(${c.map(n => `${n}.`).join(",")})`).join(",")}),$`);
  const faceSet = t.add("IFCTRIANGULATEDFACESET", `#${pointList},$,.T.,(${tris.map(tri => `(${tri.map(i => i + 1).join(",")})`).join(",")}),$`);
  const meshBody = t.body([faceSet], "Body", "Tessellation");
  const storey = t.storeys.get("Level 1")!;
  const positions = duplicate ? [[2000, 2000, 0], [5000, 2000, 0]] as const : [[2000, 2000, 0]] as const;
  for (const [i, pos] of positions.entries()) {
    const placement = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3(pos));
    const proxyId = t.add("IFCBUILDINGELEMENTPROXY", `${t.guid()},$,'Freeform Pyramid ${i + 1}',$,$,#${placement},#${meshBody},'P-${i + 1}',$`);
    t.contained.set(storey, [...(t.contained.get(storey) ?? []), proxyId]);
  }
  return t.text();
}

/** Synthetic IFC with two distinct closed non-box meshes (pyramid + tetrahedron) to test batch quota & rollback. */
function twoMeshProxiesIfc(): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const pyramidPts = t.add("IFCCARTESIANPOINTLIST3D", "((0.,0.,0.),(1000.,0.,0.),(1000.,800.,0.),(0.,800.,0.),(500.,400.,1200.)),$");
  const pyramidSet = t.add("IFCTRIANGULATEDFACESET", `#${pyramidPts},$,.T.,((1,3,2),(1,4,3),(1,2,5),(2,3,5),(3,4,5),(4,1,5)),$`);
  const tetraPts = t.add("IFCCARTESIANPOINTLIST3D", "((0.,0.,0.),(900.,0.,0.),(0.,700.,0.),(0.,0.,500.)),$");
  const tetraSet = t.add("IFCTRIANGULATEDFACESET", `#${tetraPts},$,.T.,((1,3,2),(1,2,4),(2,3,4),(3,1,4)),$`);
  const storey = t.storeys.get("Level 1")!;
  for (const [x, tag, set] of [[1000, "P-1", pyramidSet], [4000, "P-2", tetraSet]] as const) {
    const body = t.body([set], "Body", "Tessellation");
    const placement = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([x, 1000, 0]));
    const proxyId = t.add("IFCBUILDINGELEMENTPROXY", `${t.guid()},$,'Shape ${tag}',$,$,#${placement},#${body},'${tag}',$`);
    t.contained.set(storey, [...(t.contained.get(storey) ?? []), proxyId]);
  }
  return t.text();
}

const PYRAMID_BYTES = meshFileOf({
  positions: Float64Array.from([0, 0, 0, 1000, 0, 0, 1000, 800, 0, 0, 800, 0, 500, 400, 1200]),
  indices: Uint32Array.from([0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]),
}).bytes;

const TETRA_BYTES = meshFileOf({
  positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 700, 0, 0, 0, 500]),
  indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
}).bytes;

describe("Hosted native IFC mesh import (#1827)", () => {
  let dataDir = "";
  let origin = "";
  let app: App<WebModels> | null = null;
  let storage!: WebStorage;
  let currentIfc = pyramidProxyIfc();
  const sessions = new Set<AgentSession>();

  let ownerOf: (model: string) => string | null = () => null;
  let mayEdit: (actor: string, model: string) => boolean = () => false;
  const { state, used, open } = hostedStandIn({
    ownerOf: (model) => ownerOf(model),
    mayEdit: (actor, model) => mayEdit(actor, model),
  });

  const accounts = <T,>(read: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
    try { return read(db); } finally { db.close(); }
  };
  const userIdOf = (email: string) => String((accounts((db) => db.prepare("SELECT id FROM users WHERE email = ?").get(email)) as { id: string }).id);
  const postForm = (at: string, form: Record<string, string>, cookie = "") =>
    fetch(origin + at, {
      method: "POST",
      redirect: "manual",
      headers: { origin, cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  const get = (at: string, cookie = "") => fetch(origin + at, cookie ? { headers: { cookie } } : undefined);
  const meshUrl = (modelId: string, digest: string, branchId?: string) =>
    `/api/models/${modelId}/mesh-files/${encodeURIComponent(digest)}${branchId ? `?branch=${encodeURIComponent(branchId)}` : ""}`;

  async function signUp(email: string, name: string): Promise<string> {
    const res = await postForm("/signup", { name, email, password: "correct-horse" });
    expect(res.status).toBe(303);
    return (res.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)![0];
  }

  async function logIn(email: string): Promise<string> {
    const res = await postForm("/login", { email, password: "correct-horse" });
    expect(res.status).toBe(303);
    return (res.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)![0];
  }

  async function makeModel(cookie: string, name: string): Promise<string> {
    const res = await postForm("/models", { name, start: "blank" }, cookie);
    expect(res.status).toBe(303);
    return res.headers.get("location")!.match(/\/m\/([a-z0-9-]+)/)![1]!;
  }

  async function linkIfc(modelId: string, cookie: string, ifcText: string, label = "Proxy Arch"): Promise<{ referenceId: string; versionId: string }> {
    const bytes = Buffer.from(ifcText, "utf8");
    const root = `/api/models/${modelId}/uploads`;
    const started = await (await fetch(`${origin}${root}`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ name: "proxy.ifc", size: bytes.byteLength }),
    })).json() as { id: string; url: string; headers: Record<string, string> };
    const put = await fetch(`${origin}${started.url}`, {
      method: "PUT",
      headers: { cookie, origin, ...started.headers, "content-length": String(bytes.byteLength) },
      body: new Uint8Array(bytes),
    });
    expect(put.status).toBe(201);
    const commit = await fetch(`${origin}${root}/${started.id}/commit`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: "{}",
    });
    expect(commit.status).toBe(200);
    const link = await fetch(`${origin}${root}/ifc`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ action: "link", fileId: started.id, label, discipline: "architecture" }),
    });
    expect(link.status).toBe(200);
    return (await link.json()) as { ok: true; referenceId: string; versionId: string };
  }

  async function pollUntilDone(modelId: string, runId: string, cookie: string) {
    for (let i = 0; i < 400; i++) {
      const res = await fetch(`${origin}/api/models/${modelId}/ifc-import/run/${runId}`, { headers: { cookie, connection: "close" } });
      expect(res.status).toBe(200);
      const body = proposeProgressSchema.parse(await res.json());
      if (body.status !== "converting" && body.status !== "landing") return body;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("Timed out waiting for proposal run");
  }

  async function propose(modelId: string, referenceId: string, cookie: string, name: string) {
    const api = `/api/models/${modelId}/ifc-import`;
    const stateRes = await get(`${api}/state?referenceId=${referenceId}`, cookie);
    expect(stateRes.status).toBe(200);
    const proposalState = proposeStateSchema.parse(await stateRes.json());
    const startRes = await fetch(`${origin}${api}/start`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ referenceId, agreementVersion: proposalState.agreement.version, name }),
    });
    expect(startRes.status).toBe(202);
    const started = proposeStartedSchema.parse(await startRes.json());
    return pollUntilDone(modelId, started.runId, cookie);
  }

  async function preview(modelId: string, referenceId: string, cookie: string) {
    const api = `/api/models/${modelId}/ifc-import`;
    const proposalState = proposeStateSchema.parse(await (await get(`${api}/state?referenceId=${referenceId}`, cookie)).json());
    const res = await fetch(`${origin}${api}/preview`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ referenceId, agreementVersion: proposalState.agreement.version }),
    });
    expect(res.status).toBe(202);
    const started = proposeStartedSchema.parse(await res.json());
    return pollUntilDone(modelId, started.runId, cookie);
  }

  async function quietly<T>(work: () => Promise<T>): Promise<T> {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try { return await work(); } finally { log.mockRestore(); }
  }

  async function startHost({ withContent = true, hostedContent = true }: { withContent?: boolean; hostedContent?: boolean } = {}) {
    const config = (port: number): WebConfig => ({
      port,
      host: "127.0.0.1",
      origin: `http://127.0.0.1:${port}`,
      dataDir,
      modelLimit: 5,
      signupOpen: true,
      providers: [],
      quote: null,
      secure: false,
      scripts: { mode: "off" },
    });
    const reader: WebLinkedReader = ({ read }) => ({
      cancel: () => {},
      result: Promise.resolve(readIfcSource(currentIfc, read)),
    });
    const uploaded = withContent && hostedContent ? open() : null;
    const makeStorage = (context: WebStorageContext): WebStorage => {
      const local = createLocalWebStorage(context);
      const content = !withContent ? undefined : uploaded ? uploaded.content : local.content;
      if (content) {
        local.models.setImportMeshFiles(importMeshFiles({ content, db: context.db, accountQuota: Boolean(uploaded) }));
      } else {
        local.models.setImportMeshFiles(undefined);
      }
      storage = { ...local, ...(content ? { content } : { content: undefined }) };
      return storage;
    };
    const probe = createApp(config(0), { editor: false, linkKeys: null, mailer: null, storage: makeStorage, ifcProposalReader: reader });
    await probe.listen();
    const { port } = probe.server.address() as AddressInfo;
    await probe.close();
    app = createApp(config(port), { editor: false, linkKeys: null, mailer: null, storage: makeStorage, ifcProposalReader: reader });
    await app.listen();
    origin = `http://127.0.0.1:${port}`;
    ownerOf = (model) => accounts((db) => (db.prepare("SELECT owner_id FROM models WHERE id = ?").get(model)?.owner_id as string | undefined) ?? null);
    mayEdit = (actor, model) => accounts((db) => {
      const owned = db.prepare("SELECT 1 FROM models WHERE id = ? AND owner_id = ?").get(model, actor);
      if (owned) return true;
      return Boolean(db.prepare("SELECT 1 FROM model_shares WHERE model_id = ? AND user_id = ? AND role = 'edit'").get(model, actor));
    });
  }

  beforeEach(async () => {
    state.rows = [];
    state.objects.clear();
    state.quota = 50_000;
    state.onWrite = null;
    state.beforeCommit = null;
    state.migrated = true;
    currentIfc = pyramidProxyIfc();
    dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-hosted-mesh-import-"));
  });

  afterEach(async () => {
    for (const s of sessions) s.close();
    sessions.clear();
    await app?.close();
    app = null;
    await rm(dataDir, { recursive: true, force: true });
  });

  test("acceptance: imports a closed non-box IFC proxy with quota accounting, dedupe, authorized reopen, merge, fork, and access denials", async () => {
    await startHost({ hostedContent: true });

    const owner = await signUp("owner@example.com", "Owner");
    const editor = await signUp("editor@example.com", "Editor");
    const viewer = await signUp("viewer@example.com", "Viewer");
    const stranger = await signUp("stranger@example.com", "Stranger");
    const ownerId = userIdOf("owner@example.com");
    const editorId = userIdOf("editor@example.com");
    const modelId = await makeModel(owner, "Hosted Mesh Model");
    await shareByInvitation(origin, dataDir, { owner, recipient: editor, modelId, email: "editor@example.com", role: "edit" });
    await shareByInvitation(origin, dataDir, { owner, recipient: viewer, modelId, email: "viewer@example.com", role: "view" });

    currentIfc = pyramidProxyIfc(true);
    const { referenceId } = await linkIfc(modelId, owner, currentIfc, "Pyramid Arch");

    // Preview predicts conversion without storing files, charging quota, or creating a branch.
    const prev = await preview(modelId, referenceId, editor);
    expect(prev.status).toBe("done");
    expect(prev.branchId).toBeNull();
    expect(prev.report?.converted).toBe(2);
    expect(prev.report?.stayLinked).toBe(0);
    expect(used(ownerId, true)).toBe(0);
    expect(used(ownerId, false)).toBe(0);

    // Editor proposes changes: 2 proxies sharing 1 pyramid mesh -> stored ONCE, charged ONCE to model owner!
    const done = await propose(modelId, referenceId, editor, "Proposal: Pyramid");
    expect(done.status).toBe("done");
    expect(done.branchId).toBeTruthy();
    expect(done.report?.converted).toBe(2);
    expect(done.report?.stayLinked).toBe(0);

    const branchModelId = `${modelId}~${done.branchId}`;
    const branchHead = await app!.models.headFor(modelId, branchModelId);
    expect(branchHead).not.toBeNull();
    const parts = Object.values(branchHead!.elements).filter((el) => el.kind === "part");
    const meshRecords = Object.values(branchHead!.elements).filter((el) => String(el.kind) === MESH_FILE_KIND);
    expect(parts).toHaveLength(2);
    expect(meshRecords).toHaveLength(1);
    const info = meshFileInfoOf(meshRecords[0])!;
    expect(info.vertices).toBe(5);
    expect(info.triangles).toBe(6);

    // Private store & quota accounting: 1 committed row, exact byte count, 0 reserved.
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]).toMatchObject({ user_id: ownerId, model_id: modelId, content_digest: info.digest, committed: true });
    expect(used(ownerId, true)).toBe(PYRAMID_BYTES.byteLength);
    expect(used(ownerId, false)).toBe(0);

    // Re-proposing the same IFC deduplicates and does NOT double-charge quota!
    const second = await propose(modelId, referenceId, owner, "Proposal: Pyramid Again");
    expect(second.status).toBe("done");
    expect(state.rows).toHaveLength(1);
    expect(used(ownerId, true)).toBe(PYRAMID_BYTES.byteLength);

    // Fresh authorized sessions retrieve exact stored mesh bytes on the proposal branch.
    const freshOwner = await logIn("owner@example.com");
    for (const cookie of [freshOwner, editor, viewer]) {
      const got = await get(meshUrl(modelId, info.digest, done.branchId!), cookie);
      expect(got.status).toBe(200);
      const bytes = new Uint8Array(await got.arrayBuffer());
      expect(await matchesContentDigest(bytes, info.digest)).toBe(true);
      const decoded = decodeMeshFile(bytes);
      expect(typeof decoded).toBe("object");
      if (typeof decoded !== "string") {
        expect(decoded.positions.length).toBe(5 * 3);
        expect(decoded.indices.length).toBe(6 * 3);
      }
    }

    // Main does not name the digest yet before merge.
    expect((await get(meshUrl(modelId, info.digest), freshOwner)).status).toBe(404);

    // Unauthorized callers are denied: unauthenticated 401, stranger 404.
    expect((await get(meshUrl(modelId, info.digest, done.branchId!))).status).toBe(401);
    expect((await get(meshUrl(modelId, info.digest, done.branchId!), stranger)).status).toBe(404);

    // Revoking editor's access immediately denies mesh retrieval.
    const unshare = await postForm(`/models/${modelId}/share/${editorId}/delete`, {}, owner);
    expect(unshare.status).toBe(200);
    expect((await get(meshUrl(modelId, info.digest, done.branchId!), editor)).status).toBe(404);

    // Merge the proposal branch into Main -> Main now serves the stored mesh to a fresh session, and fork copies it.
    const ownerActor: Actor = { id: ownerId, kind: "human", name: "Owner" };
    const branchSession = await AgentSession.open({
      modelId: branchModelId,
      actor: ownerActor,
      url: origin.replace(/^http/, "ws") + "/sync",
      token: "session",
      socketFactory(url, handles) {
        const ws = new WebSocket(url, { headers: { cookie: freshOwner, origin } });
        ws.on("open", handles.onOpen);
        ws.on("message", (data) => handles.onMessage(data.toString()));
        ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
        ws.on("error", (error) => handles.onClose(error.message));
        return ws;
      },
    });
    sessions.add(branchSession);
    const previewMerge = await branchSession.mergeRequest({ type: "merge_preview" });
    if (previewMerge.type !== "merge_preview_result") throw new Error(JSON.stringify(previewMerge));
    const reviewPort = hostedResponsibilities(modelId, ownerId, (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("origin", origin);
      headers.set("cookie", freshOwner);
      return fetch(new URL(String(url), origin), { ...init, headers });
    });
    const { id: proposalId } = await proposeMergeFrom(reviewPort, modelId, previewMerge.preview);
    for (const part of previewMerge.preview.parts) {
      await decideMergePartFrom(reviewPort, modelId, proposalId, {
        responsibilityId: part.responsibilityIds?.[0] ?? null,
        branchHead: previewMerge.preview.branchHead,
        deltaDigest: part.deltaDigest,
        decision: "approved",
      });
    }
    const applied = await branchSession.mergeRequest({ type: "merge_apply", proposalId });
    expect(applied).toMatchObject({ type: "merge_apply_result", allLanded: true });

    // Fresh authorized session now retrieves the mesh on Main (no ?branch query).
    const onMain = await get(meshUrl(modelId, info.digest), await logIn("owner@example.com"));
    expect(onMain.status).toBe(200);
    expect(await matchesContentDigest(new Uint8Array(await onMain.arrayBuffer()), info.digest)).toBe(true);

    // Forking Main copies the mesh file to the independent copy and counts quota for it.
    const forkPage = await (await get(`/models/${modelId}/fork`, freshOwner)).text();
    const forkRes = await postForm(`/models/${modelId}/fork`, {
      creation_key: forkPage.match(/name="creation_key" value="([^"]+)"/)![1]!,
      source_revision: forkPage.match(/name="source_revision" value="([^"]+)"/)![1]!,
      name: "Forked Mesh Copy",
    }, freshOwner);
    expect(forkRes.status).toBe(303);
    const forkId = forkRes.headers.get("location")!.match(/\/m\/([a-z0-9-]+)/)![1]!;
    expect((await get(meshUrl(forkId, info.digest), freshOwner)).status).toBe(200);
    expect(used(ownerId, true)).toBe(2 * PYRAMID_BYTES.byteLength);
  }, 120_000);

  test("fail-closed on quota exhaustion: leaves no broken native part, closes branch, and leaks zero quota", async () => {
    await startHost({ hostedContent: true });
    const owner = await signUp("quota-owner@example.com", "Quota Owner");
    const ownerId = userIdOf("quota-owner@example.com");
    const modelId = await makeModel(owner, "Quota Model");

    // Two distinct closed meshes: enough room for the first, NOT enough for both!
    currentIfc = twoMeshProxiesIfc();
    const { referenceId } = await linkIfc(modelId, owner, currentIfc, "Two Shapes");
    state.quota = PYRAMID_BYTES.byteLength + TETRA_BYTES.byteLength - 1;
    const mainBefore = await app!.models.head(modelId);

    const failed = await quietly(() => propose(modelId, referenceId, owner, "Quota Fail"));
    expect(failed.status).toBe("failed");
    expect(failed.branchId).toBeNull();
    expect(failed.error).toMatch(/isn't enough storage left/i);

    // Zero broken native parts in Main or any branch, zero open branches, zero leaked quota!
    expect((await app!.models.head(modelId)).revision).toBe(mainBefore.revision);
    const branches = await (await (app!.models as unknown as { host(id: string): Promise<{ registry: { list(id: string): Promise<readonly { state: string; modelId: string }[]> } }> }).host(modelId)).registry.list(modelId);
    expect(branches.every((b) => b.state === "closed")).toBe(true);
    for (const b of branches) {
      const head = await app!.models.headFor(modelId, b.modelId);
      const parts = Object.values(head?.elements ?? {}).filter((el) => el.kind === "part" || String(el.kind) === MESH_FILE_KIND);
      expect(parts).toHaveLength(0);
    }
    expect(state.rows).toHaveLength(0);
    expect(used(ownerId, true)).toBe(0);
    expect(used(ownerId, false)).toBe(0);

    // Once quota is raised to exact combined bytes, the import succeeds cleanly.
    state.quota = PYRAMID_BYTES.byteLength + TETRA_BYTES.byteLength;
    const ok = await propose(modelId, referenceId, owner, "Quota Succeeds");
    expect(ok.status).toBe("done");
    expect(ok.report?.converted).toBe(2);
    expect(used(ownerId, true)).toBe(PYRAMID_BYTES.byteLength + TETRA_BYTES.byteLength);
  }, 120_000);

  test("fail-closed on mesh store write failure, corrupted read-back, and mid-write access revocation", async () => {
    await startHost({ hostedContent: true });

    const owner = await signUp("store-owner@example.com", "Store Owner");
    const editor = await signUp("store-editor@example.com", "Store Editor");
    const ownerId = userIdOf("store-owner@example.com");
    const editorId = userIdOf("store-editor@example.com");
    const modelId = await makeModel(owner, "Store Fail Model");
    await shareByInvitation(origin, dataDir, { owner, recipient: editor, modelId, email: "store-editor@example.com", role: "edit" });

    currentIfc = twoMeshProxiesIfc();
    const { referenceId } = await linkIfc(modelId, owner, currentIfc, "Two Shapes");

    // 1. Write failure on the 2nd mesh file: rolls back both reservations, lands zero parts, explains cleanly.
    let writes = 0;
    state.onWrite = (bytes) => (++writes === 2 ? null : bytes);
    const writeFail = await quietly(() => propose(modelId, referenceId, owner, "Write Failure"));
    expect(writeFail.status).toBe("failed");
    expect(writeFail.branchId).toBeNull();
    expect(writeFail.error).toMatch(/couldn't be stored/i);
    expect(state.rows).toHaveLength(0);
    expect(used(ownerId, true)).toBe(0);
    expect(used(ownerId, false)).toBe(0);

    // 2. Corrupted bytes written (read-back digest mismatch): fails closed, zero rows/quota left.
    state.onWrite = (bytes) => {
      const bad = Uint8Array.from(bytes);
      bad[20]! ^= 0xff;
      return bad;
    };
    const corruptFail = await quietly(() => propose(modelId, referenceId, owner, "Corrupt Failure"));
    expect(corruptFail.status).toBe("failed");
    expect(corruptFail.branchId).toBeNull();
    expect(corruptFail.error).toMatch(/couldn't be stored/i);
    expect(state.rows).toHaveLength(0);
    expect(used(ownerId, true)).toBe(0);

    // 3. Unready database ("off"): fails closed with plain message, zero rows/quota left.
    state.onWrite = null;
    state.migrated = false;
    const offFail = await quietly(() => propose(modelId, referenceId, owner, "DB Off Failure"));
    expect(offFail.status).toBe("failed");
    expect(offFail.branchId).toBeNull();
    expect(offFail.error).toMatch(/can't store imported 3D shapes yet/i);
    expect(state.rows).toHaveLength(0);
    state.migrated = true;

    // 4. Mid-write access revocation: editor loses access while mesh 2 is writing -> fails closed & rolls back!
    writes = 0;
    state.onWrite = async (bytes) => {
      if (++writes === 2) {
        const res = await postForm(`/models/${modelId}/share/${editorId}/delete`, {}, owner);
        expect(res.status).toBe(200);
      }
      return bytes;
    };
    await quietly(async () => {
      const api = `/api/models/${modelId}/ifc-import`;
      const proposalState = proposeStateSchema.parse(await (await get(`${api}/state?referenceId=${referenceId}`, editor)).json());
      const startRes = await fetch(`${origin}${api}/start`, {
        method: "POST",
        headers: { cookie: editor, origin, "content-type": "application/json" },
        body: JSON.stringify({ referenceId, agreementVersion: proposalState.agreement.version, name: "Revoked Mid-Write" }),
      });
      expect(startRes.status).toBe(202);
      const started = proposeStartedSchema.parse(await startRes.json());
      for (let i = 0; i < 100 && writes < 2; i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 200));
      // Revoked editor can no longer even poll the model's proposal route (404).
      expect((await get(`${api}/run/${started.runId}`, editor)).status).toBe(404);
    });
    const hostBranches = await (await (app!.models as unknown as { host(id: string): Promise<{ registry: { list(id: string): Promise<readonly { state: string; modelId: string }[]> } }> }).host(modelId)).registry.list(modelId);
    expect(hostBranches.every((b) => b.state === "closed")).toBe(true);
    for (const b of hostBranches) {
      const head = await app!.models.headFor(modelId, b.modelId);
      const parts = Object.values(head?.elements ?? {}).filter((el) => el.kind === "part" || String(el.kind) === MESH_FILE_KIND);
      expect(parts).toHaveLength(0);
    }
    expect(state.rows).toHaveLength(0);
    expect(used(ownerId, true)).toBe(0);
    expect(used(ownerId, false)).toBe(0);
  }, 120_000);

  test("direct hosted import (models.importLandDeps): reserves quota before landing records and validates mesh payloads", async () => {
    await startHost({ hostedContent: true });
    const owner = await signUp("direct-owner@example.com", "Direct Owner");
    const ownerId = userIdOf("direct-owner@example.com");
    const modelId = await makeModel(owner, "Direct Import Model");

    const meshHook = importMeshFiles({ content: storage.content!, db: app!.db, accountQuota: true });
    // Validation rejects oversized, invalid, and digest-mismatched payloads BEFORE touching quota/storage.
    const actor: Actor = { id: ownerId, kind: "human", name: "Direct Owner" };
    await expect(meshHook.putAll!(new Map([["sha384:" + "0".repeat(96), new Uint8Array(MESH_FILE_MAX_BYTES + 1)]]), modelId, actor))
      .rejects.toThrow(ImportRefusal);
    await expect(meshHook.putAll!(new Map([["sha384:" + "0".repeat(96), new TextEncoder().encode("not a mesh")]]), modelId, actor))
      .rejects.toThrow(ImportRefusal);
    const pyramid = meshFileOf({
      positions: Float64Array.from([0, 0, 0, 1000, 0, 0, 1000, 800, 0, 0, 800, 0, 500, 400, 1200]),
      indices: Uint32Array.from([0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]),
    });
    await expect(meshHook.putAll!(new Map([[pyramid.info.digest, TETRA_BYTES]]), modelId, actor))
      .rejects.toThrow(/its digest names/);
    expect(state.rows).toHaveLength(0);

    // Wire hosted content onto models.importLandDeps directly and observe exact order: quota/store BEFORE submit!
    const localModels = storage.models as unknown as {
      setImportMeshFiles(h: typeof meshHook): void;
      importLandDeps(id: string): ReturnType<NonNullable<WebModels["importLandDeps"]>>;
    };
    localModels.setImportMeshFiles(meshHook);
    const baseDeps = localModels.importLandDeps(modelId);
    const events: string[] = [];
    const watchedDeps = {
      ...baseDeps,
      meshFiles: {
        ...baseDeps.meshFiles!,
        putAll: async (files: ReadonlyMap<string, Uint8Array>, mId: string, a: Actor) => {
          events.push("store_meshes");
          await baseDeps.meshFiles!.putAll!(files, mId, a);
        },
      },
      openBranch: async (branchModelId: string) => {
        const seq = await baseDeps.openBranch(branchModelId);
        return {
          ...seq,
          head: seq.head.bind(seq),
          submit: (...args: Parameters<typeof seq.submit>) => {
            events.push("submit");
            return seq.submit(...args);
          },
        };
      },
    };

    const source = readIfcSource(pyramidProxyIfc(), { sourceId: "direct-v1", label: "Direct Arch", disciplines: ["architecture"] });
    const main = await app!.models.head(modelId);
    const landed = await landImportOnBranch(watchedDeps, {
      main, source, referenceId: "ref-direct", sourceKey: "direct", branchName: "Direct Branch", actor,
    });
    expect(landed.status).toBe("done");
    expect(events[0]).toBe("store_meshes");
    expect(events.slice(1).every((e) => e === "submit")).toBe(true);
    expect(used(ownerId, true)).toBe(PYRAMID_BYTES.byteLength);

    // Quota exhaustion on direct import submits 0 chunks and closes branch cleanly.
    state.quota = used(ownerId, true) + TETRA_BYTES.byteLength - 1;
    const events2: string[] = [];
    const twoSource = readIfcSource(twoMeshProxiesIfc(), { sourceId: "direct-v2", label: "Direct Arch 2", disciplines: ["architecture"] });
    await expect(landImportOnBranch({
      ...baseDeps,
      openBranch: async (branchModelId: string) => {
        const seq = await baseDeps.openBranch(branchModelId);
        return {
          ...seq,
          head: seq.head.bind(seq),
          submit: (...args: Parameters<typeof seq.submit>) => {
            events2.push("submit");
            return seq.submit(...args);
          },
        };
      },
    }, {
      main, source: twoSource, referenceId: "ref-direct-2", sourceKey: "direct2", branchName: "Direct Quota Fail", actor,
    })).rejects.toThrow(/isn't enough storage left/i);
    expect(events2).toHaveLength(0);
    expect(used(ownerId, true)).toBe(PYRAMID_BYTES.byteLength);
  }, 120_000);

  test("host without storage.content omits meshFiles so closed proxies stay linked instead of landing broken parts", async () => {
    await startHost({ withContent: false, hostedContent: false });
    const owner = await signUp("nocontent@example.com", "No Content");
    const modelId = await makeModel(owner, "No Content Model");
    currentIfc = pyramidProxyIfc();
    const { referenceId } = await linkIfc(modelId, owner, currentIfc, "No Content Arch");

    const prev = await preview(modelId, referenceId, owner);
    expect(prev.status).toBe("done");
    expect(prev.report?.converted).toBe(0);
    expect(prev.report?.stayLinked).toBe(1);

    const done = await propose(modelId, referenceId, owner, "No Content Proposal");
    expect(done.status).toBe("failed");
    expect(done.branchId).toBeNull();
    expect(done.report?.converted).toBe(0);
    expect(done.report?.stayLinked).toBe(1);
  }, 120_000);
});
