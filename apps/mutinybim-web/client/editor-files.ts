// SPDX-License-Identifier: Apache-2.0
import type { EditorFileTree } from "@permitzip/bim-editor-host";
import { readAnswer } from "@permitzip/bim-editor/contracts/read-answer";
import { z } from "zod";
import { organize } from "./upload-folders";
import { uploadFile } from "./upload";

const location = z.object({
  id: z.uuid(), name: z.string(), parentId: z.uuid().nullable(), audience: z.enum(["all", "editors"]),
});
const catalog = z.object({
  page: z.int(), nextPage: z.int().nullable(), canEdit: z.boolean(),
  folders: z.array(location), files: z.array(location.extend({ canOpenPdf: z.boolean() })),
});

export function editorFiles(model: string, base: string): EditorFileTree {
  return {
    async list(signal) {
      const files = new Map<string, z.infer<typeof catalog>["files"][number]>();
      const folders = new Map<string, z.infer<typeof location>>();
      let editable: boolean | undefined;
      for (let page = 0; ; page++) {
        const reply = await readAnswer(fetch(base.slice(0, -1) + "?tree=1&page=" + page,
          { signal, cache: "no-store" }), catalog, "list model files");
        if (reply.page !== page || (reply.nextPage !== null && reply.nextPage !== page + 1) ||
            (editable !== undefined && reply.canEdit !== editable)) throw new Error("Files changed. Refresh the list.");
        editable = reply.canEdit;
        for (const row of reply.files) files.set(row.id, row);
        for (const row of reply.folders) folders.set(row.id, row);
        if (reply.nextPage === null) return { files: [...files.values()], folders: [...folders.values()], canEdit: editable };
      }
    },
    download(id) {
      if (z.uuid().safeParse(id).success) window.location.assign(base + id + "?download");
    },
    async change(change) { await organize(model, change); },
    upload: (file, signal, audience) => uploadFile(model, file, signal, undefined, audience),
  };
}
