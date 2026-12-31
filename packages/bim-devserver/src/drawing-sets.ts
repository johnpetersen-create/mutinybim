import { requestJson } from "./request-body";
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  INTERIM_P384_PROVIDER_ID,
  ML_DSA_87_ALG,
  RECORD_SET_INTERIM_ALG,
  base64UrlDecode,
  base64UrlEncode,
  generateMlDsa87Key,
  generateP384Key,
  signRecordSet,
  signRecordSetInterim,
  writeSignatureEnvelope,
  type AuthorRef,
  type MlDsa87PublicKey,
  type ModelState,
  type P384PublicKey,
  type RecordSetSourceProvenance,
} from '@permitzip/bim-kernel';
import { drawings, views } from '@permitzip/bim-mcp-packs';
import { NOTE_FONTS_DIR } from '@permitzip/bim-sheets';
import { AgentSession } from '@permitzip/bim-sync';
import { z } from 'zod';

const ROUTE = '/api/local/drawing-sets/';
const LOCAL_SIGN_PROVIDER = 'local-host';
const loopback = (ip: string | undefined) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const id = z.string().min(1).max(200);
const target = { projectId: id, modelId: id, byName: z.string().trim().min(1).max(60) };
const sheets = z.array(id).max(1000).optional();
const recordSetSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('as_built') }),
  z.object({ kind: z.literal('version'), name: z.string().trim().min(1).max(200) }),
]);
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal('history'), ...target }),
  z.object({ action: z.literal('status'), ...target, sheets }),
  z.object({ action: z.literal('print'), ...target, input: z.object({ sheets, title: z.string().trim().min(1).max(200).optional() }) }),
  z.object({ action: z.literal('issue'), ...target, input: z.object({
    sheets,
    name: z.string().trim().min(1).max(200),
    expectedRevision: z.number().int().min(0),
    acceptChangesSincePrint: z.boolean().optional(),
    addRevision: z.object({ number: z.string().trim().min(1).max(10), date: z.string().trim().min(1).max(20), description: z.string().trim().min(1).max(80) }).optional(),
    purpose: z.enum(['standard', 'decision', 'record']).optional(),
    recordSet: z.object({
      source: recordSetSourceSchema,
      signingMode: z.enum([ML_DSA_87_ALG, RECORD_SET_INTERIM_ALG]).optional(),
    }).optional(),
  }) }),
]);

const HAS_ML_DSA_87 = (() => {
  try {
    generateKeyPairSync('ml-dsa-87' as Parameters<typeof generateKeyPairSync>[0]);
    return true;
  } catch {
    return false;
  }
})();

const storedKeyPairSchema = z.object({
  keyId: z.string().min(1),
  publicKey: z.string().min(1),
  privateKey: z.string().min(1),
});
const storedLocalKeysSchema = z.object({
  mlDsa87: storedKeyPairSchema,
  p384: storedKeyPairSchema.optional(),
});
type StoredLocalKeys = z.infer<typeof storedLocalKeysSchema>;

/** Load or generate a local host signing keypair for this human user (kept under `<dir>/keys/`, never exposed via HTTP). */
async function localSignerKeys(dir: string, userId: string, needInterim: boolean): Promise<{
  readonly mlDsa87: { readonly keyId: string; readonly publicKey: Uint8Array; readonly privateKey: Uint8Array; readonly publicKeyB64: string };
  readonly p384?: { readonly keyId: string; readonly publicKey: Uint8Array; readonly privateKey: Uint8Array; readonly publicKeyB64: string };
}> {
  const keysDir = path.join(dir, 'keys');
  const safeUser = userId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'local-user';
  const filePath = path.join(keysDir, `${safeUser}.json`);
  let stored: StoredLocalKeys | null = null;
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = storedLocalKeysSchema.safeParse(parsedJson);
    if (parsed.success) stored = parsed.data;
  } catch {
    stored = null;
  }
  let dirty = false;
  if (!stored) {
    const generated = await generateMlDsa87Key();
    stored = {
      mlDsa87: {
        keyId: generated.keyId,
        publicKey: base64UrlEncode(generated.publicKey),
        privateKey: base64UrlEncode(generated.privateKey),
      },
    };
    dirty = true;
  }
  if (needInterim && !stored.p384) {
    const generated = await generateP384Key();
    stored = {
      ...stored,
      p384: {
        keyId: generated.keyId,
        publicKey: base64UrlEncode(generated.publicKey),
        privateKey: base64UrlEncode(generated.privateKey),
      },
    };
    dirty = true;
  }
  if (dirty) {
    await mkdir(keysDir, { recursive: true });
    await writeFile(filePath, JSON.stringify(stored, null, 2), { mode: 0o600 });
  }
  const mlPub = base64UrlDecode(stored.mlDsa87.publicKey);
  const mlPriv = base64UrlDecode(stored.mlDsa87.privateKey);
  if (!mlPub || !mlPriv) throw new Error('Stored local ML-DSA-87 key could not be decoded.');
  const p384Pub = stored.p384 ? base64UrlDecode(stored.p384.publicKey) : null;
  const p384Priv = stored.p384 ? base64UrlDecode(stored.p384.privateKey) : null;
  return {
    mlDsa87: { keyId: stored.mlDsa87.keyId, publicKey: mlPub, privateKey: mlPriv, publicKeyB64: stored.mlDsa87.publicKey },
    ...(stored.p384 && p384Pub && p384Priv
      ? { p384: { keyId: stored.p384.keyId, publicKey: p384Pub, privateKey: p384Priv, publicKeyB64: stored.p384.publicKey } }
      : {}),
  };
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  return true;
}

