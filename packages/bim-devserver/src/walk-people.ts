/**
 * The people this server offers to whoever walks (docs/OFFERED-FIGURES.md).
 *
 *   GET /api/local/walk-people              who there are, and who someone who chose nobody is one of
 *   GET /api/local/walk-people?id=<id>      that one's part type, null when they aren't offered here
 *   GET /api/local/walk-people?id=<id>&file the file they are drawn from
 */
import type { ServerResponse } from "node:http";
import type { OfferedFigures } from "@permitzip/bim-script/offered-figures";

export const WALK_PEOPLE_ROUTE = "/api/local/walk-people";

export async function sendWalkPeople(figures: OfferedFigures, res: ServerResponse, url: URL): Promise<void> {
  const id = url.searchParams.get("id");
  const head = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (id === null || !url.searchParams.has("file")) {
    // Everyone here can place any of them with a script, so none is kept from them.
    res.writeHead(200, { ...head, "content-type": "application/json" });
    res.end(JSON.stringify(id === null ? await figures.forWalks() : { definition: await figures.lookFor(id, true) }));
    return;
  }
  const file = await figures.lookFile(id, true);
  if (!file) {
    res.writeHead(404, { ...head, "content-type": "text/plain" }).end("Nobody by this name is offered here.");
    return;
  }
  res.writeHead(200, { ...head, "content-type": "application/octet-stream", "content-length": String(file.bytes.length) });
  res.end(file.bytes);
}
