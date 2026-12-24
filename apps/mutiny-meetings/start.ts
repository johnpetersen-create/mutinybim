import { readFileSync } from "node:fs";
import { join } from "node:path";
import { meetingServer, options } from "./server.ts";

const config = options(process.env);
const port = Number(process.env.PORT || 3096);
const assets = new Map<string, [string, Buffer]>();
for (const [path, file, type] of [
  ["/", "index.html", "text/html; charset=utf-8"],
  ["/meeting.css", "meeting.css", "text/css; charset=utf-8"],
  ["/meeting.js", "meeting.js", "text/javascript; charset=utf-8"],
]) {
  assets.set(path, [type, readFileSync(join(__dirname, file))]);
}
const server = meetingServer(config, assets);
server.listen(port, config.origin ? "0.0.0.0" : "127.0.0.1", () => {
  console.log("Mutiny Meetings at " + (config.origin ?? "http://127.0.0.1:" + port));
});

function shutdown() {
  // Stop accepting requests, drain active joins, then bound stalled uploads.
  server.close();
  setTimeout(() => server.closeAllConnections(), 5_000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
