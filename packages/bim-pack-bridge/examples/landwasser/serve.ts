import { z } from "zod";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { WebSocketServer } from "ws";
import { installOptInPacks } from "@permitzip/bim-editor/contracts/building-model/installed-packs";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { InMemoryBranchHost, kernelScheduleEvaluator } from "@permitzip/bim-sync";
import { readRequestBody } from "../../../bim-devserver/src/request-body";
import { createEditorDemo } from "../../../bim-editor/demo/server";
import type { buildLandwasser } from "./model";

/** A disposable, single-model editor session. No files, remote authority or persistent branches. */
export async function serve({ model, packs }: ReturnType<typeof buildLandwasser>, port: number) {
  installFirstPartyAddOns();
  installOptInPacks(packs);
  const { main: { hub } } = await InMemoryBranchHost.start(model, { schedules: kernelScheduleEvaluator() });
  const host = "127.0.0.1:" + port;
  const origin = "http://" + host;
  const editor = createEditorDemo({
    optInAddOns: packs.map(p => "@permitzip/bim-pack-" + p.manifest.id),
    mainModelId: async () => model.modelId,
    authority: async branch => branch ? { error: "This example serves Main only." }
      : { url: "ws://" + host + "/sync", modelId: model.modelId },
  });
  const server = createServer((req, res) => {
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url ?? "/", origin);
    if (url.pathname === "/demo-config.json") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ authority: "in-process" }));
      return;
    }
    // The local editor asks for both review lists even in a single-model session.
    if (url.pathname === "/api/dev/proposals" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" }).end('{"proposals":[]}');
      return;
    }
    if (url.pathname === "/api/dev/merges" && req.method === "POST") {
      void readRequestBody(req, 4096).then(body => {
        if (typeof body !== "string") {
          const input = z.object({ userId: z.string(), projectId: z.literal(model.modelId),
            request: z.object({ action: z.literal("list") }) }).safeParse(JSON.parse(body.toString("utf8")));
          if (input.success) {
            res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
              modelId: model.modelId, viewerId: input.data.userId, proposals: [],
              powers: { canApprove: false, canPropose: false, canName: false },
            }));
            return;
          }
        }
        res.writeHead(400).end();
      }).catch(() => res.writeHead(400).end());
      return;
    }
    void editor.handle(req, res, url).then(handled => {
      if (!handled) res.writeHead(404).end();
    }).catch((error: unknown) => {
      console.error(error);
      res.writeHead(500).end();
    });
  });
  const sockets = new WebSocketServer({ server, path: "/sync", maxPayload: 8 * 1024 * 1024,
    verifyClient: (info: { origin: string; req: IncomingMessage }) => info.origin === origin && info.req.headers.host === host });
  sockets.on("connection", socket => {
    const client = { id: randomUUID(), send: (text: string) => socket.send(text) };
    hub.join(client);
    let queue = Promise.resolve();
    socket.on("message", data => {
      queue = queue.then(() => hub.handle(client, data.toString())).catch((error: unknown) => {
        console.error(error);
        socket.close(1011);
      });
    });
    socket.on("error", error => console.error(error));
    socket.on("close", () => { void queue.then(() => hub.leave(client)); });
  });
  server.listen(port, "127.0.0.1", () => {
    editor.warm();
    console.log("Open " + origin + "/m/" + model.modelId + "?view=3d and select 01 · Landwasser in Drawings.");
  });
}