/** Expose the stored PDFs, per-sheet PDFs, issue manifests, and record-set files — never snapshots, keys, or other local files. */
function fileType(projectId: string, file: string): string | null {
  const prefix = `projects/${projectId}/building-model/`;
  if (!file.startsWith(prefix)) return null;
  const rest = file.slice(prefix.length);
  if (rest.split('/').some((s) => s === '.' || s === '..')) return null;
  if (
    /^sets\/[A-Za-z0-9._-]+\/prints\/[A-Za-z0-9._-]+\.pdf$/.test(rest) ||
    /^issues\/[a-f0-9-]{36}\/set-rev\d+-[a-f0-9]{8}\.pdf$/.test(rest) ||
    /^issues\/[a-f0-9-]{36}\/sheets\/[A-Za-z0-9._-]+\.pdf$/.test(rest)
  ) {
    return 'application/pdf';
  }
  return /^issues\/[a-f0-9-]{36}\/(?:manifest|record-set|record-set-signature)\.json$/.test(rest) ? 'application/json' : null;
}

/** Use the local host's storage layout and serve its files through this server. */
export function localDrawingSets(
  dir: string,
  projectId: string,
  openModel: (id: string) => Promise<{ sequencer: { head(): Promise<ModelState> } } | null>,
  provenanceOf?: (modelId: string) => Promise<RecordSetSourceProvenance>,
) {
  const host = drawings.localDrawingSetToolsHost(dir, {
    link: (file) => ({ downloadUrl: `${ROUTE}file?path=${encodeURIComponent(file)}`, expiresInSeconds: views.LOCAL_LINK_SECONDS }),
  });
  const files = host.setFiles({}, projectId);
  // Model revisions restart with the in-memory model, but the history on disk doesn't.
  const bootId = randomUUID();

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (!url.pathname.startsWith(ROUTE)) return false;
    if (!loopback(req.socket.remoteAddress) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || (req.headers.origin && req.headers.origin !== url.origin) || req.headers['sec-fetch-site'] === 'cross-site') {
      return send(res, 403, { error: 'Open the editor on this computer to use its drawing sets.' });
    }
    const action = url.pathname.slice(ROUTE.length);
    if (action === 'file' && req.method === 'GET') {
      const file = url.searchParams.get('path') ?? '';
      const type = fileType(projectId, file);
      const bytes = type && await files.read(file);
      if (!type || !bytes) return send(res, 404, { error: 'This drawing set file was not found.' });
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(bytes);
      return true;
    }
    if (action !== 'history' && action !== 'status' && action !== 'print' && action !== 'issue') return send(res, 404, { error: 'No such drawing set action.' });
    if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
      return send(res, 415, { error: 'Send a drawing set request as JSON.' });
    }
    const body = await requestJson(req);
    const parsed = request.safeParse(typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body, action } : null);
    if (!parsed.success) return send(res, 400, { error: "The drawing set request couldn't be read." });
    const { byName, modelId } = parsed.data;
    const served = (parsed.data.projectId === projectId || parsed.data.projectId === modelId) ? await openModel(modelId) : null;
    if (!served) {
      return send(res, 404, { error: 'This model is not on the local editor server.' });
    }
    const userId = `local-${byName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const extra = {};
    // A print or a check stops when the page that asked for it is gone. An issue carries on.
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    if (res.destroyed) gone.abort();
    const personSigner: AuthorRef = { provider: LOCAL_SIGN_PROVIDER, subject: userId, kind: 'person', displayName: byName };
    const interimPersonSigner: AuthorRef = { provider: INTERIM_P384_PROVIDER_ID, subject: userId, kind: 'person', displayName: byName };
    const recordSetHost: drawings.DrawingSetRecordSetHost = {
      provenance: async () => (provenanceOf ? provenanceOf(modelId) : { lineageRole: null, lineageName: null, savedVersions: [] }),
      ...(HAS_ML_DSA_87
        ? {
            trustedKeys: async () => {
              const keys = await localSignerKeys(dir, userId, false);
              const trustedKeys: MlDsa87PublicKey[] = [{ subject: userId, displayName: byName, keyId: keys.mlDsa87.keyId, publicKey: keys.mlDsa87.publicKeyB64 }];
              const trustedInterimKeys: P384PublicKey[] | undefined = keys.p384
                ? [{ subject: userId, displayName: byName, keyId: keys.p384.keyId, publicKey: keys.p384.publicKeyB64 }]
                : undefined;
              return { trustedKeys, ...(trustedInterimKeys ? { trustedInterimKeys } : {}) };
            },
            sign: async ({ manifest, signingMode, signedAt }) => {
              const needInterim = signingMode === RECORD_SET_INTERIM_ALG;
              const keys = await localSignerKeys(dir, userId, needInterim);
              const trustedKeys: MlDsa87PublicKey[] = [{ subject: userId, displayName: byName, keyId: keys.mlDsa87.keyId, publicKey: keys.mlDsa87.publicKeyB64 }];
              if (needInterim && keys.p384) {
                const env = await signRecordSetInterim(manifest, {
                  signer: interimPersonSigner,
                  interimPrivateKey: keys.p384.privateKey,
                  interimPublicKey: keys.p384.publicKey,
                  counterSigner: personSigner,
                  counterPrivateKey: keys.mlDsa87.privateKey,
                  counterPublicKey: keys.mlDsa87.publicKey,
                  signedAt,
                });
                const trustedInterimKeys: P384PublicKey[] = [{ subject: userId, displayName: byName, keyId: keys.p384.keyId, publicKey: keys.p384.publicKeyB64 }];
                return {
                  envelope: writeSignatureEnvelope(env),
                  alg: RECORD_SET_INTERIM_ALG,
                  signingMode: RECORD_SET_INTERIM_ALG,
                  signer: { subject: userId, displayName: byName },
                  keyId: env.keyId,
                  trustedKeys,
                  trustedInterimKeys,
                };
              }
              const env = await signRecordSet(manifest, {
                signer: personSigner,
                privateKey: keys.mlDsa87.privateKey,
                publicKey: keys.mlDsa87.publicKey,
                signedAt,
              });
              return {
                envelope: writeSignatureEnvelope(env),
                alg: ML_DSA_87_ALG,
                signingMode: ML_DSA_87_ALG,
                signer: { subject: userId, displayName: byName },
                keyId: env.keyId,
                trustedKeys,
              };
            },
          }
        : {}),
    };
    const ctx: drawings.DrawingSetContext = {
      extra, files, projectId, modelId, byName,
      who: { userId, runId: `${bootId}/${userId}` },
      title: { projectName: 'Local demo', projectNumber: 'DEMO', firmName: '' },
      backgrounds: host.backgrounds,
      images: host.sheetImages(extra, projectId),
      blockSnapshots: await host.blockSnapshots(extra, projectId),
      renderer: 'mutinybim-devserver',
      noteFontsDir: NOTE_FONTS_DIR,
      ...(host.drawings ? { drawings: host.drawings } : {}),
      recordSetHost,
      signal: gone.signal,
    };
    const open: drawings.OpenSession = async (work) => {
      const address = req.socket.localAddress === '::1' ? '[::1]' : '127.0.0.1';
      const session = await AgentSession.open({
        url: `ws://${address}:${req.socket.localPort}/sync`, token: 'local', modelId,
        actor: { id: userId, name: byName, kind: 'human' },
      });
      try { return await work(session); }
      finally { session.close(); }
    };
    try {
      if (parsed.data.action === 'history') return send(res, 200, await drawings.drawingSetHistory(ctx));
      if (parsed.data.action === 'issue') return send(res, 200, await drawings.issueDrawingSetFor(ctx, open, parsed.data.input));
      if (parsed.data.action === 'print') return send(res, 200, await drawings.printDrawingSet(ctx, open, parsed.data.input));
      // The local single-user host already owns this branch. Opening another
      // WebSocket just to check status exports and parses the entire project
      // on every branch switch. Use its committed snapshot for this read only.
      // Give the checker a live read for both sides of the render, just like an agent session.
      if (gone.signal.aborted) return true;
      const [history, lastPrint] = await Promise.all([drawings.drawingSetHistory(ctx), drawings.latestSetPrint(ctx)]);
      if (gone.signal.aborted) return true;
      const check = await drawings.checkDrawingSetIssue(
        ctx,
        (read) => read({ model: () => served.sequencer.head() }),
        { sheets: parsed.data.sheets, lastPrint },
      );
      return gone.signal.aborted || send(res, 200, { check, history });
    } catch (error) {
      console.error('[bim-devserver] local drawing set request failed', { action, modelId, error });
      return send(res, 500, { error: 'The local drawing set could not be completed. Check the dev server log and try again.' });
    }
  };
}
