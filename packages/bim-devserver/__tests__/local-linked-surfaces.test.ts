/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
//
// On the local demo, a script sent through the local tool server reads the IFC files a person linked in the
// editor, as it does hosted: the dev server reads each link with the hosted app's reader
// (`@permitzip/bim-mcp/linked-ifc`) and the tool server asks it over the model server's loopback address.
// The fixture is synthetic (scripts/bim/rooms.ifc, written by scripts/bim/write-rooms-ifc.mjs).
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { installFirstPartyAddOns } from '@permitzip/bim-first-party';
import { LINKED_ROOMS_SHOWCASE_PLACEMENT, showcaseLocalLinkedObjectRows } from '@permitzip/bim-first-party/seed';
import type { LinkedSurfaceSource } from '@permitzip/bim-kernel';
import { CORE_TOOL_BUDGET, LOCAL_SCHEMAS, createBimToolServer } from '@permitzip/bim-mcp';
import {
  LOCAL_RUNS_WHERE, createLocalHost, devServerLinkedSurfaces, devServerOrigin, startInMemoryModelServer, starterModel,
  type LocalModelServer,
} from '@permitzip/bim-mcp/local';
import { createDemoLinkedModels } from '../../bim-editor/demo/local-linked-models';
import { ConvertFailed, LocalLinkedModels, type LinkedConverter } from '../src/linked-models';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const projectId = 'local-demo';
type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content[0]?.text ?? '';
  return text.trimStart().startsWith('{') ? (JSON.parse(text) as Body) : { message: text };
}

