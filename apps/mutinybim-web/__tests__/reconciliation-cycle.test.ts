/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Command, ModelState, ReconcileChoice } from "@permitzip/bim-kernel";
import { AgentSession, type PullRequestView } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { shareByInvitation } from "../__fixtures__/invitation";
import { createApp } from "../src/app";
import type { WebConfig } from "../src/config";

const wall = (elementId: string, x: number): Command => ({
  type: "create_element", kind: "wall", elementId, levelId: "level-1",
  placement: { kind: "line", start: { x, y: 0 }, end: { x, y: 4000 } },
  size: { thicknessMm: 150, heightMm: 3000 },
});
const move = (id: string, x: number): Command => ({ type: "move_elements", ids: [id], delta: { x, y: 0 } });

const wallIds = (model: ModelState) => Object.values(model.elements).filter(e => e.kind === "wall").map(e => e.id).sort();

function redirectedModel(response: Response) {
  const id = response.headers.get("location")?.match(/^\/m\/([a-z0-9-]+)/)?.[1];
  if (!id || response.status !== 303) throw Error("Expected an editor redirect, got " + response.status);
  return id;
}

test("review two retained snapshots against independent Main without replacing the engineer's work", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "reconciliation-cycle-"));
  const config = (port: number): WebConfig => ({
    port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir,
    modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false,
  });
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>(resolve => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  await probe.close();
  if (!address || typeof address === "string") throw Error("Missing test port");
  const settings = config(address.port);
  const app = createApp(settings, { editor: false });
  const base = settings.origin;
  const sessions: AgentSession[] = [];
  const form = (route: string, fields: Record<string, string>, cookie = "") => fetch(base + route, {
    method: "POST", redirect: "manual", headers: { origin: base, cookie }, body: new URLSearchParams(fields),
  });
  async function signup(name: string) {
    const email = name + "@example.test";
    const response = await form("/signup", { email, name, password: "test-password" });
    const cookie = response.headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
    const person = await app.db.userByEmail(email);
    if (!cookie || !person) throw Error("Expected a signed-in user");
    const modelId = redirectedModel(await form("/models", { name, start: "blank" }, cookie));
    const open = async (id = modelId) => {
      const session = await AgentSession.open({
        modelId: id, actor: { id: person.id, name, kind: "human" }, token: "local", url: base.replace(/^http/, "ws") + "/sync",
        socketFactory: (url, handles) => {
          const ws = new WebSocket(url, { headers: { cookie, origin: base } });
          ws.on("open", handles.onOpen);
          ws.on("message", data => handles.onMessage(data.toString()));
          ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
          ws.on("error", error => handles.onClose(error.message));
          return ws;
        },
      });
      sessions.push(session);
      return session;
    };
    return { modelId, cookie, email, id: person.id, open, main: await open() };
  }
  const edit = async (session: AgentSession, command: Command) => {
    const result = await session.edit(command, { idempotencyKey: randomUUID() });
    if (result.status !== "saved") throw Error(JSON.stringify(result));
  };
  try {
    await app.listen();
    const architect = await signup("Architect");
    const engineer = await signup("Engineer");
    const source = architect.modelId, destination = engineer.modelId;
    const owner = architect.cookie, recipient = engineer.cookie;
    await edit(architect.main, wall("partition", 100));
    await edit(architect.main, wall("screen", 5200));
    await edit(engineer.main, wall("local", 0));
    await edit(engineer.main, wall("other-building", 40000));
    const local = await app.models.head(destination);
    const trade = await engineer.main.request({ type: "branch_create", name: "Mechanical" });
    if (trade.type !== "branch_saved") throw Error(JSON.stringify(trade));
    const mechanical = await engineer.open(trade.branch.modelId);
    await edit(mechanical, {
      type: "route_run", idPrefix: "supply", levelId: "level-1", domain: "duct", elevationMm: 2300, insulation: null,
      system: { id: "air", kind: "supply_air", name: "Supply air" }, size: { shape: "rect", width: 500, height: 250 },
      points: [{ x: 300, y: 250 }, { x: 300, y: 3900 }],
    });
    const originalTrade = await app.models.headFor(destination, trade.branch.modelId);
    expect(originalTrade?.elements["supply-s1"]).toMatchObject({ kind: "run_segment" });

    await shareByInvitation(base, dataDir, { owner, recipient, modelId: source, email: engineer.email, role: "edit" });
    const [share] = await app.db.sharesOf(source);
    if (!share) throw Error("Missing accepted invitation");
    const permission = `/models/${source}/fork-permission`;
    const route = `/models/${source}/fork`;
    const snapshot = async (previous?: { fork_permission: string; source_revision: string }) => {
      const grant = { recipient: engineer.id, grant_id: share.grant_id };
      if (previous) {
        const stop = { ...grant, action: "revoke", source_revision: previous.source_revision, fork_permission: previous.fork_permission };
        expect((await form(permission, stop, owner)).status).toBe(303);
      }
      const revision = (await app.models.head(source)).revision;
      const allow = { ...grant, action: "allow", source_revision: String(revision) };
      expect((await form(permission, previous ? { ...allow, previous_permission: previous.fork_permission } : allow, owner)).status).toBe(303);
      const page = await (await fetch(base + route, { headers: { cookie: recipient } })).text();
      const field = (name: string) => {
        const value = page.match(new RegExp('name="' + name + '" value="([^"]+)"'))?.[1];
        if (!value) throw Error("Missing fork form field " + name);
        return value;
      };
      const fields = { creation_key: field("creation_key"), source_revision: field("source_revision"), fork_permission: field("fork_permission") };
      const retained = redirectedModel(await form(route, { ...fields, name: "Reference " + revision }, recipient));
      return { ...fields, pin: { source: retained, revision: 0, expectedOrigin: { modelId: source, revision } } };
    };

    const endpoint = `/api/models/${destination}/reconcile`;
    const send = (url: string, body: object) => fetch(base + url, {
      method: "POST", headers: { origin: base, cookie: recipient, "content-type": "application/json", "x-merge-user": engineer.id },
      body: JSON.stringify(body),
    });
    async function checked<T>(url: string, body: object): Promise<T> {
      const response = await send(url, body);
      if (response.status !== 200) throw Error(url + ": " + response.status + " " + await response.text());
      return await response.json() as T;
    }
    const review = async <T extends { destination: number }>(selection: T, name: string) => {
      const { branch } = await checked<{ branch: string }>(endpoint, { ...selection, name });
      const branchHead = await app.models.headFor(destination, destination + "~" + branch);
      const mainHead = (await app.models.head(destination)).revision;
      expect(mainHead).toBe(selection.destination);
      const pull = (request: object) => checked<{ pull: PullRequestView }>("/api/hosted/merges", { projectId: destination, request });
      const created = await pull({ action: "pullCreate", branchId: branch, title: name, body: "", draft: false, reviewerIds: [],
        branchHead: branchHead?.revision, mainHead });
      const approved = await pull({ action: "pullReview", id: created.pull.id, version: created.pull.version, decision: "approved" });
      const { id, version, proposalId, branchId, targetId } = approved.pull;
      const request = { action: "landReview", id, version, proposalId, branchId, targetId, branchHead: approved.pull.branchHead, mainHead };
      expect(await checked("/api/hosted/merges", { projectId: destination, request })).toMatchObject({ allLanded: true });
    };

    const shared = { source, revision: 2, destination: local.revision, choices: [] };
    expect(await checked(endpoint, shared)).toMatchObject({ canStage: false, handoff: { action: "requestPermission" } });
    const first = await snapshot();
    expect(await checked(endpoint, shared)).toMatchObject({ canStage: false, handoff: { action: "useSnapshot", snapshot: first.pin.source } });
    await edit(await engineer.open(first.pin.source), move("partition", 900));
    const choices: ReconcileChoice[] = [
      { id: "level-1", action: "keep" },
      { id: "partition", target: "local", action: "adopt" },
      { id: "screen", target: null, action: "adopt" },
    ];
    const initial = { ...shared, snapshot: first.pin.source, choices };
    expect(await checked(endpoint, initial)).toMatchObject({
      canStage: true, upstream: first.pin.expectedOrigin, problems: [], missing: [],
      branchImpacts: [{ branchId: trade.branch.branchId, byKind: { run_segment: 1 } }],
    });
    await review(initial, "Adopt partitions");
    const landed = await app.models.head(destination);
    expect(landed.elements.local).toMatchObject({ start: { x: 100 }, reconciliation: [{ object: "partition", revision: 2 }] });

    const screen = wallIds(landed).find(id => id !== "local" && id !== "other-building");
    if (!screen) throw Error("Missing adopted screen");
    expect(wallIds(landed)).toHaveLength(3);
    expect(landed.elements[screen]).toMatchObject({ start: { x: 5200 }, reconciliation: [{ object: "screen", revision: 2 }] });
    const updates = async () => (await fetch(base + endpoint + "?updates=1", { headers: { cookie: recipient } })).json();
    const accepted = { earliest: 2, latest: 2, objects: 3 };
    expect(await updates()).toMatchObject({ sources: [{ id: source, sync: { upstreamRevisions: 0, accepted } }] });

    // New child snapshots have independent IDs and start at r0. Updating the same two
    // upstream records must reuse their destinations even beyond the matching tolerance.
    await edit(architect.main, move("partition", 500));
    await edit(architect.main, move("screen", 10000));
    await edit(engineer.main, move("local", -300));
    const revised = await app.models.head(source);
    expect(await updates()).toMatchObject({ sources: [{ id: source, sync: { upstreamRevisions: 2, accepted } }] });
    const latest = { source, revision: 4, destination: (await app.models.head(destination)).revision, choices: [] };
    expect((await send(endpoint, { ...latest, snapshot: first.pin.source })).status).toBe(409);
    const second = await snapshot(first);
    expect(await checked(endpoint, latest)).toMatchObject({ handoff: { action: "useSnapshot", snapshot: second.pin.source } });
    expect(second.pin.source).not.toBe(first.pin.source);
    expect(second.pin.expectedOrigin).toEqual({ modelId: source, revision: 4 });
    const next = { ...second.pin, destination: (await app.models.head(destination)).revision };
    const compare = { ...next, choices: [] };
    expect(await checked(endpoint, compare)).toMatchObject({
      upstream: second.pin.expectedOrigin, sync: { accepted, upstreamRevisions: 2 },
      rows: expect.arrayContaining([
        expect.objectContaining({ id: "partition", target: "local", state: "conflict", baseline: 2 }),
        expect.objectContaining({ id: "screen", target: screen, state: "updated", baseline: 2 }),
      ]),
      branchImpacts: [{ branchId: trade.branch.branchId, byKind: { run_segment: 1 } }],
    });
    const selective = { ...next, choices: [{ id: "partition", action: "keep" }, { id: "screen", action: "adopt" }] };
    expect(await checked(endpoint, selective)).toMatchObject({
      problems: [], missing: [], branchScope: { kind: "adopted", objects: 1 },
    });
    await review({ ...latest, snapshot: second.pin.source, choices: selective.choices }, "Keep coordinated partition and move screen");
    const final = await app.models.head(destination);
    expect(final.elements.local).toMatchObject({ start: { x: -200 }, reconciliation: [{ object: "partition", revision: 4 }] });
    expect(final.elements[screen]).toMatchObject({ start: { x: 15200 }, reconciliation: [{ object: "screen", revision: 4 }] });
    expect(final.elements["other-building"]).toEqual(local.elements["other-building"]);
    expect(wallIds(final)).toEqual(wallIds(landed));
    expect(await app.models.headFor(destination, trade.branch.modelId)).toEqual(originalTrade);
    const distance = await engineer.main.request({
      type: "history_log", mainBefore: 0, includeStatus: true, lanes: [{ branchId: trade.branch.branchId, before: 0 }],
    });
    expect(distance).toMatchObject({
      branchStatus: [{ branchId: trade.branch.branchId, status: "diverged", ahead: 1, behind: final.revision - local.revision }],
    });
    expect(await app.models.head(source)).toEqual(revised);
    expect(await updates()).toMatchObject({ sources: [{ id: source, sync: { upstreamRevisions: 0, accepted: { earliest: 2, latest: 4, objects: 3 } } }] });

    // A repeated plan has no writes. Neither a replay nor a revoked origin can create another branch.
    const replay = { ...selective, destination: final.revision };
    expect(await checked(endpoint, replay)).toMatchObject({
      records: [], rows: expect.arrayContaining([
        expect.objectContaining({ id: "partition", target: "local", state: "accepted" }),
        expect.objectContaining({ id: "screen", target: screen, state: "accepted" }),
      ]),
    });
    expect(await checked(endpoint, { source, destination: final.revision, unlink: true })).toEqual({ unlinked: true });
    expect(await updates()).toEqual({ sources: [] });
    expect(await checked(endpoint, replay)).toMatchObject({ sync: { tracking: "unlinked", accepted: { objects: 3 } }, records: [] });
    expect(await checked(endpoint, { ...replay, choices: [], markReviewed: true })).toEqual({ reviewed: true });
    expect(await updates()).toMatchObject({ sources: [{ id: source, sync: { reviewed: { revision: 4 }, accepted: { objects: 3 } } }] });
    expect(await checked(endpoint, replay)).toMatchObject({ records: [] });
    const host = await app.models.host(destination);
    const before = await host.registry.list(destination);
    expect(before.filter(b => b.state === "merged")).toHaveLength(2);
    expect(before.filter(b => b.state === "open")).toEqual([trade.branch]);
    expect((await send(endpoint, { ...replay, name: "No changes" })).status).toBe(409);
    expect((await form(`/models/${source}/share/${engineer.id}/delete`, {}, owner)).status).toBe(200);
    expect(await updates()).toMatchObject({ sources: [] });
    expect((await send(endpoint, { ...latest, snapshot: second.pin.source, destination: final.revision })).status).toBe(409);
    const revoked = await send(endpoint, { ...replay, name: "No source access" });
    expect(revoked.status).toBe(409);
    expect(await revoked.text()).toContain("upstream relationship changed");
    expect((await send(endpoint, { ...replay, choices: [] })).status).toBe(409);
    expect(await checked(endpoint, { ...replay, choices: [], expectedOrigin: null })).toMatchObject({ canStage: true, upstream: null });
    expect(await host.registry.list(destination)).toEqual(before);
    expect(await app.models.head(destination)).toEqual(final);
  } finally {
    for (const session of sessions) session.close();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 90_000);
