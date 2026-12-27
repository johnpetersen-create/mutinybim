// SPDX-License-Identifier: Apache-2.0
import { once } from "node:events";
import { WebSocket, type RawData } from "ws";
import { z } from "zod";
import type { Profile } from "./soak-workload";

const sample = z.looseObject({ elapsedMs: z.number(), heapUsed: z.number(), rss: z.number(), bufferedBytes: z.number() });
const snapshot = z.looseObject({
  revision: z.number().int().nonnegative(), digest: z.string(), keysByRevision: z.array(z.string()),
  authorsByRevision: z.array(z.string()),
  memory: z.array(sample).min(1), peakBufferedBytes: z.number(),
});
export type Snapshot = z.infer<typeof snapshot>;
export type Sample = z.infer<typeof sample>;

// This link only carries markers and the hub's final log. The driver times
// every delivery on its own clock.
export function message(ws: WebSocket, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(fail, timeoutMs);
    function clean() {
      clearTimeout(timer);
      ws.off("message", got);
      ws.off("close", fail);
      ws.off("error", fail);
    }
    function got(data: RawData) { clean(); resolve(data.toString()); }
    function fail() { clean(); reject(Error("The link between the hub and the driver closed or timed out.")); }
    ws.once("close", fail);
    ws.once("error", fail);
    ws.once("message", got);
  });
}

export const mismatch = "Use the same options for the hub and the driver.";

// A generic "ready" or a server echoing the request must not start the load.
export const hubReady = (profile: Profile) => "mutinybim-soak-v1 ready " + JSON.stringify(profile);

/** Fails unless a soak hub with the same options answers on this loopback port. */
export async function controlLink(port: number, profile: Profile) {
  const ws = new WebSocket("ws://127.0.0.1:" + port + "/measure", { handshakeTimeout: 10000 });
  ws.on("error", () => ws.terminate());
  await once(ws, "open");
  try {
    const answer = message(ws, 10000);
    ws.send(JSON.stringify(profile));
    const said = await answer;
    if (said !== hubReady(profile)) throw Error(said === "mismatch" ? mismatch : "This port is not a soak hub.");
  } catch (e) {
    ws.terminate();
    throw e;
  }
  return {
    start() { ws.send("start"); },
    async finish(): Promise<Snapshot> {
      const result = message(ws, 30000);
      ws.send("end");
      return snapshot.parse(JSON.parse(await result));
    },
    close() { ws.terminate(); },
  };
}
