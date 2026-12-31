/** @jest-environment node */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readIfcSource } from '@permitzip/bim-ifc';
import { elementValues, type ImportSource, type ModelState } from '@permitzip/bim-kernel';
import { InMemoryBranchHost } from '@permitzip/bim-sync';
import { createDemoLinkedModels } from '../../bim-editor/demo/local-linked-models';
import { createDemoProposals } from '../../bim-editor/demo/local-proposals';
import { proposeProgressSchema, proposeStartedSchema, proposeStateSchema } from '../../bim-editor/src/contracts/building-model/ifc-import/contract';
import { IfcText, architectureAndStructure, hostModel } from '../../bim-ifc/__tests__/i9-fixtures';
import { material, segment, start as startIfc } from '../../bim-ifc/__tests__/revit-mep-fixtures';
import { LocalLinkedModels, type LinkedConverter } from '../src/linked-models';
import { LocalProposals, ReadFailed, childProcessReader, readerOutcome, type LinkedReader } from '../src/local-proposals';

const projectId = 'local-demo';
const person = { userId: 'local-priya', displayName: 'Priya' };
const IFC = Buffer.from(architectureAndStructure().text);
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const ROOT = path.resolve(__dirname, '../../..');

/** An IFC file of `n` plain walls on one storey (4,000 make an answer far larger than one write to the reader's channel). */
function walls(n: number): string {
  const t = IfcText.start();
  t.storey('Level 1', 0);
  for (let i = 0; i < n; i++) t.wall('Level 1', `W${i}`, [(i % 100) * 7000, Math.floor(i / 100) * 7000], 6000, 200, 3000);
  return t.text();
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

/** Stands in for the 3D conversion: Propose changes reads the IFC file, not this. */
const fakeConverter: LinkedConverter = ({ fragPath }) => ({
  result: (async () => {
    await writeFile(fragPath, Buffer.from('FRAG'));
    return { fragBytes: 4 };
  })(),
  cancel: () => undefined,
});

/** Reads in this process (the real reader is a child process, tested once below). */
const inProcessReader: LinkedReader = ({ ifcPath, read }) => {
  let cancelled = false;
  return {
    result: (async () => {
      const text = (await import('node:fs/promises')).readFile(ifcPath, 'utf8');
      const source = readIfcSource(await text, read);
      if (cancelled) throw new ReadFailed('Stopped.');
      return source;
    })(),
    cancel: () => { cancelled = true; },
  };
};

/** A read that only ends when stopped (or when the test lets it go). */
function heldReader() {
  const calls: Array<{ readonly read: Parameters<LinkedReader>[0]['read']; release(source?: ImportSource): void; cancelled: boolean }> = [];
  const reader: LinkedReader = (input) => {
    let release!: (source?: ImportSource) => void;
    let fail!: (err: Error) => void;
    const result = new Promise<ImportSource>((resolve, reject) => {
      release = (source) => source ? resolve(source) : reject(new ReadFailed("This file couldn't be read as an IFC model. Export it again as IFC, then link it again."));
      fail = reject;
    });
    const call = { read: input.read, release, cancelled: false };
    calls.push(call);
    return { result, cancel: () => { call.cancelled = true; fail(new ReadFailed('Stopped.')); } };
  };
  return { reader, calls };
}

async function serve(dir: string, read: LinkedReader, options: { readonly chunkSize?: number; readonly keepFinishedRuns?: number; readonly keepReadingMs?: number; readonly afterSubmit?: () => Promise<void> } = {}) {
  const host = await InMemoryBranchHost.start({ ...hostModel(), modelId: projectId } as ModelState);
  const store = new LocalLinkedModels({ dir, servesProject: (id) => id === projectId, convert: fakeConverter });
  const proposals = new LocalProposals({
    source: (p, r) => store.proposalSource(p, r),
    servesProject: (id) => id === projectId,
    mainHead: () => host.main.sequencer.head(),
    landDeps: () => ({
      createBranch: (input) => host.registry.create({ baseModelId: projectId, ...input }),
      closeBranch: async (id) => void (await host.registry.close(id)),
      openBranch: async (id) => {
        const served = await host.open(id);
        if (!served) throw new Error(`branch ${id} not served`);
        const seq = served.sequencer;
        if (!options.afterSubmit) return seq;
        return {
          head: () => seq.head(),
          upgradePolicy: () => seq.upgradePolicy(),
          submit: async (...args: Parameters<typeof seq.submit>) => {
            const outcome = await seq.submit(...args);
            await options.afterSubmit?.();
            return outcome;
          },
        };
      },
    }),
    read,
    ...options,
  });
  const linkedRoutes = store.handler();
  const proposeRoutes = proposals.handler();
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    void (async () => {
      if (await linkedRoutes(req, res, url)) return;
      if (await proposeRoutes(req, res, url)) return;
      res.writeHead(404).end();
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (href: string, init?: RequestInit) => fetch(new URL(href, origin), init);
  const fetcher = (href: RequestInfo | URL, init?: RequestInit) => get(String(href), init);
  const linked = createDemoLinkedModels('Priya', fetcher);
  const port = createDemoProposals(person, fetcher);
  return {
    host, store, proposals, get, linked, port,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); await proposals.idle(); await store.idle(); },
  };
}

async function waitFor<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const v = await read();
    if (done(v)) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out');
}

type Served = Awaited<ReturnType<typeof serve>>;

/** Link the fixture IFC; `convert: false` leaves its version waiting. */
async function link(s: Served, convert = true, referenceId?: string, file = IFC): Promise<{ referenceId: string; versionId: string }> {
  const started = await s.linked.linkedModels.startUpload!({ projectId, request: { ...(referenceId ? { referenceId } : {}), fileName: 'Shell.ifc', bytes: file.length, label: 'Main St shell', discipline: 'architecture', disciplines: ['architecture', 'structure'] } });
  const body = await started.json() as { referenceId: string; versionId: string; sourcePath: string };
  const handle = await s.linked.linkedModels.putFile!({ sourcePath: body.sourcePath, file: new Blob([new Uint8Array(file)]) }, () => undefined);
  await handle.done;
  if (convert) {
    await s.linked.linkedModels.convert!({ projectId, versionId: body.versionId });
    await waitFor(async () => {
      const source = await s.store.proposalSource(projectId, body.referenceId);
      return source?.version?.id === body.versionId && !!source.ifcPath;
    }, Boolean);
  }
  return body;
}

const state = async (s: Served, referenceId: string) => {
  const res = await s.port.state({ projectId, referenceId }, {});
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};
const start = async (s: Served, referenceId: string, body: unknown) => {
  const res = await s.port.start({ projectId, referenceId, body });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};
const progress = async (s: Served, referenceId: string, runId: string) => {
  const res = await s.port.progress({ projectId, referenceId, runId, jobId: runId });
  return proposeProgressSchema.parse(await res.json());
};
const finished = (s: Served, referenceId: string, runId: string) =>
  waitFor(() => progress(s, referenceId, runId), (p) => p.status !== 'converting' && p.status !== 'landing');

