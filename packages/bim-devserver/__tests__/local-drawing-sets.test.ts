/** @jest-environment node */
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { IssueSetResult, PrintSetResult } from '@permitzip/bim-editor/contracts/bim/drawing-set-results';
import { createLocalDataHost } from '../../bim-editor/src/host/local-data';
import { createDemoDrawingSets } from '../../bim-editor/demo/local-drawing-sets';
import type { SetStatus } from '../../bim-editor/src/editor/views-sheets/drawing-set-client';

const HAS_ML_DSA_87 = (() => {
  try {
    generateKeyPairSync('ml-dsa-87' as Parameters<typeof generateKeyPairSync>[0]);
    return true;
  } catch {
    return false;
  }
})();

const modelId = 'electrical-plan-demo';
const target = { modelId, projectId: modelId };

async function start(dir: string) {
  const child = spawn(process.execPath, ['packages/bim-devserver/scripts/start.mjs'], {
    cwd: path.resolve(__dirname, '../../..'),
    env: { ...process.env, BIM_DEV_AUTHORITY_URL: '', BIM_DEV_NATIVE_SIGNIN: '0', BIM_DEV_BIND_HOST: '127.0.0.1',
      BIM_DEV_PORT: '0', BIM_DEV_EDITOR: 'lazy', BIM_DEV_MODEL: 'electrical-plan', BIM_DEV_DRAWING_SETS_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let log = '';
  const timeout = setTimeout(() => child.kill('SIGKILL'), 35_000);
  const ready = new Promise<string>((resolve, reject) => {
    child.stdout.on('data', (data) => {
      log += data;
      const origin = log.match(/editor at (http:\/\/127\.0\.0\.1:\d+)\/m\//)?.[1];
      if (origin) resolve(origin);
    });
    child.stderr.on('data', (data) => { log += data; });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`Demo exited (${code}). ${log}`)));
  });
  try {
    const origin = await ready;
    const get = (href: string, init?: RequestInit) => fetch(new URL(href, origin), init);
    const { drawingSets } = createLocalDataHost(undefined, createDemoDrawingSets('Priya', (href, init) => get(String(href), init)));
    if (!drawingSets) throw new Error('The local data host has no drawing set port.');
    return { get, drawingSets, stop: async () => { child.kill('SIGKILL'); await exited; } };
  } finally { clearTimeout(timeout); }
}

it('prints and issues from the saved model, keeping the first issue after a later save and restart', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mutiny-local-sets-'));
  let server: Awaited<ReturnType<typeof start>> | undefined;
  try {
    server = await start(dir);
    expect(await (await server.get('/demo-config.json')).json()).toMatchObject({ authority: 'in-process', drawingSets: true });
    const before = await (await server.drawingSets.status(target)).json() as SetStatus;
    expect(before).toMatchObject({ check: { status: 'ready' }, history: { lastPrint: null, issues: [] } });
    if (before.check.status !== 'ready') throw new Error(before.check.message);
    const sheets = [before.check.sheets[0]!.number];
    const printed = await (await server.drawingSets.print({ ...target, input: { sheets } })).json() as PrintSetResult;
    expect(printed).toMatchObject({ status: 'printed', sheets: [{ number: sheets[0] }] });
    if (printed.status !== 'printed') throw new Error(printed.message);
    const printedPdf = await server.get(printed.downloadUrl);
    expect(printedPdf.headers.get('content-type')).toBe('application/pdf');
    const printedBytes = Buffer.from(await printedPdf.arrayBuffer());
    expect(printedBytes).toHaveLength(printed.bytes);
    expect(createHash('sha256').update(printedBytes).digest('hex')).toBe(printed.sha256);
    const reviewed = await (await server.drawingSets.status({ ...target, sheets })).json() as SetStatus;
    expect(reviewed).toMatchObject({ check: { comparison: { status: 'matches_print' } }, history: { lastPrint: { printedByName: 'Priya' } } });
    if (reviewed.check.status !== 'ready') throw new Error(reviewed.check.message);
    const addRevision = { number: reviewed.check.nextRevision, date: '2026-12-02', description: 'Local review' };
    const input = { name: 'Local review', sheets, expectedRevision: reviewed.check.revision, addRevision };
    const stale = await (await server.drawingSets.issue({ ...target, input: { ...input, expectedRevision: input.expectedRevision + 1 } })).json();
    expect(stale).toMatchObject({ status: 'refused' });
    const issued = await (await server.drawingSets.issue({ ...target, input })).json() as IssueSetResult;
    expect(issued).toMatchObject({ status: 'issued', revision: input.expectedRevision + 1, sheets: [{ number: sheets[0], revision: addRevision.number }], filed: { status: 'not_filed' } });
    if (issued.status !== 'issued') throw new Error(issued.message);
    expect(await (await server.drawingSets.issue({ ...target, input })).json()).toMatchObject({ status: 'already_issued', issueId: issued.issueId });
    const historyOnly = await server.drawingSets.history!(target);
    expect(await historyOnly.json()).toMatchObject({ issues: [expect.objectContaining({ issueId: issued.issueId })] });
    const wrongProject = await server.drawingSets.history!({ ...target, projectId: 'foreign' });
    expect(wrongProject.status).toBe(404);
    const firstManifest: unknown = await (await server.get(issued.manifestUrl)).json();
    expect(firstManifest).toMatchObject({ modelRevision: issued.revision, snapshotSha256: issued.snapshotSha256, pdfSha256: issued.pdfSha256 });
    // Per-sheet PDFs are stored and served on local issue with sha256 and sha512 digests.
    expect(issued.sheetFiles).toHaveLength(1);
    const sheetFile = issued.sheetFiles![0]!;
    expect(sheetFile.number).toBe(sheets[0]);
    const sheetPdfRes = await server.get(sheetFile.downloadUrl);
    expect(sheetPdfRes.status).toBe(200);
    expect(sheetPdfRes.headers.get('content-type')).toBe('application/pdf');
    const sheetPdfBytes = Buffer.from(await sheetPdfRes.arrayBuffer());
    expect(sheetPdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(createHash('sha256').update(sheetPdfBytes).digest('hex')).toBe(sheetFile.sha256);
    expect(createHash('sha512').update(sheetPdfBytes).digest('hex')).toBe(sheetFile.sha512);

    // Record-set as-built check refuses issuing from Main (design_record) when claiming as_built copy.
    expect(reviewed.check.sourceInfo).toMatchObject({ lineageRole: 'design_record', isAsBuilt: false });
    const refusedRecord = await (await server.drawingSets.issue({
      ...target,
      input: {
        name: 'Attempted record set on Main',
        sheets,
        expectedRevision: issued.revision,
        acceptChangesSincePrint: true,
        purpose: 'record',
        recordSet: { source: { kind: 'as_built' }, signingMode: 'ml-dsa-87' },
      },
    })).json() as IssueSetResult;
    expect(refusedRecord.status).toBe('refused');
    if (HAS_ML_DSA_87 && refusedRecord.status === 'refused') {
      expect(refusedRecord.message).toMatch(/role "design_record", not "as_built"/);
    }
    // Private keys must never be exposed via the drawing-set file endpoint.
    expect((await server.get('/api/local/drawing-sets/file?path=keys%2Flocal-priya.json')).status).toBe(404);

    const pdf = await server.get(issued.downloadUrl);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    const bytes = Buffer.from(await pdf.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(issued.pdfSha256);

    const next = await (await server.drawingSets.status({ ...target, sheets })).json() as SetStatus;
    if (next.check.status !== 'ready') throw new Error(next.check.message);
    expect(next.check.revision).toBe(issued.revision);
    const second = await (await server.drawingSets.issue({
      ...target,
      input: {
        ...input,
        name: 'Later review',
        expectedRevision: next.check.revision,
        addRevision: { ...addRevision, number: next.check.nextRevision, description: 'Later revision' },
      },
    })).json() as IssueSetResult;
    expect(second).toMatchObject({ status: 'issued', revision: issued.revision + 1 });
    if (second.status !== 'issued') throw new Error(second.message);
    expect(second.downloadUrl).not.toBe(issued.downloadUrl);
    expect(second.snapshotSha256).not.toBe(issued.snapshotSha256);
    expect(second.pdfSha256).not.toBe(issued.pdfSha256);
    expect(Buffer.from(await (await server.get(issued.downloadUrl)).arrayBuffer())).toEqual(bytes);
    expect(await (await server.get(issued.manifestUrl)).json()).toEqual(firstManifest);
    expect(Buffer.from(await (await server.get(printed.downloadUrl)).arrayBuffer())).toEqual(printedBytes);

    // Decision issue ("Issued for decision") goes through the same drawing-set flow without requiring as-built signing.
    const decisionRev = { number: 'D1', date: '2026-12-03', description: 'ISSUED FOR DECISION' };
    const decisionInput = {
      name: 'Issued for decision',
      sheets,
      expectedRevision: second.revision,
      addRevision: decisionRev,
      acceptChangesSincePrint: true,
      purpose: 'decision' as const,
    };
    const decision = await (await server.drawingSets.issue({ ...target, input: decisionInput })).json() as IssueSetResult;
    expect(decision).toMatchObject({ status: 'issued', purpose: 'decision', revision: second.revision + 1 });
    if (decision.status !== 'issued') throw new Error(decision.message);
    expect(decision.message).toContain('Issued for decision');
    const decisionManifest: unknown = await (await server.get(decision.manifestUrl)).json();
    expect(decisionManifest).toMatchObject({ purpose: 'decision', name: 'Issued for decision', modelRevision: decision.revision });
    expect(await (await server.drawingSets.issue({ ...target, input: decisionInput })).json()).toMatchObject({ status: 'already_issued', issueId: decision.issueId, purpose: 'decision' });

    await server.stop();
    // Existing installations can keep the configured sets directory on a separate volume.
    const sets = path.join(dir, 'sets');
    const volume = path.join(dir, 'archive');
    await rename(sets, volume);
    await symlink(volume, sets, 'junction');
    server = await start(dir);
    const reopened = await (await server.drawingSets.status(target)).json();
    expect(reopened).toMatchObject({ history: { lastPrint: { downloadUrl: printed.downloadUrl, sheets }, issues: expect.arrayContaining([
      expect.objectContaining({ name: 'Local review', modelRevision: issued.revision, downloadUrl: issued.downloadUrl }),
      expect.objectContaining({ name: 'Later review', modelRevision: second.revision, downloadUrl: second.downloadUrl }),
      expect.objectContaining({ name: 'Issued for decision', purpose: 'decision', modelRevision: decision.revision, downloadUrl: decision.downloadUrl }),
    ]) } });
    expect(await (await server.get(issued.manifestUrl)).json()).toEqual(firstManifest);
    expect(Buffer.from(await (await server.get(issued.downloadUrl)).arrayBuffer())).toEqual(bytes);
    expect((await server.drawingSets.status({ ...target, projectId: 'other-project' })).status).toBe(404);
    expect((await server.drawingSets.status({ projectId: 'other-project', modelId: 'other-project' })).status).toBe(404);
    expect((await server.get(issued.downloadUrl, { headers: { origin: 'https://other.example' } })).status).toBe(403);
    expect((await server.get('/api/local/drawing-sets/file?path=projects%2Fother-project%2Fbuilding-model%2Fissues%2F123%2Fmanifest.json')).status).toBe(404);
    expect((await server.get(issued.manifestUrl.replace('manifest.json', '..%2Fmanifest.json'))).status).toBe(404);
  } finally {
    await server?.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
