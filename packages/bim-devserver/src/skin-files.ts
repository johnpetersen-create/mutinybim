// SPDX-License-Identifier: Apache-2.0
/**
 * Bringing a character in from another program, on this computer: a rigged glTF file is read once here, its surface
 * kept beside the model as a file (`part-model/skin-file.ts` in the kernel), and the record that names it saved in
 * the model. A script does the rest: `parts.skinFiles` reads its bones, `PartBuilder.skinFigure` makes a character of it.
 *
 *   POST /api/local/skin-files?title=…&author=…&license=…[&url=…][&mmPerUnit=1000][&moves=Walk,Idle][&stand=Idle][&model=…]   the .glb file
 *
 * Nothing the file names is fetched: one with anything outside it is refused in words.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { IMPORT_LIMITS, ImportBodyError, readRiggedGltf } from "@permitzip/bim-geometry";
import { meshFileNamed, meshFileRecord, skinFileSourceSchema, writeSkinFile, type MeshFileStore, type SkinFile } from "@permitzip/bim-kernel";
import type { Sequencer } from "@permitzip/bim-sync";
import { z } from "zod";
import { readRequestBody } from "./request-body";

export const SKIN_FILES_ROUTE = "/api/local/skin-files";

export interface SkinFileDeps {
  readonly files: Pick<MeshFileStore, "put">;
  /** The model a person named, or the one this server opens with. Null for one it doesn't have. */
  openModel(id: string | null): Promise<Pick<Sequencer, "head" | "submit"> | null>;
}

const askedSchema = z.object({ mmPerUnit: z.coerce.number().positive().max(1e6).default(1000), moves: z.string().max(1000).transform((s) => s.split(",").map((name) => name.trim()).filter(Boolean)).optional(), stand: z.string().trim().min(1).max(80).optional(), model: z.string().min(1).max(200).nullable() });

/** Keep the file and save its record. Bringing the same one in again changes nothing. */
async function land({ files, openModel }: SkinFileDeps, id: string | null, { info, bytes }: SkinFile): Promise<string | null> {
  const model = await openModel(id);
  if (!model) return "This server has no model by that id.";
  const head = await model.head();
  await files.put(info.digest, bytes, head.modelId);
  if (meshFileNamed(head.elements, info.digest)) return null;
  const session = `skin-file-${randomUUID()}`;
  const outcome = await model.submit(
    {
      idempotencyKey: session, baseRevision: head.revision, actor: { id: "local", name: "This computer", kind: "human" }, clientSessionId: session,
      command: { type: "import_elements", sourceId: info.digest, label: `Bring in ${info.source.title}`.slice(0, 160), chunk: 1, of: 1 },
    },
    { importLanding: { records: [meshFileRecord(info)] } },
  );
  return outcome.status === "committed" ? null : `The model refused it: ${outcome.error.message}`;
}

/** Answers `POST /api/local/skin-files`; false for any other request. */
export async function handleSkinFiles(req: IncomingMessage, res: ServerResponse, url: URL, deps: SkinFileDeps): Promise<boolean> {
  if (url.pathname !== SKIN_FILES_ROUTE) return false;
  const answer = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    return true;
  };
  // Another page in the person's browser can't write to their model through this server.
  if (!["localhost", "127.0.0.1"].includes(url.hostname) || (req.headers.origin && req.headers.origin !== url.origin)) return answer(403, { error: "Send the file from this computer." });
  if (req.method !== "POST") return answer(405, { error: "Send the .glb file with POST." });
  const of = (key: string) => url.searchParams.get(key) ?? undefined;
  const source = skinFileSourceSchema.safeParse({ title: of("title"), author: of("author"), license: of("license"), url: of("url") });
  if (!source.success) return answer(400, { error: "Say what it is, who made it and what they allow: title, author and license (such as CC0-1.0), and url (https) if it has one." });
  const asked = askedSchema.safeParse({ mmPerUnit: of("mmPerUnit"), moves: of("moves"), stand: of("stand"), model: url.searchParams.get("model") });
  if (!asked.success) return answer(400, { error: "mmPerUnit is millimetres for one of the file's units (1000 when it is in metres), moves is the names of the movements to bring, with commas between, stand is the movement it stands in when nothing moves it, and model is a model's id." });
  const body = await readRequestBody(req, IMPORT_LIMITS.bytes);
  if (body === "too large") return answer(413, { error: `The file is over ${IMPORT_LIMITS.bytes / 1048576} MB. Simplify it or shrink its pictures in the program it came from.` });
  if (body === "invalid") return answer(400, { error: "The file couldn't be read." });
  try {
    const rig = readRiggedGltf(new Uint8Array(body), { mmPerUnit: asked.data.mmPerUnit, ...(asked.data.moves ? { moves: asked.data.moves } : {}), ...(asked.data.stand ? { stand: asked.data.stand } : {}) });
    const file = writeSkinFile(rig, source.data);
    if (typeof file === "string") return answer(422, { error: `The file can't be used: ${file}.` });
    const refused = await land(deps, asked.data.model, file);
    if (refused) return answer(409, { error: refused });
    const { digest, bones, materials, moves = [], bounds, vertices, triangles } = file.info;
    return answer(200, { digest, bounds, vertices, triangles, bones: bones.map(({ name, parent, at }) => ({ name, parent: bones[parent]?.name ?? null, at })), materials: materials.map((m) => m.name), moves: moves.map(({ name, seconds, travelMm }) => ({ name, seconds, travel: travelMm })), notes: rig.notes });
  } catch (err) {
    if (err instanceof ImportBodyError) return answer(422, { error: `${err.message}.` });
    throw err;
  }
}
