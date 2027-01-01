// SPDX-License-Identifier: Apache-2.0
// Server only. Both editor hosts read the same operator-controlled release
// directory. Browser release also needs a fresh, operator-approved job.
import { constants } from "node:fs";
import { open, rename, unlink, mkdtemp, rmdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { ModelState } from "@permitzip/bim-kernel";
import { roomFieldBinding } from "@permitzip/bim-pack-mechanical";
import { ROOM_FIELD_FILE_LIMIT, projectRoomField, roomFieldRelease, readRoomField } from "@permitzip/bim-pack-thermal";

function target(root: string, id: string) {
  // A single component, including for model copies. Never accept a path
  // from an HTTP request or fall back to the copy's parent.
  if (!isAbsolute(root) || !id || Buffer.byteLength(id) > 160) throw Error("Check the room release directory and model ID.");
  return join(root, Buffer.from(id).toString("base64url")+".json");
}

/** Publish a completed viewerFile from the trusted terminal by atomic rename.
 * The private directory is provisioned separately from all model uploads. */
export async function publishRoomField(root: string, text: string, authorize?: () => Promise<boolean>) {
  if (Buffer.byteLength(text) > ROOM_FIELD_FILE_LIMIT) throw Error("Reduce the field size before publishing.");
  const release = roomFieldRelease.parse(JSON.parse(text));
  const file = target(root, projectRoomField(release.playback).modelId);
  const scratch = await mkdtemp(join(root,".release-"));
  const part = join(scratch,"field");
  try {
    const handle = await open(part,"wx",0o600);
    try { await handle.writeFile(text); } finally { await handle.close(); }
    if (authorize && !await authorize()) throw Error("Room study revoked.");
    await rename(part,file);
  } finally {
    await unlink(part).catch(() => undefined);
    await rmdir(scratch);
  }
}

/** The caller checks access before passing the current, exact model head. */
export async function releasedRoomField(model: ModelState, copyId: string, root = process.env.MUTINYBIM_ROOM_RELEASES) {
  if (!root || copyId !== model.modelId) return null;
  try {
    const file = await open(target(root,copyId),constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > ROOM_FIELD_FILE_LIMIT || !info.size) return null;
      const bytes = Buffer.alloc(info.size);
      const { bytesRead } = await file.read(bytes,0,info.size,0);
      if (bytesRead !== info.size) return null;
      const parsed: unknown = JSON.parse(bytes.toString("utf8"));
      const playback = readRoomField(parsed, f => roomFieldBinding(model,f));
      return JSON.stringify({ format:"mutiny-room-field-v1", binding:roomFieldBinding(model,playback), playback });
    } finally {
      await file.close();
    }
  } catch {
    // Missing, stale and malformed exports are all unavailable. No host paths.
    return null;
  }
}