async function waitFor<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 1200; i++) {
    const v = await read();
    if (done(v)) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

describe('linked IFC files on the local demo, read by a script through the local tool server', () => {
  let dir: string;
  let http: Server;
  let origin: string;
  let demo: ReturnType<typeof createDemoLinkedModels>;
  let referenceId: string;
  let models: LocalModelServer;
  let client: Client;
  const call = async (name: string, args: Body): Promise<Body> => {
    for (;;) {
      const body = bodyOf(await client.callTool({ name, arguments: args }));
      if (name !== 'bim_apply_output' || body.status !== 'pending') return body;
    }
  };
  const move = (adjustment: { x: number; y: number; z: number; rotationDeg: number }) =>
    demo.linkedModels.update!({ projectId, referenceId, patch: { adjustment } });
  const script = (body: string, reads: Body = { levels: true, linked: true }) => ({
    reads,
    source: [
      'import { branches, defineScript } from "@permitzip/bim-script";',
      'export default defineScript({',
      '  kind: "layout",',
      `  reads: ${JSON.stringify(reads)},`,
      '  parameters: {},',
      '  run(ctx) {',
      `    ${body}`,
      '  },',
      '});',
      '',
    ].join('\n'),
  });

  beforeAll(async () => {
    installFirstPartyAddOns();
    dir = await mkdtemp(path.join(tmpdir(), 'mutiny-local-linked-'));
    // The dev server's store with its real conversion, behind the routes the editor and the tool server call.
    const store = new LocalLinkedModels({ dir, servesProject: (id) => id === projectId });
    const handle = store.handler();
    http = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      void handle(req, res, url).then((done) => { if (!done) res.writeHead(404).end(); });
    });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    demo = createDemoLinkedModels('Priya', (href, init) => fetch(new URL(String(href), origin), init));

    // A person links rooms.ifc in the editor and moves it to where the Showcase sets it down.
    const bytes = await readFile(path.join(REPO_ROOT, 'scripts/bim/rooms.ifc'));
    const ports = demo.linkedModels;
    const started = await (await ports.startUpload!({ projectId, request: { fileName: 'rooms.ifc', bytes: bytes.length, label: 'rooms.ifc', discipline: 'architecture' } })).json() as { referenceId: string; versionId: string; sourcePath: string };
    referenceId = started.referenceId;
    await (await ports.putFile!({ sourcePath: started.sourcePath, file: new Blob([new Uint8Array(bytes)]) }, () => undefined)).done;
    await ports.convert!({ projectId, versionId: started.versionId });
    await waitFor(async () => (await (await ports.list({ projectId }, {})).json()) as { references: { versions: { status: string }[] }[] },
      (l) => l.references[0]?.versions[0]?.status === 'ready');
    expect((await move(LINKED_ROOMS_SHOWCASE_PLACEMENT)).ok).toBe(true);

    // The local tool server, its model server named by the dev server's sync address.
    models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
    await models.seed(starterModel(projectId));
    const linkedSurfaces = devServerLinkedSurfaces(`${origin.replace('http:', 'ws:')}/sync`);
    expect(linkedSurfaces).toBeDefined();
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: 'ask', ...(linkedSurfaces ? { linkedSurfaces } : {}) });
    client = new Client({ name: 'local-linked-surfaces', version: '1.0.0' }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'accept', content: { approve: true } }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE }).connect(serverSide), client.connect(clientSide)]);
  }, 180_000);

  afterAll(async () => {
    await client?.close();
    await models?.close();
    http?.closeAllConnections();
    await new Promise<void>((r) => (http ? http.close(() => r()) : r()));
    await rm(dir, { recursive: true, force: true });
  });

  it("reads every object of the linked file with ctx.model.linkedElements(), as sheet G-922 lists them", async () => {
    expect((await client.listTools()).tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
    const p = await call('bim_run_script', { model_id: projectId, script: script(
      'ctx.report("linked", ctx.model.linkedElements().map((e) => ({ globalId: e.globalId, name: e.name, ifcClass: e.ifcClass, kind: e.kind, storey: e.storey, box: e.box, model: e.linkedModelLabel })));',
    ) });
    expect(p).toMatchObject({ status: 'reported' });
    const read = (p.report as { label: string; value: (LinkedSurfaceSource['elements'][number] & { model: string })[] }[])[0]!.value;
    expect(new Set(read.map((e) => e.model))).toEqual(new Set(['rooms.ifc']));
    expect(showcaseLocalLinkedObjectRows({ modelId: 'read', label: 'rooms.ifc', elements: read })).toEqual(showcaseLocalLinkedObjectRows());
    // The summary lists the link too.
    const summary = await call('bim_model_summary', { model_id: projectId });
    expect(JSON.stringify(summary.linked_models)).toContain('rooms.ifc');
  }, 120_000);

  it('a working copy reads the links of Main, and its edit saves only while they are unchanged', async () => {
    const created = await call('bim_run_script', { model_id: projectId, script: script('branches.create(ctx, { name: "Mechanical" });', {}) });
    expect(created).toMatchObject({ status: 'previewed' });
    const branch = ((await call('bim_apply_output', (created.apply_with as { args: Body }).args)).branch as { id: string }).id;
    const level = (id: string) => script(`const wall = ctx.model.linkedElements({ kind: "wall" })[0];
      if (!wall) throw new Error("No linked wall was read.");
      ctx.edit({ type: "create_level", levelId: ${JSON.stringify(id)}, name: ${JSON.stringify(id)}, elevationMm: wall.box[5] });
      ctx.label("Level at the linked wall top");`);
    const first = await call('bim_run_script', { model_id: projectId, branch, script: level('top-of-linked-wall') });
    expect(first).toMatchObject({ status: 'previewed' });
    expect((first.linked_revisions as string[]).length).toBe(1);
    expect(await call('bim_apply_output', (first.apply_with as { args: Body }).args)).toMatchObject({ status: 'saved' });

    // Moved in the editor between the preview and the approval: the edit is not saved.
    const second = await call('bim_run_script', { model_id: projectId, branch, script: level('after-the-move') });
    expect(second).toMatchObject({ status: 'previewed' });
    expect((await move({ ...LINKED_ROOMS_SHOWCASE_PLACEMENT, x: LINKED_ROOMS_SHOWCASE_PLACEMENT.x + 1 })).ok).toBe(true);
    try {
      expect(await call('bim_apply_output', (second.apply_with as { args: Body }).args)).not.toMatchObject({ status: 'saved' });
      const levels = Object.values((await models.head(`${projectId}~${branch}`))!.elements).filter((e) => e.kind === 'level').map((e) => e.id);
      expect(levels).toContain('top-of-linked-wall');
      expect(levels).not.toContain('after-the-move');
    } finally {
      await move(LINKED_ROOMS_SHOWCASE_PLACEMENT);
    }
  }, 180_000);

  it('asks only a model server on this computer, never sends its key, and answers in words for a project it does not serve', async () => {
    expect(devServerOrigin('wss://app.mutinybim.com/sync')).toBeNull();
    expect(devServerOrigin('ws://10.0.0.4:3197/sync')).toBeNull();
    expect(devServerOrigin('http://127.0.0.1:3197/sync')).toBeNull();
    expect(devServerOrigin('ws://127.0.0.1:3197/sync?key=secret')).toBe('http://127.0.0.1:3197');
    expect(devServerOrigin('wss://localhost:3197/sync')).toBe('https://localhost:3197');
    expect(devServerLinkedSurfaces('wss://app.mutinybim.com/sync')).toBeUndefined();

    const asked: string[] = [];
    const read = devServerLinkedSurfaces(`${origin.replace('http:', 'ws:')}/sync?key=secret`, (input, init) => {
      asked.push(`${input} ${String(init?.body ?? '')}`);
      return fetch(input, init);
    })!;
    const other = await read(undefined, projectId, 'another-model');
    expect(other).toMatchObject({ sources: [], note: expect.stringContaining("doesn't serve this model") });
    // Pins are for a copy; Main reads its own links.
    expect((await read(undefined, projectId, projectId, undefined, ['sha256:0'])).sources).toEqual([]);
    expect(asked.join('\n')).not.toContain('secret');
    // A page from another site gets nothing.
    const crossSite = await fetch(`${origin}/api/local/linked-models/surfaces`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: JSON.stringify({ projectId }),
    });
    expect(crossSite.status).toBe(403);
    expect(JSON.stringify(await crossSite.json())).not.toContain('IFC');
  }, 60_000);
});

