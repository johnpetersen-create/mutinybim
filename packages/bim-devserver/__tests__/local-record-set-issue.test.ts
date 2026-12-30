/**
 * @jest-environment node
 *
 * End-to-end local drawing-set route test for #2294:
 * - As-built copy provenance check (refuses `as_built` on Main `design_record`, succeeds on `as_built` copy & matching saved version)
 * - Per-sheet PDFs stored & served with sha256 and sha512 digests
 * - Host ML-DSA-87 signing & CNSA 1.0 interim P-384 + ML-DSA-87 counter-signing
 * - Deliverable matrix verified `Signed` rows + history links
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import {
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  ML_DSA_87_ALG,
  parseBranchModelId,
  RECORD_SET_INTERIM_ALG,
  type Command,
  type ModelState,
} from '@permitzip/bim-kernel';
import { forkLineage, lineageModelId, ROOT_LINEAGE_ID } from '@permitzip/bim-kernel/lineages';
import { InMemoryBranchHost, type SyncHub } from '@permitzip/bim-sync';
import type { IssueSetResult, SetHistory } from '@permitzip/bim-editor/contracts/bim/drawing-set-results';
import { createDemoDrawingSets } from '../../bim-editor/demo/local-drawing-sets';
import type { SetStatus } from '../../bim-editor/src/editor/views-sheets/drawing-set-client';
import { localDrawingSets } from '../src/drawing-sets';
import { withMlDsa } from '../../bim-kernel/__tests__/ml-dsa-runtime';

function seedModel(): ModelState {
  let m: ModelState = { modelId: 'rec-demo', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const cmds: Command[] = [
    { type: 'create_sheet', sheetId: 'sheet-a101', number: 'A-101', name: 'RECORD PLAN' },
    { type: 'create_sheet', sheetId: 'sheet-a102', number: 'A-102', name: 'RECORD DETAILS' },
    { type: 'add_field_block', itemId: 'note-1', sheetId: 'sheet-a101', at: { x: 40, y: 40 }, block: { template: 'As built wall note.' } },
  ];
  for (const cmd of cmds) {
    const res = executeCommand(m, cmd);
    if (!res.ok) throw new Error(res.error.message);
    m = { ...res.model, revision: asRevision(m.revision + 1) };
  }
  return m;
}

describe('local drawing-sets record-set issue route (#2294)', () => {
  withMlDsa('enforces as-built provenance, stores per-sheet PDFs, signs with ML-DSA-87 and interim P-384+ML-DSA-87, and populates Signed deliverable rows', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mutiny-local-record-set-'));
    const initial = seedModel();
    const models = await InMemoryBranchHost.start(initial);
    const mainHead = await models.main.sequencer.head();
    await models.registry.saveVersion({
      modelId: initial.modelId,
      revision: Number(mainHead.revision),
      name: 'Closeout Freeze',
      savedBy: 'Priya',
    });
    const rootRow = (await models.registry.rows(initial.modelId)).find((r) => r.lineage.id === ROOT_LINEAGE_ID)!;
    const { id: _pending, ...asBuiltLineage } = forkLineage({
      id: 'pending',
      parent: rootRow.lineage,
      revision: mainHead.revision,
      parentHead: mainHead.revision,
      role: 'as_built',
      name: 'As-built record copy',
      createdBy: { provider: 'local-host', subject: 'local-priya', kind: 'person', displayName: 'Priya' },
      createdAt: '2026-12-30T09:00:00Z',
    });
    const asBuiltRow = await models.registry.createCopy({ baseModelId: initial.modelId, lineage: asBuiltLineage, editScope: 'named' });
    const asBuiltModelId = lineageModelId(initial.modelId, asBuiltRow.lineage);

    const handler = localDrawingSets(
      dir,
      initial.modelId,
      (id) => models.open(id),
      async (modelId) => {
        const parsed = parseBranchModelId(modelId);
        const lineageId = parsed ? parsed.branchId : ROOT_LINEAGE_ID;
        const rows = await models.registry.rows(initial.modelId);
        const row = rows.find((r) => r.lineage.id === lineageId);
        const versions = await models.registry.versions(modelId);
        return {
          lineageRole: row?.lineage.role ?? null,
          lineageName: row?.lineage.name ?? null,
          savedVersions: versions.map((v) => ({ name: v.name, revision: v.revision })),
        };
      },
    );

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      void handler(req, res, url).then((handled) => {
        if (!handled) res.writeHead(404).end();
      });
    });
    const wss = new WebSocketServer({ server, path: '/sync' });
    wss.on('connection', (ws) => {
      const conn = { id: randomUUID(), send: (msg: string) => { if (ws.readyState === ws.OPEN) ws.send(msg); } };
      let joined: SyncHub | null = null;
      let queue: Promise<void> = Promise.resolve();
      const receive = async (raw: string) => {
        if (!joined) {
          const parsed = JSON.parse(raw) as { modelId?: string };
          const served = parsed.modelId ? await models.open(parsed.modelId) : models.main;
          if (!served) {
            ws.close(1008, 'Unknown model');
            return;
          }
          joined = served.hub;
          joined.join(conn);
        }
        await joined.handle(conn, raw);
      };
      ws.on('message', (data) => {
        const raw = data.toString();
        queue = queue.then(() => receive(raw));
      });
      ws.on('close', () => {
        queue = queue.then(() => joined?.leave(conn));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const get = (href: string, init?: RequestInit) => fetch(new URL(href, origin), init);
    const portClient = createDemoDrawingSets('Priya', (href, init) => get(String(href), init));

    try {
      // 1. Main (design_record) reports isAsBuilt: false and refuses as_built record set.
      const mainStatus = await (await portClient.status({ projectId: initial.modelId, modelId: initial.modelId })).json() as SetStatus;
      expect(mainStatus.check.status).toBe('ready');
      if (mainStatus.check.status !== 'ready') throw new Error(mainStatus.check.message);
      expect(mainStatus.check.sourceInfo).toMatchObject({
        lineageRole: 'design_record',
        isAsBuilt: false,
        savedVersions: [{ name: 'Closeout Freeze', revision: Number(mainHead.revision) }],
      });
      expect(mainStatus.check.recordSetSigningAvailable).toBe(true);

      const refusedMain = await (await portClient.issue({
        projectId: initial.modelId,
        modelId: initial.modelId,
        input: {
          name: 'Bad record set on Main',
          expectedRevision: mainStatus.check.revision,
          acceptChangesSincePrint: true,
          purpose: 'record',
          recordSet: { source: { kind: 'as_built' }, signingMode: ML_DSA_87_ALG },
        },
      })).json() as IssueSetResult;
      expect(refusedMain.status).toBe('refused');
      if (refusedMain.status === 'refused') expect(refusedMain.message).toMatch(/role "design_record", not "as_built"/);

      // 2. As-built copy reports isAsBuilt: true and issues + signs with ML-DSA-87.
      const abStatus = await (await portClient.status({ projectId: initial.modelId, modelId: asBuiltModelId })).json() as SetStatus;
      expect(abStatus.check.status).toBe('ready');
      if (abStatus.check.status !== 'ready') throw new Error(abStatus.check.message);
      expect(abStatus.check.sourceInfo).toMatchObject({ lineageRole: 'as_built', lineageName: 'As-built record copy', isAsBuilt: true });

      const issuedMl = await (await portClient.issue({
        projectId: initial.modelId,
        modelId: asBuiltModelId,
        input: {
          name: 'Closeout Record Set',
          expectedRevision: abStatus.check.revision,
          acceptChangesSincePrint: true,
          purpose: 'record',
          recordSet: { source: { kind: 'as_built' }, signingMode: ML_DSA_87_ALG },
        },
      })).json() as IssueSetResult;
      expect(issuedMl.status).toBe('issued');
      if (issuedMl.status !== 'issued') throw new Error(issuedMl.message);
      expect(issuedMl.purpose).toBe('record');
      expect(issuedMl.sheetFiles).toHaveLength(2);
      expect(issuedMl.recordSet).toMatchObject({
        alg: ML_DSA_87_ALG,
        signingMode: ML_DSA_87_ALG,
        verified: true,
        signer: { subject: 'local-priya', displayName: 'Priya' },
      });
      expect(issuedMl.recordSet!.deliverableRows).toHaveLength(2);
      for (const row of issuedMl.recordSet!.deliverableRows) {
        expect(row).toMatchObject({ status: 'signed', alg: ML_DSA_87_ALG, manifestDigest: issuedMl.recordSet!.manifestDigest });
      }
      // Download each per-sheet PDF and verify sha512 matches the record set manifest.
      for (const sf of issuedMl.sheetFiles!) {
        const res = await get(sf.downloadUrl);
        expect(res.status).toBe(200);
        const bytes = Buffer.from(await res.arrayBuffer());
        expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
        expect(createHash('sha512').update(bytes).digest('hex')).toBe(sf.sha512);
      }
      const manifestJson = await (await get(issuedMl.recordSet!.manifestUrl)).json();
      const sigJson = await (await get(issuedMl.recordSet!.signatureUrl)).json();
      expect(manifestJson).toMatchObject({ kind: 'mutiny.record_set', purpose: 'record', source: { kind: 'as_built' } });
      expect(sigJson).toMatchObject({ alg: ML_DSA_87_ALG });

      // 3. Main with verified saved version issues with interim P-384 + ML-DSA-87 counter-signature.
      const issuedInterim = await (await portClient.issue({
        projectId: initial.modelId,
        modelId: initial.modelId,
        input: {
          name: 'Closeout Freeze Record Set',
          expectedRevision: mainStatus.check.revision,
          acceptChangesSincePrint: true,
          purpose: 'record',
          recordSet: { source: { kind: 'version', name: 'Closeout Freeze' }, signingMode: RECORD_SET_INTERIM_ALG },
        },
      })).json() as IssueSetResult;
      expect(issuedInterim.status).toBe('issued');
      if (issuedInterim.status !== 'issued') throw new Error(issuedInterim.message);
      expect(issuedInterim.recordSet).toMatchObject({
        alg: RECORD_SET_INTERIM_ALG,
        signingMode: RECORD_SET_INTERIM_ALG,
        verified: true,
      });
      expect(issuedInterim.recordSet!.deliverableRows.every((r) => r.status === 'signed' && r.alg === RECORD_SET_INTERIM_ALG)).toBe(true);
      const history = await (await portClient.history!({ projectId: initial.modelId, modelId: initial.modelId })).json() as SetHistory;
      expect(history.issues[0]).toMatchObject({
        issueId: issuedInterim.issueId,
        purpose: 'record',
        recordSet: { alg: RECORD_SET_INTERIM_ALG, verified: true },
        recordSetManifestUrl: issuedInterim.recordSet!.manifestUrl,
        recordSetSignatureUrl: issuedInterim.recordSet!.signatureUrl,
      });

      // Private key files are never served.
      expect((await get('/api/local/drawing-sets/file?path=keys%2Flocal-priya.json')).status).toBe(404);
    } finally {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
