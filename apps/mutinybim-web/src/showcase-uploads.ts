// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { prepareCover } from "./showcase-render";
import { decodeUploadParts } from "./upload-parts";

export interface CoverScope {
  user: string;
  grantId: string;
  model: string;
  id: string;
  link: string | null;
  coverVersion: string;
}

const lifetime = 30 * 60_000;
type Staged = { scope: CoverScope; image: Uint8Array; expires: number; timer: NodeJS.Timeout };

/** One store per web host. Only the normalized 960 × 540 image survives
 * the request. A token is a reference, never permission to publish. */
export function showcaseUploads() {
  const staged = new Map<string, Staged>();

  function drop(token: string) {
    const row = staged.get(token);
    if (row) {
      clearTimeout(row.timer);
      staged.delete(token);
    }
  }

  function available(user: string) {
    let mine = 0;
    for (const [token, row] of staged) {
      if (row.expires <= Date.now()) drop(token);
      else if (row.scope.user === user) mine++;
    }
    return mine < 3 && staged.size < 16;
  }

  async function stage(scope: CoverScope, parts: Record<string, string>): Promise<string | undefined> {
    const { user, grantId, model, id, link, coverVersion } = scope;
    if (!available(user)) return;
    const image = await prepareCover(async () => decodeUploadParts(parts));
    // A concurrent upload may have taken the last slot while this image rendered.
    if (!image || image.byteLength > 2 * 1024 ** 2 || !available(user)) return;
    const token = randomUUID();
    const timer = setTimeout(() => drop(token), lifetime).unref();
    staged.set(token, { scope: { user, grantId, model, id, link, coverVersion }, image, timer, expires: Date.now() + lifetime });
    return token;
  }

  function lookup(user: string, model: string, token: string) {
    const row = staged.get(token);
    if (!row || row.expires <= Date.now() || row.scope.user !== user || row.scope.model !== model) return;
    return row;
  }

  function get(scope: CoverScope, token: string) {
    const row = lookup(scope.user, scope.model, token);
    if (!row || row.scope.grantId !== scope.grantId || row.scope.id !== scope.id ||
      row.scope.link !== scope.link || row.scope.coverVersion !== scope.coverVersion) return;
    return new Uint8Array(row.image);
  }

  // The signed-in preview route rechecks the original grant and release before serving.
  function preview(user: string, model: string, token: string) {
    const row = lookup(user, model, token);
    if (!row) return;
    return { scope: { ...row.scope }, image: new Uint8Array(row.image) };
  }

  return { stage, get, preview, drop };
}
