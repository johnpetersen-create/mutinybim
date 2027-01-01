// SPDX-License-Identifier: Apache-2.0
// Minimal IPC peer for the hosted session test. No solver and no release.
import { randomUUID } from "node:crypto";
process.once("message", ({model,intent,approval}) => {
  if (approval || process.env.MUTINYBIM_ROOM_OPERATOR || process.env.MUTINYBIM_ROOM_RELEASES ||
      model.elements[intent.spaceId]?.kind !== "space") process.exit(1);
  const summary = {modelId:model.modelId,revision:model.revision,spec:{spaceId:intent.spaceId,start:0,intervals:2},fingerprint:randomUUID()};
  process.send({summary},()=>process.exit(0));
});
