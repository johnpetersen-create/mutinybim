/**
 * @jest-environment node
 *
 * Propose changes from a linked IFC model in the web app (#2663 slice 2):
 * - Works on BOTH default disk storage and managed storage.
 * - Runs the IFC reader in a separate child process and lands converted elements
 *   on a new branch via `landImportOnBranch`; Main never changes directly.
 * - Enforces branch-creation authorization (owner/editor allowed; viewer refused;
 *   stranger 404; unauthenticated 401; bearer refused; per-user run ownership;
 *   mid-proposal revocation & linked-model mutation guards).
 * - Converts eligible generic closed-mesh proxies when model mesh storage is
 *   configured (#1827), while leaving unconvertible meshes on the linked model
 *   and reporting them clearly in the proposal summary.
 */
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { readIfcSource } from "@permitzip/bim-ifc";
import { decodeMeshFile, MESH_FILE_KIND, meshFileInfoOf, type ImportSource } from "@permitzip/bim-kernel";
import { AgentSession } from "@permitzip/bim-sync";
import { WebSocket } from "ws";
import { IfcText } from "../../../packages/bim-ifc/__tests__/i9-fixtures";
import { proposeProgressSchema, proposeStartedSchema, proposeStateSchema } from "@permitzip/bim-editor/contracts/building-model/ifc-import/contract";
import { shareByInvitation } from "../__fixtures__/invitation";
import { base, dataDir, get, makeModel, signUp, start, stop, useModelFilesHost, userId } from "../__fixtures__/model-files";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { webRest } from "../src/db-supabase";
import { WebReadFailed, type WebLinkedReader } from "../src/ifc-proposals";
import { ifcReferences } from "../src/ifc-references";
import { managedFiles } from "../src/managed-files";
import { prepareStarterTemplates } from "../src/models";
import type { Fetch } from "../src/oauth";
import { createUploads } from "../src/uploads";
import { createLocalWebStorage, type WebStorageContext } from "../src/web-storage";

useModelFilesHost();
beforeAll(() => { prepareStarterTemplates(); });

const STUDIO_IFC_PATH = new URL("../../../scripts/bim/studio.ifc", import.meta.url);