describe('Propose changes in the local demo', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'mutiny-propose-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('lands what converts on a new branch as the person, and Main does not change', async () => {
    const s = await serve(dir, inProcessReader, { chunkSize: 3 });
    try {
      const { referenceId, versionId } = await link(s);
      const before = await s.host.main.sequencer.head();
      const first = proposeStateSchema.parse((await state(s, referenceId)).body);
      expect(first).toMatchObject({ blocked: null, defaultName: 'Proposal: Main St shell', reference: { id: referenceId, label: 'Main St shell', disciplines: ['architecture', 'structure'] } });
      expect(first.agreement.acceptedAt).toBeNull();

      const started = await start(s, referenceId, { agreementVersion: first.agreement.version, name: 'Shell proposal' });
      expect(started.status).toBe(202);
      const { runId } = proposeStartedSchema.parse(started.body);
      const done = await finished(s, referenceId, runId);
      expect(done).toMatchObject({ status: 'done', error: null });
      expect(done.landed).toBe(done.total);
      expect(done.report?.converted).toBeGreaterThan(0);
      expect(done.report?.source).toMatchObject({ id: versionId, label: 'Main St shell' });

      // The branch holds the converted elements, each tied to the linked file, landed as the person.
      const branch = (await s.host.registry.list(projectId)).find((b) => b.branchId === done.branchId);
      expect(branch).toMatchObject({ name: 'Shell proposal', createdBy: person.userId, state: 'open' });
      const served = await s.host.open(branch!.modelId);
      const head = await served!.store.head();
      const imported = elementValues(head.elements).filter((e) => 'provenance' in e && e.provenance?.source === versionId);
      expect(imported.length).toBe(done.report?.converted);
      const changes = await served!.store.changesSince(branch!.baseRevision);
      expect(changes.length).toBeGreaterThan(1);
      expect(new Set(changes.map((c) => `${c.command.type} ${c.actor.id} ${c.actor.name}`))).toEqual(new Set([`import_elements ${person.userId} Priya`]));

      const after = await s.host.main.sequencer.head();
      expect(after.revision).toBe(before.revision);
      expect(Object.keys(after.elements).sort()).toEqual(Object.keys(before.elements).sort());

      // Accepted once on this server; a second proposal from the same file keeps both branches, told apart.
      const again = proposeStateSchema.parse((await state(s, referenceId)).body);
      expect(again.agreement.acceptedAt).toEqual(expect.any(String));
      const second = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: again.agreement.version, name: 'Shell proposal' })).body);
      const secondDone = await finished(s, referenceId, second.runId);
      expect(secondDone.status).toBe('done');
      const names = (await s.host.registry.list(projectId)).map((b) => b.name);
      expect(names).toEqual(expect.arrayContaining(['Shell proposal', `Shell proposal ${second.runId.slice(0, 4)}`]));
    } finally {
      await s.close();
    }
  });

  it('makes the floor plans the person asked for on the branch, and none unless asked', async () => {
    const s = await serve(dir, inProcessReader);
    try {
      const { referenceId } = await link(s);
      for (const [name, floorPlans] of [['With plans', true], ['Without', undefined], ['Unticked', false]] as const) {
        const { agreement } = proposeStateSchema.parse((await state(s, referenceId)).body);
        const { runId } = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: agreement.version, name, floorPlans })).body);
        const done = await finished(s, referenceId, runId);
        const branch = (await s.host.registry.list(projectId)).find((b) => b.branchId === done.branchId);
        const head = await (await s.host.open(branch!.modelId))!.store.head();
        const plans = elementValues(head.elements).flatMap((e) => (e.kind === 'view' ? [e.name] : []));
        expect(plans.length > 0).toBe(floorPlans === true);
        expect(done.report?.floorPlans?.slice().sort()).toEqual(floorPlans ? plans.sort() : undefined);
      }
      const { agreement } = proposeStateSchema.parse((await state(s, referenceId)).body);
      expect((await start(s, referenceId, { agreementVersion: agreement.version, name: 'Bad', floorPlans: 'yes' })).status).toBe(400);
    } finally {
      await s.close();
    }
  });

  it('retries only the selected pipe group from this person’s report and unchanged placement', async () => {
    const t = startIfc();
    const pipes = [12.7, 19.05].map((diameter, i) => {
      const pipe = segment(t, 'IFCPIPESEGMENT', 'Pipe', [0, i * 1000, 3000], [3000, i * 1000, 3000], { r: diameter / 2 });
      t.pset('Dimensions', [pipe.id], { Size: i === 0 ? '15 mmø' : '20 mmø' });
      return pipe.id;
    });
    material(t, 'Copper', pipes);
    t.pset('Mechanical', pipes, { 'System Classification': 'Domestic Cold Water', 'System Name': 'Cold Water 1' });
    const s = await serve(dir, inProcessReader);
    try {
      const { referenceId } = await link(s, true, undefined, Buffer.from(t.text()));
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { disciplines: ['plumbing'] } });
      const before = await s.host.main.sequencer.head();
      const agreement = async () => proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const agreementVersion = await agreement();
      const asked = proposeStartedSchema.parse((await preview(s, referenceId, { agreementVersion })).body);
      const predicted = await finished(s, referenceId, asked.runId);
      expect(predicted).toMatchObject({ status: 'done', branchId: null, report: { converted: 0 } });
      const { runId } = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'As drawn' })).body);
      const first = await finished(s, referenceId, runId);
      expect(first).toMatchObject({ status: 'failed', branchId: null, report: { converted: 0 } });
      expect(first.report?.pipeSizeReview).toEqual(predicted.report?.pipeSizeReview);
      const half = first.report?.pipeSizeReview?.groups.find(g => g.nominalMm === 12.7);
      expect(half).toMatchObject({ outsideMm: 15.875, reviewed: false, planned: 0 });
      if (!half) throw new Error('Missing review group');
      const request = (groupIds: string[]) => ({ agreementVersion, name: 'Reviewed', reviewPipeSizesFromRun: { runId, groupIds } });
      for (const ids of [[half.id, 'unknown'], [half.id, half.id]]) {
        expect((await start(s, referenceId, request(ids))).status).toBe(409);
      }
      const valid = request([half.id]);
      const other = createDemoProposals({ ...person, userId: 'other' }, (href, init) => s.get(String(href), init));
      const otherVersion = proposeStateSchema.parse(await (await other.state({ projectId, referenceId }, {})).json()).agreement.version;
      expect((await other.start({ projectId, referenceId, body: { ...valid, agreementVersion: otherVersion } })).status).toBe(409);
      const retry = proposeStartedSchema.parse((await start(s, referenceId, valid)).body);
      const done = await finished(s, referenceId, retry.runId);
      expect(done.status).toBe('done');
      expect(done.report?.pipeSizeReview?.groups).toEqual(expect.arrayContaining([
        expect.objectContaining({ nominalMm: 12.7, reviewed: true, planned: 1 }),
        expect.objectContaining({ nominalMm: 19.05, reviewed: false, planned: 0 }),
      ]));
      const branch = (await s.host.registry.list(projectId)).find(b => b.branchId === done.branchId);
      const head = await (await s.host.open(branch!.modelId))!.store.head();
      expect(elementValues(head.elements).flatMap(e => e.kind === 'run_segment' && e.size.shape === 'pipe' ? [e.size.nominalMm] : [])).toEqual([12.7]);
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { adjustment: { x: 2, y: 0, z: 0, rotationDeg: 0 } } });
      expect((await start(s, referenceId, { ...valid, agreementVersion: await agreement() })).status).toBe(409);
      expect(await s.host.main.sequencer.head()).toEqual(before);
    } finally {
      await s.close();
    }
  });

  it('lands a pipe of an unknown material only as the product this person chose for it, with any reviewed size', async () => {
    const t = startIfc();
    // A drain sloped 100 mm in 3 m whose only material is "Plastic", and a ½ in copper pipe drawn at its nominal size.
    const drain = segment(t, 'IFCPIPESEGMENT', 'Drain', [0, 0, 3100], [3000, 0, 3000], { r: 48.26 / 2 })
    t.pset('Mechanical', [drain.id], { 'System Classification': 'Sanitary', 'System Name': 'Sanitary 1', Material: 'Plastic' })
    const copper = segment(t, 'IFCPIPESEGMENT', 'Pipe', [0, 1000, 3000], [3000, 1000, 3000], { r: 12.7 / 2 })
    t.pset('Dimensions', [copper.id], { Size: '15 mmø' })
    material(t, 'Copper', [copper.id])
    t.pset('Mechanical', [copper.id], { 'System Classification': 'Domestic Cold Water', 'System Name': 'Cold Water 1' })
    const s = await serve(dir, inProcessReader)
    try {
      const { referenceId } = await link(s, true, undefined, Buffer.from(t.text()))
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { disciplines: ['plumbing'] } })
      const before = await s.host.main.sequencer.head()
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version
      const { runId } = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'As drawn' })).body)
      const first = await finished(s, referenceId, runId)
      const [plastic] = first.report?.pipeMaterialReview?.materials ?? []
      const pvc = plastic?.products.find(g => g.product === 'PVC DWV, schedule 40')
      const abs = plastic?.products.find(g => g.product === 'ABS DWV, schedule 40')
      const half = first.report?.pipeSizeReview?.groups.find(g => g.nominalMm === 12.7)
      if (!pvc || !abs || !half) throw new Error('Missing a choice in the report')
      expect(plastic).toMatchObject({ wordings: ['Plastic'], count: 1 })
      expect(pvc).toMatchObject({ count: 1, chosen: false, planned: 0 })
      const choose = (groupIds: string[], from = runId) => ({ agreementVersion, name: 'Chosen', choosePipeMaterialsFromRun: { runId: from, groupIds } })
      for (const ids of [[pvc.id, abs.id], [pvc.id, 'unknown'], [half.id]]) {
        expect((await start(s, referenceId, choose(ids))).status).toBe(409)
      }
      const retry = proposeStartedSchema.parse((await start(s, referenceId, { ...choose([pvc.id]), reviewPipeSizesFromRun: { runId, groupIds: [half.id] } })).body)
      const done = await finished(s, referenceId, retry.runId)
      expect(done.status).toBe('done')
      expect(done.report?.pipeMaterialReview?.materials[0]?.products).toContainEqual({ ...pvc, chosen: true, planned: 1 })
      const branch = (await s.host.registry.list(projectId)).find(b => b.branchId === done.branchId)
      const head = await (await s.host.open(branch!.modelId))!.store.head()
      const runs = elementValues(head.elements).flatMap(e => e.kind === 'run_segment' && e.size.shape === 'pipe' ? [e] : [])
      expect(runs.map(r => [r.size, r.provenance?.importChoices?.map(c => c.kind)])).toEqual(expect.arrayContaining([
        [{ shape: 'pipe', nominalMm: 38.1, material: 'pvc', spec: 'dwv_sch40' }, ['pipe_material']],
        [expect.objectContaining({ nominalMm: 12.7, material: 'copper' }), ['pipe_size']],
      ]))
      expect(runs).toHaveLength(2)
      // A choice is read only from the report it was offered in: not again from the run that used it.
      expect((await start(s, referenceId, choose([pvc.id], retry.runId))).status).toBe(409)
      expect(await s.host.main.sequencer.head()).toEqual(before)
    } finally {
      await s.close()
    }
  })

  /** Sanitary drains sloped 100 mm in 3 m until levelFrom, each [outside diameter, the file's material word], apartMm between them. */
  function drains(pipes: readonly (readonly [number, string])[], levelFrom = Infinity, apartMm = 1000): typeof IFC {
    const t = startIfc()
    pipes.forEach(([od, word], i) => {
      const drain = segment(t, 'IFCPIPESEGMENT', `Drain ${i}`, [0, i * apartMm, i >= levelFrom ? 3000 : 3100], [3000, i * apartMm, 3000], { r: od / 2 })
      t.pset('Mechanical', [drain.id], { 'System Classification': 'Sanitary', 'System Name': 'Sanitary 1', Material: word })
    })
    return Buffer.from(t.text())
  }

  /** Link `file` for plumbing, propose it once with nothing chosen, and hand back its report and a way to choose from it. */
  async function firstReport(s: Served, file: typeof IFC) {
    const { referenceId } = await link(s, true, undefined, file)
    await s.linked.linkedModels.update!({ projectId, referenceId, patch: { disciplines: ['plumbing'] } })
    const version = async () => proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version
    const { runId } = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: await version(), name: 'As drawn' })).body)
    const materials = (await finished(s, referenceId, runId)).report?.pipeMaterialReview?.materials ?? []
    const id = (product: string) => {
      const found = materials.flatMap(m => m.products).find(g => g.product === product)
      if (!found) throw new Error(`${product} is not offered`)
      return found.id
    }
    const choose = async (groupIds: string[]) => start(s, referenceId, { agreementVersion: await version(), name: 'Chosen', choosePipeMaterialsFromRun: { runId, groupIds } })
    return { referenceId, materials, id, choose }
  }

  it('counts only landed pipes when a chosen level drain is left out for overlapping another', async () => {
    const s = await serve(dir, inProcessReader)
    try {
      const { referenceId, id, choose } = await firstReport(s, drains([[48.26, 'Plastic'], [48.26, 'Plastic'], [15.875, 'Plastic']], 1, 40))
      const { runId } = proposeStartedSchema.parse((await choose([id('PVC DWV, schedule 40')])).body)
      const done = await finished(s, referenceId, runId)
      const branch = (await s.host.registry.list(projectId)).find(b => b.branchId === done.branchId)
      const head = await (await s.host.open(branch!.modelId))!.store.head()
      expect(elementValues(head.elements).filter(e => e.kind === 'run_segment')).toHaveLength(1)
      expect(done.report?.pipeMaterialReview?.materials[0]?.products).toContainEqual(expect.objectContaining({ chosen: true, planned: 2 }))
      expect(done.report).toMatchObject({ converted: 1, stayLinked: 2 })
      expect(done.report?.summary).toMatch(/^Converted 1 pipe[.]/)
      expect(done.report?.classes).toContainEqual(expect.objectContaining({ label: 'Pipe', converted: 1 }))
      expect(done.report?.classes.flatMap(c => c.linked).reduce((n, row) => n + row.count, 0)).toBe(2)
    } finally {
      await s.close()
    }
  })

  it('retries all 100 long material names within the existing request limit', async () => {
    const s = await serve(dir, inProcessReader)
    try {
      const names = Array.from({ length: 100 }, (_, i) => '管'.repeat(253) + String(i).padStart(2, '0'))
      const { referenceId, materials, choose } = await firstReport(s, drains(names.map(name => [48.26, name])))
      expect(materials.map(m => m.key)).toEqual(names)
      const selections = materials.map(m => m.products.find(p => p.product === 'PVC DWV, schedule 40')!.id)
      const { runId } = proposeStartedSchema.parse((await choose(selections)).body)
      expect(await finished(s, referenceId, runId)).toMatchObject({ status: 'done', report: { converted: 100 } })
    } finally {
      await s.close()
    }
  })

  it('takes one product for a material the file spells two ways, and refuses two', async () => {
    const s = await serve(dir, inProcessReader)
    try {
      // PVC DWV fits only the first pipe and CPVC only the second.
      const { referenceId, materials, id, choose } = await firstReport(s, drains([[48.26, 'Plastic'], [15.875, 'PLASTIC']]))
      expect(materials.map(m => [m.wordings, m.count])).toEqual([[['Plastic', 'PLASTIC'], 2]])
      const both = await choose([id('PVC DWV, schedule 40'), id('CPVC, SDR 11')])
      expect(both).toMatchObject({ status: 409, body: { error: 'Choose one product for each pipe material. Nothing was started.' } })
      const { runId } = proposeStartedSchema.parse((await choose([id('PVC DWV, schedule 40')])).body)
      expect(await finished(s, referenceId, runId)).toMatchObject({ status: 'done', report: { converted: 1 } })
    } finally {
      await s.close()
    }
  })

  it('does not carry a choice over to a changed file, even one offering the same product for the same material', async () => {
    const s = await serve(dir, inProcessReader)
    try {
      const { referenceId, id, choose } = await firstReport(s, drains([[48.26, 'Plastic']]))
      const pvc = id('PVC DWV, schedule 40')
      await link(s, true, referenceId, drains([[48.26, 'Plastic'], [60.325, 'Plastic']]))
      const refused = await choose([pvc])
      expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining('no longer matches this linked file') } })
      // The new version's own report offers the very same id.
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version
      const { runId } = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'Changed file' })).body)
      const again = await finished(s, referenceId, runId)
      expect(again.report?.pipeMaterialReview?.materials[0]?.products.map(g => g.id)).toContain(pvc)
      expect(again.report?.converted).toBe(0)
    } finally {
      await s.close()
    }
  })

  it('undoing a landed import takes the chosen pipe out, and undoing that brings it back with its choice', async () => {
    const s = await serve(dir, inProcessReader)
    try {
      const { referenceId, id, choose } = await firstReport(s, drains([[48.26, 'Plastic']]))
      const { runId } = proposeStartedSchema.parse((await choose([id('PVC DWV, schedule 40')])).body)
      const done = await finished(s, referenceId, runId)
      const branch = (await s.host.registry.list(projectId)).find(b => b.branchId === done.branchId)
      const served = await s.host.open(branch!.modelId)
      const pipes = async () => elementValues((await served!.store.head()).elements).filter(e => e.kind === 'run_segment')
      const landed = await pipes()
      expect(landed).toEqual([expect.objectContaining({ provenance: expect.objectContaining({ importChoices: [expect.objectContaining({ kind: 'pipe_material', fileMaterial: 'Plastic' })] }) })])
      const undoLast = async () => {
        const { revision } = await served!.sequencer.head()
        const outcome = await served!.sequencer.submit({ idempotencyKey: `undo-pipe-choice-${revision}`, baseRevision: revision, clientSessionId: 'undo-pipe-choice',
          actor: { id: person.userId, name: 'Priya', kind: 'human' }, command: { type: 'undo', revision } })
        expect(outcome.status).toBe('committed')
      }
      expect((await served!.store.changesSince(branch!.baseRevision)).map(c => c.command.type)).toEqual(['import_elements'])
      await undoLast()
      expect(await pipes()).toEqual([])
      await undoLast()
      expect(await pipes()).toEqual(landed)
    } finally {
      await s.close()
    }
  })

  it('accepts the disclosure once per person but pins each start to the file version and placement shown', async () => {
    const held = heldReader();
    const s = await serve(dir, held.reader);
    try {
      const a = await link(s);
      const b = await link(s);
      const agreement = async (id: string) => proposeStateSchema.parse((await state(s, id)).body).agreement;
      const seen = await agreement(a.referenceId);
      const request = { agreementVersion: seen.version, name: 'Reviewed A' };
      expect((await start(s, b.referenceId, request)).status).toBe(409);
      expect((await s.port.start({ projectId: 'other', referenceId: a.referenceId, body: request })).status).toBe(404);
      expect((await agreement(a.referenceId)).acceptedAt).toBeNull();
      const { runId } = proposeStartedSchema.parse((await start(s, a.referenceId, request)).body);
      expect((await agreement(a.referenceId)).acceptedAt).toEqual(expect.any(String));
      expect((await s.port.stop({ projectId: 'other', referenceId: a.referenceId, runId })).ok).toBe(false);
      expect(held.calls[0]!.cancelled).toBe(false);
      expect((await agreement(b.referenceId)).acceptedAt).toEqual(expect.any(String));
      const other = await s.proposals.state(projectId, a.referenceId, 'other-person');
      expect(proposeStateSchema.parse(other.body).agreement.acceptedAt).toBeNull();
      await s.port.stop({ projectId, referenceId: a.referenceId, runId });
      expect((await finished(s, a.referenceId, runId)).status).toBe('cancelled');

      // A new version of the same reference invalidates the previous dialog, even at the same digest.
      await link(s, true, a.referenceId);
      const updated = await agreement(a.referenceId);
      expect(updated.acceptedAt).toEqual(expect.any(String));
      expect((await start(s, a.referenceId, request)).status).toBe(409);
      await s.linked.linkedModels.update!({ projectId, referenceId: a.referenceId, patch: { adjustment: { x: 2, y: 0, z: 0, rotationDeg: 0 } } });
      expect((await start(s, a.referenceId, { ...request, agreementVersion: updated.version })).status).toBe(409);
      expect(held.calls).toHaveLength(1);
      expect(await s.host.registry.list(projectId)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('refuses to land a superseded file after a slow read', async () => {
    const held = heldReader();
    const s = await serve(dir, held.reader);
    try {
      const { referenceId } = await link(s);
      const before = await s.host.main.sequencer.head();
      const { agreement } = proposeStateSchema.parse((await state(s, referenceId)).body);
      const { runId } = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: agreement.version, name: 'Previous' })).body);
      await link(s, true, referenceId);
      const call = held.calls[0]!;
      call.release(readIfcSource(IFC.toString('utf8'), call.read));
      expect(await finished(s, referenceId, runId)).toMatchObject({ status: 'failed', branchId: null, landed: 0 });
      expect(await s.host.registry.list(projectId)).toEqual([]);
      expect((await s.host.main.sequencer.head()).revision).toBe(before.revision);
    } finally {
      await s.close();
    }
  });

  it.each(['Stop', 'Move', 'Failed source check'])('closes the proposal when %s arrives during the last commit', async (action) => {
    let release!: () => void;
    let committed = false;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const s = await serve(dir, inProcessReader, { afterSubmit: () => { committed = true; return gate; } });
    try {
      const { referenceId } = await link(s);
      const before = await s.host.main.sequencer.head();
      const { agreement } = proposeStateSchema.parse((await state(s, referenceId)).body);
      const { runId } = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: agreement.version, name: 'Late change' })).body);
      await waitFor(async () => committed, Boolean);
      expect((await progress(s, referenceId, runId)).status).toBe('landing');
      if (action === 'Stop') {
        expect((await s.port.stop({ projectId, referenceId, runId })).ok).toBe(true);
      } else if (action === 'Move') {
        await s.linked.linkedModels.update!({ projectId, referenceId, patch: { adjustment: { x: 3, y: 0, z: 0, rotationDeg: 0 } } });
      } else {
        jest.spyOn(s.store, 'proposalSource').mockRejectedValueOnce(new Error('source unavailable'));
      }
      release();
      expect(await finished(s, referenceId, runId)).toMatchObject({ status: action === 'Stop' ? 'cancelled' : 'failed', branchId: null });
      expect((await s.host.registry.list(projectId)).map((b) => b.state)).toEqual(['closed']);
      expect((await s.host.main.sequencer.head()).revision).toBe(before.revision);
    } finally {
      release();
      await s.close();
    }
  });

  it('reads the file where the person moved it, in millimetres', async () => {
    const held = heldReader();
    const s = await serve(dir, held.reader);
    try {
      const { referenceId } = await link(s);
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { adjustment: { x: 2.5, y: -1, z: 0.25, rotationDeg: 90 } } });
      const agreement = proposeStateSchema.parse((await state(s, referenceId)).body).agreement;
      const { runId } = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: agreement.version, name: 'Moved' })).body);
      await waitFor(async () => held.calls.length, (n) => n === 1);
      expect(held.calls[0]!.read).toMatchObject({ placement: { dx: 2500, dy: -1000, dz: 250, rotationDeg: 90 }, collectObjectEvidence: true });
      await s.port.stop({ projectId, referenceId, runId });
      expect((await finished(s, referenceId, runId)).status).toBe('cancelled');
    } finally {
      await s.close();
    }
  });

  it('says why it cannot run before the file is converted, and refuses to start', async () => {
    const s = await serve(dir, inProcessReader);
    try {
      const { referenceId } = await link(s, false);
      const view = proposeStateSchema.parse((await state(s, referenceId)).body);
      expect(view.blocked).toMatch(/isn't ready yet/);
      const refused = await start(s, referenceId, { agreementVersion: view.agreement.version, name: 'Too soon' });
      expect(refused).toEqual({ status: 409, body: { error: expect.stringMatching(/isn't ready yet/) } });
      expect(await s.host.registry.list(projectId)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('refuses requests it cannot trust or read, and makes no branch', async () => {
    const s = await serve(dir, inProcessReader);
    try {
      const { referenceId } = await link(s);
      const version = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      expect((await start(s, referenceId, { agreementVersion: 'old', name: 'X' })).status).toBe(409);
      expect((await start(s, referenceId, { agreementVersion: version, name: ' ' })).status).toBe(400);
      expect((await start(s, referenceId, { agreementVersion: version, name: 'x'.repeat(71) })).status).toBe(400);
      expect((await start(s, '00000000-0000-4000-8000-000000000000', { agreementVersion: version, name: 'X' })).status).toBe(404);
      expect((await state(s, 'not-an-id')).status).toBe(400);
      // A file path, or any field it doesn't know, is not accepted.
      const withPath = await s.get('/api/local/propose-changes/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, referenceId, agreementVersion: version, name: 'X', ifcPath: '/etc/passwd' }) });
      expect(withPath.status).toBe(400);
      expect((await s.get(`/api/local/propose-changes/state?projectId=other&referenceId=${referenceId}`)).status).toBe(404);
      const crossSite = await s.get('/api/local/propose-changes/start', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.com' }, body: '{}' });
      expect(crossSite.status).toBe(403);
      expect((await s.get('/api/local/propose-changes/run/00000000-0000-4000-8000-000000000000?projectId=local-demo')).status).toBe(404);
      expect(await s.host.registry.list(projectId)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('stops a read, runs one at a time, and says why a file did not read', async () => {
    const held = heldReader();
    const s = await serve(dir, held.reader);
    try {
      const { referenceId } = await link(s);
      const version = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const first = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: version, name: 'One' })).body);
      const busy = await start(s, referenceId, { agreementVersion: version, name: 'Two' });
      expect(busy).toEqual({ status: 409, body: { error: expect.stringMatching(/still converting/) } });
      expect((await (await s.port.stop({ projectId, referenceId, runId: first.runId })).json())).toEqual({ ok: true });
      expect(held.calls[0]!.cancelled).toBe(true);
      expect(await finished(s, referenceId, first.runId)).toMatchObject({ status: 'cancelled', branchId: null, error: expect.stringMatching(/Main didn't change/) });

      const broken = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: version, name: 'Three' })).body);
      await waitFor(async () => held.calls.length, (n) => n === 2);
      held.calls[1]!.release();
      expect(await finished(s, referenceId, broken.runId)).toMatchObject({ status: 'failed', branchId: null, error: expect.stringMatching(/couldn't be read as an IFC model/) });
      expect(await s.host.registry.list(projectId)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('rejects a valid IFC substituted for the stored file before conversion', async () => {
    const ifcPath = path.join(dir, 'shell.ifc');
    await writeFile(ifcPath, walls(1));
    const read = { sourceId: 'v1', label: 'Shell', disciplines: ['architecture'], collectObjectEvidence: true };
    await expect(childProcessReader({ ifcPath, expectedSha256: sha256(IFC), read }).result).rejects.toThrow(/no longer matches/);
  }, 60_000);

  it('reads a real file in its own process, and refuses a broken one', async () => {
    const ifcPath = path.join(dir, 'shell.ifc');
    await writeFile(ifcPath, IFC);
    const read = { sourceId: 'v1', label: 'Shell', disciplines: ['architecture'], collectObjectEvidence: true };
    const source = await childProcessReader({ ifcPath, expectedSha256: sha256(IFC), read }).result;
    // Which file it was, by the digest of the very bytes it read.
    expect(source).toEqual({ ...readIfcSource(IFC.toString('utf8'), read), file: { digest: `sha384:${createHash('sha384').update(IFC).digest('hex')}`, schema: 'IFC4' } });
    // A byte that isn't UTF-8 changes the text, not which file it was.
    const start = 'ISO-10303-21;'.length;
    const odd = Buffer.concat([IFC.subarray(0, start), Buffer.from('/* \u00e4 */', 'latin1'), IFC.subarray(start)]);
    await writeFile(path.join(dir, 'latin.ifc'), odd);
    const other = await childProcessReader({ ifcPath: path.join(dir, 'latin.ifc'), expectedSha256: sha256(odd), read }).result;
    expect(other).toMatchObject({ file: { digest: `sha384:${createHash('sha384').update(odd).digest('hex')}` } });
    await writeFile(path.join(dir, 'broken.ifc'), 'not an ifc file');
    await expect(childProcessReader({ ifcPath: path.join(dir, 'broken.ifc'), expectedSha256: sha256('not an ifc file'), read }).result).rejects.toThrow(/couldn't be read as an IFC model/);
    await writeFile(path.join(dir, 'empty.ifc'), '');
    await expect(childProcessReader({ ifcPath: path.join(dir, 'empty.ifc'), expectedSha256: sha256(''), read }).result).rejects.toThrow(/couldn't be read as an IFC model/);
    // A file that went away is not called unreadable.
    await expect(childProcessReader({ ifcPath: path.join(dir, 'gone.ifc'), expectedSha256: sha256(''), read }).result).rejects.toThrow(/isn't kept on this computer any more/);
  }, 60_000);

  it('gets a large answer back whole from the reader process', async () => {
    const ifcPath = path.join(dir, 'walls.ifc');
    const text = walls(4000);
    await writeFile(ifcPath, text);
    const source = await childProcessReader({ ifcPath, expectedSha256: sha256(text), read: { sourceId: 'v1', label: 'Walls', disciplines: ['architecture'], collectObjectEvidence: true } }).result;
    expect(source.products).toHaveLength(4000);
  }, 60_000);

  it('stops reading when the dev server that started the reader is killed', async () => {
    const ifcPath = path.join(dir, 'many-walls.ifc');
    const text = walls(100_000);
    await writeFile(ifcPath, text);
    // Stands in for the dev server: starts the reader as the dev server does, then is killed mid-read.
    const parentScript = path.join(dir, 'parent.mjs');
    await writeFile(parentScript, `
      import { fork } from 'node:child_process';
      const [script, ifcPath] = process.argv.slice(2);
      const child = fork(script, [], { execArgv: ['--import', 'tsx'], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      child.send({ ifcPath, expectedSha256: '${sha256(text)}', read: { sourceId: 'v1', label: 'Walls', disciplines: ['architecture'] } });
      child.on('message', () => console.log('answered'));
      console.log(child.pid);
      setInterval(() => {}, 1000);
    `);
    const parent = spawn(process.execPath, [parentScript, path.join(ROOT, 'packages/bim-devserver/src/linked-read.ts'), ifcPath], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    parent.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    const pid = Number((await waitFor(async () => out, (o) => /^\d+\n/.test(o))).split('\n')[0]);
    // Well into the read (starting the reader and loading the file take about a second; the read takes seconds more).
    await new Promise((r) => setTimeout(r, 1500));
    expect(alive(pid)).toBe(true);
    parent.kill('SIGKILL');
    await once(parent, 'exit');
    const killedAt = Date.now();
    await waitFor(async () => alive(pid), (a) => !a);
    expect(Date.now() - killedAt).toBeLessThan(1000);
    expect(out).not.toContain('answered');
  }, 60_000);

  it('says why a reader ended, in words that are true', () => {
    const none = { answer: null, stopped: null, code: 0, signal: null, errText: '' } as const;
    expect(readerOutcome(none)).toEqual({ error: expect.stringMatching(/stopped before it finished/) });
    expect(readerOutcome(none)).not.toEqual({ error: expect.stringMatching(/Export it again/) });
    expect(readerOutcome({ ...none, code: 134, errText: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory' })).toEqual({ error: expect.stringMatching(/ran out of memory/) });
    expect(readerOutcome({ ...none, code: null, signal: 'SIGKILL' })).toEqual({ error: expect.stringMatching(/ran out of memory/) });
    expect(readerOutcome({ ...none, stopped: 'Stopped.', code: null, signal: 'SIGKILL' })).toEqual({ error: 'Stopped.' });
    expect(readerOutcome({ ...none, answer: { ok: false, message: 'Its own reason.' } })).toEqual({ error: 'Its own reason.' });
  });

  /** A round run 3 m long that rises `rise` for each metre along, on its own. */
  function roundRun(t: IfcText, entity: string, type: string, name: string, i: number, rise: number, radius: number) {
    const n = Math.hypot(1, rise);
    return t.product('Level 1', entity, name, [i * 4000, 14_000, 2800], t.body([t.extrude(t.circle(radius), 3000, t.axis3([0, 0, 0], [1 / n, 0, rise / n], [0, 1, 0]))]), type);
  }

  const TILTS = [0.15, 0.16, 0.17, 0.18, 0.19, 0.2];

  /** Six conduits that each rise at an angle the model refuses on landing, optionally with four walls and a level duct that convert. */
  function refusedConduits(withConvertibleItems = false): typeof IFC {
    const t = IfcText.start('mm');
    t.storey('Level 1', 0);
    if (withConvertibleItems) {
      for (let i = 0; i < 4; i++) t.wall('Level 1', `Wall ${i + 1}`, [0, i * 2000], 6000, 200, 3000);
      t.assign(t.system('Supply Air 1', 'AIRCONDITIONING'), [roundRun(t, 'IFCDUCTSEGMENT', '.RIGIDSEGMENT.', 'Duct', 6, 0, 100)]);
    }
    const conduits = TILTS.map((rise, i) => roundRun(t, 'IFCCABLECARRIERSEGMENT', '.CONDUITSEGMENT.', `Conduit ${i}`, i, rise, 11.7));
    // A round shape says nothing of a trade size, so the file states it. Without one they would stay linked before landing.
    const size = [t.add('IFCPROPERTYSINGLEVALUE', "'diameter',$,IFCPOSITIVELENGTHMEASURE(19.05),$"), t.add('IFCPROPERTYSINGLEVALUE', "'conduitType',$,IFCLABEL('emt'),$")];
    const stated = t.add('IFCPROPERTYSET', `${t.guid()},$,'MutinyBIM_Run',$,(${size.map((id) => `#${id}`).join(',')})`);
    t.add('IFCRELDEFINESBYPROPERTIES', `${t.guid()},$,$,$,(${conduits.map((id) => `#${id}`).join(',')}),#${stated}`);
    t.assign(t.system('Power 1', 'ELECTRICAL'), conduits);
    return Buffer.from(t.text());
  }
  /** Why each of the six stayed linked: the model's own refusal, on landing. */
  const REFUSED = expect.stringMatching(/^6 converted items didn't fit the model and stay on the linked model \(.*isn't level .*, straight up and down, or at a .* slope/);

  /** Six rigid ducts at the same slopes. */
  function tiltedDucts(): typeof IFC {
    const t = IfcText.start('mm');
    t.storey('Level 1', 0);
    t.assign(t.system('Supply Air 1', 'AIRCONDITIONING'), TILTS.map((rise, i) => roundRun(t, 'IFCDUCTSEGMENT', '.RIGIDSEGMENT.', `Duct ${i}`, i, rise, 100)));
    return Buffer.from(t.text());
  }

  /** Four walls, and seven flexible ducts with no axis or ports, the first of them level. */
  function flexibleDucts(): typeof IFC {
    const t = IfcText.start('mm');
    t.storey('Level 1', 0);
    for (let i = 0; i < 4; i++) t.wall('Level 1', `Wall ${i + 1}`, [0, i * 2000], 6000, 200, 3000);
    t.assign(t.system('Supply Air 1', 'AIRCONDITIONING'), [0, ...TILTS].map((rise, i) => roundRun(t, 'IFCDUCTSEGMENT', '.FLEXIBLESEGMENT.', `Duct ${i}`, i, rise, 100)));
    return Buffer.from(t.text());
  }

  const preview = async (s: Served, referenceId: string, body: unknown) => {
    const res = await s.port.preview!({ projectId, referenceId, body });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  /** The in-process reader, counting its reads. */
  function countedReader() {
    const count = { reads: 0 };
    const reader: LinkedReader = (input) => { count.reads += 1; return inProcessReader(input); };
    return { reader, count };
  }

  it('previews exactly what the proposal then reports, with the model’s own refusals, makes no branch, and reads the file once', async () => {
    const { reader, count } = countedReader();
    const s = await serve(dir, reader, { chunkSize: 3 });
    try {
      const { referenceId } = await link(s, true, undefined, refusedConduits(true));
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { disciplines: ['architecture', 'mechanical', 'electrical'] } });
      const before = await s.host.main.sequencer.head();
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const asked = await preview(s, referenceId, { agreementVersion });
      expect(asked.status).toBe(202);
      const { runId } = proposeStartedSchema.parse(asked.body);
      const previewed = await finished(s, referenceId, runId);
      expect(previewed).toMatchObject({ status: 'done', branchId: null, error: null });
      expect(previewed.report).toMatchObject({ converted: 5, stayLinked: 6 });
      expect(previewed.report?.classes.flatMap((c) => c.linked)).toContainEqual({ reason: 'the model refused the conversion', count: 6 });
      expect(previewed.report?.notes).toContainEqual(REFUSED);
      // It names no records: there is no branch for them to be on.
      expect(previewed.report?.objectEvidence).toBeUndefined();
      expect(await s.host.registry.list(projectId)).toEqual([]);
      expect(await s.host.main.sequencer.head()).toEqual(before);

      const made = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'Shell' })).body);
      const done = await finished(s, referenceId, made.runId);
      expect(done.status).toBe('done');
      const { objectEvidence, firstSave, ...report } = done.report!;
      expect(firstSave?.revision).toBeGreaterThan(0);
      expect(objectEvidence?.rows.length).toBeGreaterThan(0);
      expect(previewed.report).toEqual(report);
      expect(count.reads).toBe(1);
      // The kept read is used once.
      const again = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'Shell 2' })).body);
      expect((await finished(s, referenceId, again.runId)).status).toBe('done');
      expect(count.reads).toBe(2);
    } finally {
      await s.close();
    }
  });

  it('keeps even a level flexible duct linked without an explicit axis and matching ports', async () => {
    const s = await serve(dir, inProcessReader, { chunkSize: 3 });
    try {
      const { referenceId } = await link(s, true, undefined, flexibleDucts());
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { disciplines: ['architecture', 'mechanical'] } });
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const asked = proposeStartedSchema.parse((await preview(s, referenceId, { agreementVersion })).body);
      const predicted = await finished(s, referenceId, asked.runId);
      expect(predicted).toMatchObject({ status: 'done', branchId: null, report: { converted: 4, stayLinked: 7 } });
      expect(predicted.report?.classes.flatMap((c) => c.linked)).toContainEqual({
        reason: 'its flexible shape has no readable three-dimensional axis and body', count: 7,
      });
      expect(await s.host.registry.list(projectId)).toEqual([]);
      const made = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'Walls only' })).body);
      const actual = await finished(s, referenceId, made.runId);
      expect(actual).toMatchObject({ status: 'done', branchId: expect.any(String), report: { converted: 4, stayLinked: 7 } });
      expect(actual.report?.classes).toEqual(predicted.report?.classes);
    } finally {
      await s.close();
    }
  });

  it('previews zero conversions when a proposal makes a branch but every run is refused on landing', async () => {
    const s = await serve(dir, inProcessReader, { chunkSize: 3 });
    try {
      const { referenceId } = await link(s, true, undefined, refusedConduits());
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { disciplines: ['electrical'] } });
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const asked = proposeStartedSchema.parse((await preview(s, referenceId, { agreementVersion })).body);
      const predicted = await finished(s, referenceId, asked.runId);
      expect(predicted).toMatchObject({ status: 'done', branchId: null, report: { converted: 0, stayLinked: 6 } });
      expect(predicted.report?.classes.flatMap((c) => c.linked)).toEqual([{ reason: 'the model refused the conversion', count: 6 }]);
      expect(predicted.report?.notes).toContainEqual(REFUSED);
      expect(await s.host.registry.list(projectId)).toEqual([]);

      const made = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'Conduits' })).body);
      const actual = await finished(s, referenceId, made.runId);
      expect(actual).toMatchObject({ status: 'done', branchId: expect.any(String), report: { converted: 0, stayLinked: 6 } });
      expect(actual.report?.classes).toEqual(predicted.report?.classes);
      expect(actual.report?.notes).toContainEqual(REFUSED);
      expect(await s.host.registry.list(projectId)).toContainEqual(expect.objectContaining({ branchId: actual.branchId }));
    } finally {
      await s.close();
    }
  });

  it('brings in tilted ducts at the slopes the file draws, as the preview said', async () => {
    const s = await serve(dir, inProcessReader, { chunkSize: 3 });
    try {
      const { referenceId } = await link(s, true, undefined, tiltedDucts());
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { disciplines: ['mechanical'] } });
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const asked = proposeStartedSchema.parse((await preview(s, referenceId, { agreementVersion })).body);
      const predicted = await finished(s, referenceId, asked.runId);
      expect(predicted).toMatchObject({ status: 'done', branchId: null, report: { converted: 6, stayLinked: 0 } });
      expect(predicted.report?.classes.flatMap((c) => c.linked)).toEqual([]);
      expect(await s.host.registry.list(projectId)).toEqual([]);

      const made = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'Ducts' })).body);
      const actual = await finished(s, referenceId, made.runId);
      expect(actual).toMatchObject({ status: 'done', branchId: expect.any(String) });
      const { objectEvidence, firstSave, ...report } = actual.report!;
      expect(objectEvidence?.rows.map((row) => row.outcome)).toEqual(TILTS.map(() => 'converted'));
      expect(firstSave?.revision).toBeGreaterThan(0);
      expect(report).toEqual(predicted.report);

      const branch = (await s.host.registry.list(projectId)).find((b) => b.branchId === actual.branchId);
      const head = await (await s.host.open(branch!.modelId))!.store.head();
      const ducts = elementValues(head.elements).flatMap((e) => (e.kind === 'run_segment' ? [e] : []));
      expect(ducts.map((d) => d.domain)).toEqual(TILTS.map(() => 'duct'));
      const slopes = ducts.map((d) => Math.abs(d.end.z - d.start.z) / Math.hypot(d.end.x - d.start.x, d.end.y - d.start.y)).sort((a, b) => a - b);
      TILTS.forEach((rise, i) => expect(slopes[i]).toBeCloseTo(rise, 5));
    } finally {
      await s.close();
    }
  });

  it('reads the file again when the link moved, or the preview’s read was let go', async () => {
    const { reader, count } = countedReader();
    const s = await serve(dir, reader, { keepReadingMs: 0 });
    try {
      const { referenceId } = await link(s);
      const version = async () => proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const run = async (asked: { status: number; body: unknown }) => finished(s, referenceId, proposeStartedSchema.parse(asked.body).runId);
      const agreementVersion = await version();
      expect((await run(await preview(s, referenceId, { agreementVersion }))).status).toBe('done');
      await new Promise((r) => setTimeout(r, 20));
      expect((await run(await start(s, referenceId, { agreementVersion, name: 'Later' }))).status).toBe('done');
      expect(count.reads).toBe(2);
    } finally {
      await s.close();
    }
    const kept = await serve(dir, reader);
    try {
      const { referenceId } = await link(kept);
      const version = async () => proposeStateSchema.parse((await state(kept, referenceId)).body).agreement.version;
      const agreementVersion = await version();
      const first = proposeStartedSchema.parse((await preview(kept, referenceId, { agreementVersion })).body);
      expect((await finished(kept, referenceId, first.runId)).status).toBe('done');
      await kept.linked.linkedModels.update!({ projectId, referenceId, patch: { adjustment: { x: 2, y: 0, z: 0, rotationDeg: 0 } } });
      expect((await start(kept, referenceId, { agreementVersion, name: 'Old place' })).status).toBe(409);
      expect((await preview(kept, referenceId, { agreementVersion })).status).toBe(409);
      const moved = proposeStartedSchema.parse((await start(kept, referenceId, { agreementVersion: await version(), name: 'New place' })).body);
      expect((await finished(kept, referenceId, moved.runId)).status).toBe('done');
      expect(count.reads).toBe(4);
    } finally {
      await kept.close();
    }
  });

  it('starts one read when two requests arrive together', async () => {
    const held = heldReader();
    const s = await serve(dir, held.reader);
    try {
      const { referenceId } = await link(s);
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const input = { projectId, referenceId, agreementVersion, userId: person.userId };
      const both = [() => s.proposals.preview(input), () => s.proposals.start({ ...input, name: 'Together' })];
      for (const [i, asks] of [[both[0]!, both[0]!], [both[1]!, both[1]!], both].entries()) {
        const answers = await Promise.all(asks.map((ask) => ask()));
        expect(answers.map((a) => a.status).sort()).toEqual([202, 409]);
        expect(held.calls).toHaveLength(i + 1);
        const { runId } = proposeStartedSchema.parse(answers.find((a) => a.status === 202)!.body);
        await s.port.stop({ projectId, referenceId, runId });
        expect((await finished(s, referenceId, runId)).status).toBe('cancelled');
      }
    } finally {
      await s.close();
    }
  });

  it('does not reuse a preview’s read once the file on disk was replaced', async () => {
    // Checks the file's digest as the real reader process does.
    const checked: LinkedReader = (input) => ({
      result: (async () => {
        if (sha256(await readFile(input.ifcPath)) !== input.expectedSha256) throw new ReadFailed('The stored file no longer matches this linked version.');
        return inProcessReader(input).result;
      })(),
      cancel: () => undefined,
    });
    const s = await serve(dir, checked);
    try {
      const { referenceId } = await link(s);
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const previewed = proposeStartedSchema.parse((await preview(s, referenceId, { agreementVersion })).body);
      expect((await finished(s, referenceId, previewed.runId)).status).toBe('done');
      const { ifcPath } = (await s.store.proposalSource(projectId, referenceId))!;
      await rm(ifcPath!);
      await writeFile(ifcPath!, walls(1));
      const started = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'Replaced' })).body);
      expect(await finished(s, referenceId, started.runId)).toMatchObject({ status: 'failed', branchId: null, error: expect.stringMatching(/no longer matches/) });
      expect(await s.host.registry.list(projectId)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('stops a preview during its last check of the link, and keeps no read', async () => {
    const { reader, count } = countedReader();
    const s = await serve(dir, reader);
    try {
      const { referenceId } = await link(s);
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const lookUp = s.store.proposalSource.bind(s.store);
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let lookups = 0;
      // A preview looks the link up when it is asked for, after the read, and once more before it finishes.
      const spy = jest.spyOn(s.store, 'proposalSource').mockImplementation(async (...args) => {
        lookups += 1;
        if (lookups === 3) await held;
        return lookUp(...args);
      });
      const { runId } = proposeStartedSchema.parse((await preview(s, referenceId, { agreementVersion })).body);
      await waitFor(async () => lookups, (n) => n === 3);
      expect((await s.port.stop({ projectId, referenceId, runId })).status).toBe(200);
      release();
      expect(await finished(s, referenceId, runId)).toMatchObject({ status: 'cancelled', report: null, branchId: null });
      spy.mockRestore();
      expect(count.reads).toBe(1);
      const started = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion, name: 'After the stop' })).body);
      expect((await finished(s, referenceId, started.runId)).status).toBe('done');
      expect(count.reads).toBe(2);
    } finally {
      await s.close();
    }
  });

  it('stops a preview, refuses a second run beside it, and fails one whose link changed while it read', async () => {
    const held = heldReader();
    const s = await serve(dir, held.reader);
    try {
      const { referenceId } = await link(s);
      const agreementVersion = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      expect((await preview(s, referenceId, {})).status).toBe(400);
      expect((await preview(s, referenceId, { agreementVersion: 'old' })).status).toBe(409);
      const first = proposeStartedSchema.parse((await preview(s, referenceId, { agreementVersion })).body);
      expect((await start(s, referenceId, { agreementVersion, name: 'Beside it' })).status).toBe(409);
      await s.port.stop({ projectId, referenceId, runId: first.runId });
      expect(held.calls[0]!.cancelled).toBe(true);
      expect(await finished(s, referenceId, first.runId)).toMatchObject({ status: 'cancelled', report: null, branchId: null });

      const second = proposeStartedSchema.parse((await preview(s, referenceId, { agreementVersion })).body);
      await waitFor(async () => held.calls.length, (n) => n === 2);
      await s.linked.linkedModels.update!({ projectId, referenceId, patch: { adjustment: { x: 1, y: 0, z: 0, rotationDeg: 0 } } });
      held.calls[1]!.release(readIfcSource(IFC.toString('utf8'), held.calls[1]!.read));
      expect(await finished(s, referenceId, second.runId)).toMatchObject({ status: 'failed', report: null, error: expect.stringMatching(/linked model changed/) });
      expect(await s.host.registry.list(projectId)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('keeps a renamed duplicate within 70 characters, and forgets old finished runs only', async () => {
    const s = await serve(dir, inProcessReader, { keepFinishedRuns: 1 });
    try {
      const { referenceId } = await link(s);
      const version = proposeStateSchema.parse((await state(s, referenceId)).body).agreement.version;
      const long = 'L'.repeat(70);
      const first = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: version, name: long })).body);
      expect((await finished(s, referenceId, first.runId)).status).toBe('done');
      const second = proposeStartedSchema.parse((await start(s, referenceId, { agreementVersion: version, name: long })).body);
      expect((await finished(s, referenceId, second.runId)).status).toBe('done');
      const names = (await s.host.registry.list(projectId)).map((b) => b.name);
      expect(names).toHaveLength(2);
      expect(names.every((n) => n.length <= 70)).toBe(true);
      expect(new Set(names).size).toBe(2);
      // Only one finished run is kept: the first was forgotten when the second started, and the second still answers.
      expect((await s.port.progress({ projectId, referenceId, runId: first.runId, jobId: first.runId })).status).toBe(404);
      expect((await progress(s, referenceId, second.runId)).report).not.toBeNull();
    } finally {
      await s.close();
    }
  });
});
