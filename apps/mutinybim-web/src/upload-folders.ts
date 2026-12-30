// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { ModelAccess } from "./db";
import { RestError, type WebRest } from "./db-supabase";

export const uploadAudience = z.enum(["all", "editors"]);
export type UploadAudience = z.infer<typeof uploadAudience>;

/** Both files and their folders use the same audience, including on a viewer's first page. */
export function canReadUpload(audience: UploadAudience, access: ModelAccess): boolean {
  return audience === "all" || access !== "view";
}

const id = z.uuid();
const parentId = id.nullable();
const name = z.string().trim().min(1).max(100).regex(/^[^/\\\x00-\x1f\x7f]+$/).refine(s => s !== "." && s !== "..");
const move = { id, parentId, expectedParentId: parentId };
export const folderChange = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), name, parentId, audience: uploadAudience }),
  z.strictObject({ action: z.literal("rename"), id, name, expectedName: name }),
  z.strictObject({ action: z.literal("move"), ...move }),
  z.strictObject({ action: z.literal("remove"), id, expectedName: name }),
  z.strictObject({ action: z.literal("file"), ...move }),
]);
export type FolderChange = z.infer<typeof folderChange>;
const folder = z.object({ id, name, parent_id: parentId, audience: uploadAudience })
  .transform(({ parent_id, ...row }) => ({ ...row, parentId: parent_id }));
export type UploadFolder = z.infer<typeof folder>;

/** A missing table, column or function during a rolling upgrade. Other errors must stay visible. */
export function missingFolderSchema(error: unknown): boolean {
  return error instanceof RestError && ["PGRST205", "PGRST202", "42P01", "42703"].includes(error.code);
}

export function uploadFolders(db: WebRest) {
  return {
    async list(model: string, access: ModelAccess): Promise<UploadFolder[] | null> {
      try {
        const rows = await db.selectRows("storage_upload_folders", {
          select: "id,name,parent_id,audience", model_id: "eq." + model,
          ...(access === "view" ? { audience: "eq.all" } : {}),
          order: "name,id", limit: "201",
        });
        return folder.array().max(200).parse(rows).filter(f => canReadUpload(f.audience, access));
      } catch (error) {
        if (missingFolderSchema(error)) return null;
        throw error;
      }
    },
    async change(user: string, model: string, input: FolderChange): Promise<{ id: string } | null> {
      const parsed = folderChange.safeParse(input);
      if (!parsed.success) return null;
      try {
        const changed = id.nullable().parse(await db.rpc("web_change_upload_folder", {
          p_user: user, p_model: model, p_change: parsed.data,
        }));
        return changed ? { id: changed } : null;
      } catch (error) {
        if (missingFolderSchema(error)) return null;
        throw error;
      }
    },
  };
}
