// SPDX-License-Identifier: Apache-2.0
import type { ModelAccess } from "./db";
import { canOpenPdf } from "./pdf-file";
import { canReadUpload, type UploadFolder } from "./upload-folders";
import type { Upload, WebUploads } from "./uploads";

export const fileInfo = (file: Upload) => ({
  id: file.id, name: file.name, parentId: file.folder_id ?? null, audience: file.audience,
  category: file.category, sizeBytes: file.size_bytes,
  canOpenPdf: canOpenPdf(file.category, file.name, file.size_bytes),
});

export async function visibleFolders(uploads: Pick<WebUploads, "folders">, model: string, access: ModelAccess) {
  const rows = await uploads.folders?.list(model, access);
  return rows?.filter(f => canReadUpload(f.audience, access)).map(({ id, name, parentId, audience }) => ({ id, name, parentId, audience }));
}

/** Editor and host.upload-folders use one page boundary and visibility policy.
 * Callers recheck the grant after these asynchronous reads. */
export async function catalogPage(uploads: Pick<WebUploads, "list">, model: string, access: ModelAccess,
  rows: UploadFolder[], page: number, parent?: string | null) {
  const batch = await uploads.list(model, access, page, parent);
  const files = batch.slice(0, 100).filter(f => f.committed && f.model_id === model && canReadUpload(f.audience, access) &&
    (parent === undefined || (f.folder_id ?? null) === parent)).map(fileInfo);
  const matches = parent === undefined ? rows : rows.filter(f => f.parentId === parent);
  const end = (page + 1) * 100;
  return { canEdit: access !== "view", folders: matches.slice(page * 100, end), files, page,
    nextPage: matches.length > end || batch.length > 100 ? page + 1 : null };
}