async function uploadAndLinkDiskIfc(origin: string, modelId: string, cookie: string, bytes: Buffer, label = "Studio Arch") {
  const root = `/api/models/${modelId}/uploads`;
  const started = await (await fetch(`${origin}${root}`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ name: "studio.ifc", size: bytes.byteLength }),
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

async function pollUntilDone(origin: string, modelId: string, runId: string, cookie: string) {
  for (let i = 0; i < 600; i++) {
    // Don't reuse a socket whose idle timer may expire while a worker is busy.
    const res = await fetch(`${origin}/api/models/${modelId}/ifc-import/run/${runId}`, { headers: { cookie, connection: "close" } });
    expect(res.status).toBe(200);
    const body = proposeProgressSchema.parse(await res.json());
    if (body.status !== "converting" && body.status !== "landing") return body;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error("Timed out waiting for proposal run to finish");
}

async function startWithReader(reader: WebLinkedReader): Promise<{ app: App; origin: string }> {
  const config = (port: number): WebConfig => ({
    port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false,
  });
  const storage = (context: WebStorageContext) => createLocalWebStorage(context);
  const probe = createApp(config(0), { editor: false, storage });
  await probe.listen();
  const port = (probe.server.address() as AddressInfo).port;
  await probe.close();
  const app = createApp(config(port), { editor: false, storage, ifcProposalReader: reader });
  await app.listen();
  return { app, origin: `http://127.0.0.1:${port}` };
}

describe("Propose changes in the web app", () => {
  test("previews and proposes changes from a disk-linked IFC via real child process onto a new branch, leaving Main unchanged", async () => {
    const app = await start();
    const owner = await signUp("owner@example.com", "Owner");
    const editor = await signUp("editor@example.com", "Editor");
    const viewer = await signUp("viewer@example.com", "Viewer");
    const stranger = await signUp("stranger@example.com", "Stranger");
    const modelId = await makeModel(owner, "Proposal Disk Model");
    await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: "editor@example.com", role: "edit" });
    await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "viewer@example.com", role: "view" });

    const bytes = await readFile(STUDIO_IFC_PATH);
    const { referenceId } = await uploadAndLinkDiskIfc(base, modelId, owner, bytes, "Studio Arch");
    const mainBefore = await app.models.head(modelId);

    const api = `/api/models/${modelId}/ifc-import`;

    // Auth checks: unauthenticated 401, bearer 403, stranger 404.
    expect((await get(`${api}/state?referenceId=${referenceId}`)).status).toBe(401);
    expect((await fetch(`${base}${api}/state?referenceId=${referenceId}`, { headers: { authorization: "Bearer fake-token" } })).status).toBe(403);
    expect((await get(`${api}/state?referenceId=${referenceId}`, stranger)).status).toBe(404);

    // Viewer gets blocked state on GET /state and 403 on POST /preview and POST /start.
    const viewerStateRes = await get(`${api}/state?referenceId=${referenceId}`, viewer);
    expect(viewerStateRes.status).toBe(200);
    const viewerState = proposeStateSchema.parse(await viewerStateRes.json());
    expect(viewerState.blocked).toMatch(/view this model/i);

    const viewerPreview = await fetch(`${base}${api}/preview`, {
      method: "POST",
      headers: { cookie: viewer, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ referenceId, agreementVersion: viewerState.agreement.version }),
    });
    expect(viewerPreview.status).toBe(403);

    const viewerStart = await fetch(`${base}${api}/start`, {
      method: "POST",
      headers: { cookie: viewer, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ referenceId, agreementVersion: viewerState.agreement.version, name: "Viewer branch" }),
    });
    expect(viewerStart.status).toBe(403);

    // CSRF protection: POST without matching Origin is refused (403).
    const badOrigin = await fetch(`${base}${api}/start`, {
      method: "POST",
      headers: { cookie: owner, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ referenceId, agreementVersion: "x", name: "Evil" }),
    });
    expect(badOrigin.status).toBe(403);

    // Editor can read state (blocked: null), preview without creating any branch, and start a real proposal.
    const editorStateRes = await get(`${api}/state?referenceId=${referenceId}`, editor);
    expect(editorStateRes.status).toBe(200);
    const editorState = proposeStateSchema.parse(await editorStateRes.json());
    expect(editorState.blocked).toBeNull();
    expect(editorState.defaultName).toBe("Proposal: Studio Arch");

    // Preview runs real child process `linked-read.ts` + `previewImport`, creates NO branch.
    const previewRes = await fetch(`${base}${api}/preview`, {
      method: "POST",
      headers: { cookie: editor, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ referenceId, agreementVersion: editorState.agreement.version }),
    });
    expect(previewRes.status).toBe(202);
    const previewStarted = proposeStartedSchema.parse(await previewRes.json());

    // Another user (owner) cannot inspect or stop editor's run.
    expect((await get(`${api}/run/${previewStarted.runId}`, owner)).status).toBe(404);
    const ownerStop = await fetch(`${base}${api}/stop`, {
      method: "POST",
      headers: { cookie: owner, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ runId: previewStarted.runId }),
    });
    expect(ownerStop.status).toBe(404);

    const previewDone = await pollUntilDone(base, modelId, previewStarted.runId, editor);
    expect(previewDone.status).toBe("done");
    expect(previewDone.branchId).toBeNull();
    expect(previewDone.report?.converted).toBeGreaterThan(0);

    // Main is untouched and no branch was created during preview.
    expect((await app.models.head(modelId)).revision).toBe(mainBefore.revision);
    expect((await (await app.models.host(modelId)).registry.list(modelId))).toHaveLength(0);

    // Start proposal (reusing preview's read!) -> lands on a new branch via landImportOnBranch.
    const startRes = await fetch(`${base}${api}/start`, {
      method: "POST",
      headers: { cookie: editor, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ referenceId, agreementVersion: editorState.agreement.version, name: "Proposal: Studio Arch" }),
    });
    expect(startRes.status).toBe(202);
    const started = proposeStartedSchema.parse(await startRes.json());
    const done = await pollUntilDone(base, modelId, started.runId, editor);
    expect(done.status).toBe("done");
    expect(done.branchId).toBeTruthy();
    expect(done.landed).toBeGreaterThan(0);
    expect(done.report?.converted).toBeGreaterThan(0);

    // Main NEVER changed directly!
    const mainAfter = await app.models.head(modelId);
    expect(mainAfter.revision).toBe(mainBefore.revision);
    expect(Object.keys(mainAfter.elements)).toEqual(Object.keys(mainBefore.elements));

    // New branch holds the converted native elements!
    const branchHead = await app.models.headFor(modelId, `${modelId}~${done.branchId}`);
    expect(branchHead).not.toBeNull();
    expect(Object.keys(branchHead!.elements).length).toBeGreaterThan(Object.keys(mainBefore.elements).length);

    // Starting a second proposal with the SAME branch name disambiguates instead of failing.
    const secondRes = await fetch(`${base}${api}/start`, {
      method: "POST",
      headers: { cookie: editor, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ referenceId, agreementVersion: editorState.agreement.version, name: "Proposal: Studio Arch" }),
    });
    expect(secondRes.status).toBe(202);
    const secondStarted = proposeStartedSchema.parse(await secondRes.json());
    const secondDone = await pollUntilDone(base, modelId, secondStarted.runId, editor);
    expect(secondDone.status).toBe("done");
    expect(secondDone.branchId).toBeTruthy();
    expect(secondDone.branchId).not.toBe(done.branchId);

    // The person who made it takes the whole conversion back in one step, over the page's own connection.
    const first = secondDone.report!.firstSave!;
    expect(first.modelId).toBe(`${modelId}~${secondDone.branchId}`);
    const imported = async () => Object.keys((await app.models.headFor(modelId, first.modelId))!.elements).filter(id => id.startsWith("imp.")).length;
    expect(await imported()).toBeGreaterThan(0);
    const page = await AgentSession.open({
      url: `${base.replace(/^http/, "ws")}/sync`, token: "session", modelId: first.modelId, timeoutMs: 8000,
      actor: { id: userId("editor@example.com"), kind: "human", name: "Editor" },
      socketFactory: (url, handles) => {
        const ws = new WebSocket(url, { headers: { cookie: editor } });
        ws.on("open", handles.onOpen);
        ws.on("message", data => handles.onMessage(data.toString()));
        ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
        ws.on("error", error => handles.onClose(error.message));
        return ws;
      },
    });
    try {
      expect(await page.edit({ type: "undo", revision: first.revision, wholeImport: true }, { idempotencyKey: "undo-conversion" })).toMatchObject({ status: "saved" });
    } finally {
      page.close();
    }
    expect(await imported()).toBe(0);
    expect((await app.models.head(modelId)).revision).toBe(mainBefore.revision);
  }, 120_000);

  test("proposes changes from a managed-storage linked IFC onto a new branch without touching Main", async () => {
    const id = "00000000-0000-4000-8000-000000000011";
    const versionId = "00000000-0000-4000-8000-000000000012";
    const fileId = "00000000-0000-4000-8000-000000000013";
    const bytes = await readFile(STUDIO_IFC_PATH);
    const reference = {
      id, label: "Managed Studio", disciplines: ["architecture"], contributor: null, currentVersionId: versionId,
      adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
      versions: [{ id: versionId, fileId, number: 1, bytes: bytes.byteLength, fragBytes: 8, originalFileName: "studio.ifc",
        createdAt: "2026-01-01T00:00:00.000Z", suppliedBy: { name: "Test", organization: null } }],
    };
    let modelId = "";
    const fetchImpl: Fetch = async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/rpc/web_upload_usage")) return Response.json({ quota: 10_000_000, used: bytes.byteLength, reserved: 0, categories: { ifc: bytes.byteLength } });
      if (url.pathname.endsWith(`/uploads/${fileId}/0`)) return new Response(new Uint8Array(bytes));
      if (url.searchParams.get("model_id") !== "eq." + modelId) return Response.json([]);
      if (url.pathname.endsWith("/web_ifc_references")) return Response.json([{ revision: 1, data: reference }]);
      if (url.pathname.endsWith("/storage_uploads") && url.searchParams.get("committed") === "is.true" && url.searchParams.get("id") === "eq." + fileId) {
        return Response.json([{ id: fileId, model_id: modelId, size_bytes: bytes.byteLength, name: "studio.ifc", category: "ifc", committed: true, storage_backend_id: "test" }]);
      }
      return Response.json([]);
    };
    const cfg = { url: "https://example.test", secretKey: "test", fetchImpl };
    const db = webRest(cfg), managed = managedFiles(cfg);
    const uploads = createUploads(db, { id: "test", managed });
    const app = await start(undefined, { uploads, ifc: ifcReferences(db, uploads, managed) });
    const owner = await signUp("managed@example.com", "Managed Owner");
    modelId = await makeModel(owner, "Managed Proposal Model");
    const mainBefore = await app.models.head(modelId);

    const api = `/api/models/${modelId}/ifc-import`;
    const state = proposeStateSchema.parse(await (await get(`${api}/state?referenceId=${id}`, owner)).json());
    expect(state.blocked).toBeNull();
    const started = proposeStartedSchema.parse(await (await fetch(`${base}${api}/start`, {
      method: "POST",
      headers: { cookie: owner, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ referenceId: id, agreementVersion: state.agreement.version, name: "Managed Proposal" }),
    })).json());
    const done = await pollUntilDone(base, modelId, started.runId, owner);
    expect(done.status).toBe("done");
    expect(done.branchId).toBeTruthy();
    expect(done.landed).toBeGreaterThan(0);
    expect((await app.models.head(modelId)).revision).toBe(mainBefore.revision);
    const branchHead = await app.models.headFor(modelId, `${modelId}~${done.branchId}`);
    expect(Object.keys(branchHead!.elements).length).toBeGreaterThan(Object.keys(mainBefore.elements).length);
  }, 120_000);

  test("converts eligible closed-mesh proxies and leaves unconvertible open meshes linked with a clear report", async () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.wall("Level 1", "Partition W1", [0, 0], 4000, 150, 3000);
    // A closed pyramid proxy whose shape is a free-form mesh: converts with hosted mesh storage (#1827).
    const corners: readonly (readonly [number, number, number])[] = [[0, 0, 0], [1000, 0, 0], [1000, 800, 0], [0, 800, 0], [500, 400, 1200]];
    const tris: readonly (readonly [number, number, number])[] = [[0, 2, 1], [0, 3, 2], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]];
    const pointList = t.add("IFCCARTESIANPOINTLIST3D", `(${corners.map(c => `(${c.map(n => `${n}.`).join(",")})`).join(",")}),$`);
    const faceSet = t.add("IFCTRIANGULATEDFACESET", `#${pointList},$,.T.,(${tris.map(tri => `(${tri.map(i => i + 1).join(",")})`).join(",")}),$`);
    const meshBody = t.body([faceSet], "Body", "Tessellation");
    const placementId = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([2000, 2000, 0]));
    const proxyId = t.add("IFCBUILDINGELEMENTPROXY", `${t.guid()},$,'Freeform Pyramid',$,$,#${placementId},#${meshBody},'P-1',$`);
    // An open two-triangle shell is not one closed solid, so it must stay linked and explain why.
    const openFaceSet = t.add("IFCTRIANGULATEDFACESET", `#${pointList},$,.F.,((1,2,5),(2,3,5)),$`);
    const openBody = t.body([openFaceSet], "Body", "Tessellation");
    const openPlacement = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([5000, 2000, 0]));
    const openProxyId = t.add("IFCBUILDINGELEMENTPROXY", `${t.guid()},$,'Open Shell',$,$,#${openPlacement},#${openBody},'P-2',$`);
    const storey = t.storeys.get("Level 1")!;
    t.contained.set(storey, [...(t.contained.get(storey) ?? []), proxyId, openProxyId]);
    const meshAndWallIfc = t.text();

    const meshAndWallReader: WebLinkedReader = ({ read }) => ({
      cancel: () => {},
      result: Promise.resolve(readIfcSource(meshAndWallIfc, read)),
    });

    await stop();
    const { app, origin } = await startWithReader(meshAndWallReader);
    try {
      const signUpRes = await fetch(`${origin}/signup`, {
        method: "POST", redirect: "manual",
        headers: { origin, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name: "Mesh Owner", email: "mesh@example.com", password: "correct-horse" }).toString(),
      });
      const cookie = (signUpRes.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)![0];
      const modelRes = await fetch(`${origin}/models`, {
        method: "POST", redirect: "manual",
        headers: { origin, cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name: "Mesh Model", start: "blank" }).toString(),
      });
      const modelId = modelRes.headers.get("location")!.match(/\/m\/([a-z0-9-]+)/)![1]!;
      const bytes = await readFile(STUDIO_IFC_PATH);
      const { referenceId } = await uploadAndLinkDiskIfc(origin, modelId, cookie, bytes, "Mixed Arch");
      const mainBefore = await app.models.head(modelId);

      const api = `/api/models/${modelId}/ifc-import`;
      const state = proposeStateSchema.parse(await (await fetch(`${origin}${api}/state?referenceId=${referenceId}`, { headers: { cookie } })).json());
      const started = proposeStartedSchema.parse(await (await fetch(`${origin}${api}/start`, {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify({ referenceId, agreementVersion: state.agreement.version, name: "Mixed Proposal" }),
      })).json());
      const done = await pollUntilDone(origin, modelId, started.runId, cookie);
      expect(done.status).toBe("done");
      expect(done.branchId).toBeTruthy();
      expect(done.report).not.toBeNull();
      expect(done.report!.converted).toBe(2);
      expect(done.report!.stayLinked).toBe(1);
      const linkedLines = done.report!.classes.flatMap(c => c.linked);
      expect(linkedLines.length).toBeGreaterThan(0);
      expect(linkedLines.some(l => /closed solid|mesh/i.test(l.reason))).toBe(true);
      expect((await app.models.head(modelId)).revision).toBe(mainBefore.revision);

      // The closed pyramid landed as a native part + mesh_file record, and its bytes are served to the owner.
      const branchHead = await app.models.headFor(modelId, `${modelId}~${done.branchId}`);
      const meshRecords = Object.values(branchHead!.elements).filter(el => String(el.kind) === MESH_FILE_KIND);
      expect(meshRecords).toHaveLength(1);
      const digest = meshFileInfoOf(meshRecords[0])!.digest;
      const got = await fetch(`${origin}/api/models/${modelId}/mesh-files/${encodeURIComponent(digest)}?branch=${done.branchId}`, { headers: { cookie } });
      expect(got.status).toBe(200);
      const decoded = decodeMeshFile(new Uint8Array(await got.arrayBuffer()));
      expect(typeof decoded).toBe("object");
      if (typeof decoded !== "string") {
        expect(decoded.positions.length).toBe(5 * 3);
        expect(decoded.indices.length).toBe(6 * 3);
      }
    } finally {
      await app.close();
    }
  }, 120_000);

  test("enforces concurrency, stop cancellation, and mid-proposal access revocation", async () => {
    const calls: Array<{ release(source?: ImportSource): void; cancelled: boolean }> = [];
    const heldReader: WebLinkedReader = () => {
      let release!: (source?: ImportSource) => void;
      let rejectFn!: (err: Error) => void;
      const result = new Promise<ImportSource>((res, rej) => {
        release = (src) => src ? res(src) : rej(new WebReadFailed("Unreadable"));
        rejectFn = rej;
      });
      const call = { release, cancelled: false };
      calls.push(call);
      return { result, cancel: () => { call.cancelled = true; rejectFn(new WebReadFailed("Stopped.")); } };
    };

    await stop();
    const { app, origin } = await startWithReader(heldReader);
    try {
      const signUpAt = async (email: string, name: string) => {
        const res = await fetch(`${origin}/signup`, {
          method: "POST", redirect: "manual",
          headers: { origin, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ name, email, password: "correct-horse" }).toString(),
        });
        return (res.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)![0];
      };
      const owner = await signUpAt("o2@example.com", "Owner 2");
      const editor = await signUpAt("e2@example.com", "Editor 2");
      const modelRes = await fetch(`${origin}/models`, {
        method: "POST", redirect: "manual",
        headers: { origin, cookie: owner, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name: "Revoke Model", start: "blank" }).toString(),
      });
      const modelId = modelRes.headers.get("location")!.match(/\/m\/([a-z0-9-]+)/)![1]!;
      await shareByInvitation(origin, dataDir, { owner, recipient: editor, modelId, email: "e2@example.com", role: "edit" });
      const bytes = await readFile(STUDIO_IFC_PATH);
      const { referenceId, versionId } = await uploadAndLinkDiskIfc(origin, modelId, owner, bytes, "Held Arch");
      const api = `/api/models/${modelId}/ifc-import`;

      const state = proposeStateSchema.parse(await (await fetch(`${origin}${api}/state?referenceId=${referenceId}`, { headers: { cookie: editor } })).json());
      const started = proposeStartedSchema.parse(await (await fetch(`${origin}${api}/start`, {
        method: "POST",
        headers: { cookie: editor, origin, "content-type": "application/json" },
        body: JSON.stringify({ referenceId, agreementVersion: state.agreement.version, name: "Held Proposal" }),
      })).json());

      // Wait until the held reader is invoked.
      for (let i = 0; i < 100 && calls.length < 1; i++) await new Promise(r => setTimeout(r, 20));
      expect(calls).toHaveLength(1);

      // A second concurrent proposal is refused with 409.
      const busy = await fetch(`${origin}${api}/start`, {
        method: "POST",
        headers: { cookie: editor, origin, "content-type": "application/json" },
        body: JSON.stringify({ referenceId, agreementVersion: state.agreement.version, name: "Second Proposal" }),
      });
      expect(busy.status).toBe(409);

      // Stopping cancels the reader cleanly.
      const stopped = await fetch(`${origin}${api}/stop`, {
        method: "POST",
        headers: { cookie: editor, origin, "content-type": "application/json" },
        body: JSON.stringify({ runId: started.runId }),
      });
      expect(stopped.status).toBe(200);
      const cancelledProgress = await pollUntilDone(origin, modelId, started.runId, editor);
      expect(cancelledProgress.status).toBe("cancelled");
      expect(calls[0]!.cancelled).toBe(true);

      // Start another proposal, then revoke editor's edit share while reader is running!
      const started2 = proposeStartedSchema.parse(await (await fetch(`${origin}${api}/start`, {
        method: "POST",
        headers: { cookie: editor, origin, "content-type": "application/json" },
        body: JSON.stringify({ referenceId, agreementVersion: state.agreement.version, name: "Revoked Proposal" }),
      })).json());
      expect(started2.runId).toBeTruthy();
      for (let i = 0; i < 100 && calls.length < 2; i++) await new Promise(r => setTimeout(r, 20));
      expect(calls).toHaveLength(2);

      const unshareRes = await fetch(`${origin}/models/${modelId}/share/${userId("e2@example.com")}/delete`, {
        method: "POST", redirect: "manual",
        headers: { origin, cookie: owner, "content-type": "application/x-www-form-urlencoded" },
        body: "",
      });
      expect(unshareRes.status).toBe(200);

      // Reader resolves after access was revoked -> no branch is created!
      const wallOnly = IfcText.start();
      wallOnly.storey("Level 1", 0);
      wallOnly.wall("Level 1", "W1", [0, 0], 4000, 150, 3000);
      calls[1]!.release(readIfcSource(wallOnly.text(), {
        sourceId: versionId,
        label: "Held Arch",
        disciplines: ["architecture"],
      }));

      await new Promise(r => setTimeout(r, 200));
      expect(await (await app.models.host(modelId)).registry.list(modelId)).toHaveLength(0);
    } finally {
      await app.close();
    }
  }, 120_000);
});