describe('a link the dev server has not converted, and a server without the linked read', () => {
  const NONE = { sources: [], note: null, registrationEmpty: true };
  const IFC = Buffer.from('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n');
  let dir: string;
  let http: Server | undefined;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'mutiny-local-unconverted-')); });
  afterEach(async () => {
    http?.closeAllConnections();
    await new Promise<void>((r) => (http ? http.close(() => r()) : r()));
    http = undefined;
    await rm(dir, { recursive: true, force: true });
  });

  async function serve(handle: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, url: URL) => Promise<boolean>) {
    http = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      void handle(req, res, url).then((done) => { if (!done) res.writeHead(404).end(); });
    });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    return `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  }

  /** Links one file whose conversion `convert` decides, and the tool server's read of the project. */
  async function linkWith(convert: LinkedConverter) {
    const store = new LocalLinkedModels({ dir, servesProject: (id) => id === projectId, convert });
    const origin = await serve(store.handler());
    const ports = createDemoLinkedModels('Priya', (href, init) => fetch(new URL(String(href), origin), init)).linkedModels;
    // Before anything is linked, the project's list is read and empty: Main and a copy may both say so.
    const read = devServerLinkedSurfaces(`${origin.replace('http:', 'ws:')}/sync`)!;
    expect(await read(undefined, projectId, projectId)).toEqual(NONE);
    const copy = await read(undefined, projectId, `${projectId}~copy`);
    expect(copy).toMatchObject(NONE);
    expect(await copy.verify?.()).toBe(true);
    const started = await (await ports.startUpload!({ projectId, request: { fileName: 'House.ifc', bytes: IFC.length, label: 'House', discipline: 'architecture' } })).json() as { versionId: string; sourcePath: string };
    // Its file hasn't arrived, and it already counts.
    expect(await copy.verify?.()).toBe(false);
    expect(await read(undefined, projectId, projectId)).toMatchObject({ note: expect.stringMatching(/unverified/) });
    await (await ports.putFile!({ sourcePath: started.sourcePath, file: new Blob([new Uint8Array(IFC)]) }, () => undefined)).done;
    await ports.convert!({ projectId, versionId: started.versionId });
    const status = async () => ((await (await ports.list({ projectId }, {})).json()) as { references: { versions: { status: string }[] }[] }).references[0]?.versions[0]?.status;
    return { store, status, read: () => read(undefined, projectId, projectId), readCopy: () => read(undefined, projectId, `${projectId}~copy`) };
  }

  it('reads a link still converting as unavailable and unverified, not as no links', async () => {
    // The store marks a version converting and saves its list before it calls the converter, so the test waits for
    // the converter itself to be entered. The release is a promise made up front: ending the conversion can't be
    // missed whichever side gets there first, and no real IFC is converted.
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const inConversion = new Promise<void>((resolve) => { entered = resolve; });
    const converting: LinkedConverter = () => {
      entered();
      return { result: released.then(() => { throw new ConvertFailed('Stopped for the test.'); }), cancel: release };
    };
    const link = await linkWith(converting);
    try {
      await inConversion;
      expect(await link.status()).toBe('converting');
      for (const read of [await link.read(), await link.readCopy()]) {
        expect(read.sources).toEqual([]);
        expect(read.note).toMatch(/"House" has no converted file to read.*unverified/);
        expect(read).not.toHaveProperty('registrationEmpty');
      }
    } finally {
      release();
      await link.store.idle();
    }
    expect(await link.status()).toBe('abandoned');
  }, 60_000);

  // A conversion that could work again is kept as failed (Try again); one that can't, as abandoned (Upload again).
  it.each([[true, 'failed'], [false, 'abandoned']] as const)('reads a link whose conversion failed (retry %s: %s) as unavailable and unverified, not as no links', async (retry, state) => {
    const failing: LinkedConverter = () => ({ result: Promise.reject(new ConvertFailed("This file couldn't be read as an IFC model.", retry)), cancel: () => undefined });
    const link = await linkWith(failing);
    await waitFor(link.status, (s) => s === state);
    for (const read of [await link.read(), await link.readCopy()]) {
      expect(read.sources).toEqual([]);
      expect(read.note).toMatch(/"House" has no converted file to read.*unverified/);
      expect(read).not.toHaveProperty('registrationEmpty');
    }
  }, 60_000);

  it('tells a server without the linked read from a dev server that serves another model', async () => {
    const origin = await serve(async () => false);
    const read = devServerLinkedSurfaces(`${origin.replace('http:', 'ws:')}/sync`)!;
    expect(await read(undefined, projectId, projectId)).toMatchObject({ sources: [], note: expect.stringContaining('keeps no linked IFC files') });
  });

  it.each([
    { versions: [] },
    { projectId: ' ', versions: [] },
    { projectId, versions: [], unlinkedAt: true },
    { projectId, versions: [], unlinkedAt: 'not a date' },
  ])('cannot prove an empty inventory from a malformed link row %j', async (row) => {
    await writeFile(path.join(dir, 'linked-models.json'), JSON.stringify({ version: 2, references: [row] }));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const store = new LocalLinkedModels({ dir, servesProject: (id) => id === projectId });
      const read = await store.surfaces(projectId, async () => true);
      expect(read).toMatchObject({ sources: [], note: expect.stringMatching(/unverified/) });
      expect(read).not.toHaveProperty('registrationEmpty');
    } finally {
      log.mockRestore();
    }
  });

  it('cannot certify an empty inventory until the final unlink persists', async () => {
    const store = new LocalLinkedModels({ dir, servesProject: () => true });
    const started = await store.startUpload({ projectId, request: {
      fileName: 'House.ifc', bytes: IFC.length, label: 'House', discipline: 'architecture',
    } });
    expect(started.status).toBe(200);
    const { referenceId } = started.body as { referenceId: string };
    const allow = async () => true;
    // Both operations enter the already loaded store before the filesystem can finish the save.
    const [removed, during, other] = await Promise.all([
      store.unlink(projectId, referenceId),
      store.surfaces(projectId, allow),
      store.surfaces('other-project', allow),
    ]);
    expect(removed.status).toBe(200);
    expect(during).toMatchObject({ sources: [], note: expect.stringMatching(/unverified/) });
    expect(during).not.toHaveProperty('registrationEmpty');
    expect(other).toEqual(NONE);
    expect(await store.surfaces(projectId, allow)).toEqual(NONE);
    const reopened = new LocalLinkedModels({ dir, servesProject: () => true });
    expect(await reopened.surfaces(projectId, allow)).toEqual(NONE);
  });

  it('says there are no links only when the list was read: not for a damaged list, another model or an older server', async () => {
    await writeFile(path.join(dir, 'linked-models.json'), '{ "version": 2, "references": [');
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = (folder: string) => new LocalLinkedModels({ dir: folder, servesProject: (id) => id === projectId });
    const good = store(path.join(dir, 'good'));
    const allow = async () => true;
    expect(await good.surfaces(projectId, allow)).toEqual(NONE);
    for (const unread of [await store(dir).surfaces(projectId, allow), await good.surfaces('another-model', allow)]) {
      expect(unread).toMatchObject({ sources: [], note: expect.stringMatching(/unverified/) });
      expect(unread).not.toHaveProperty('registrationEmpty');
    }
    const answers: unknown[] = [{ sources: [], note: null }, { sources: [], note: null, registrationEmpty: 'yes' }];
    const origin = await serve(async (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answers.shift())); return true; });
    const read = devServerLinkedSurfaces(`${origin.replace('http:', 'ws:')}/sync`)!;
    for (let i = 0; i < 2; i++) expect(await read(undefined, projectId, projectId)).toEqual({ sources: [], note: null });
  });
});
