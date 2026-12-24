/**
 * @jest-environment node
 *
 * The local tool server gives scripts linked IFC reads from the launcher's own links, else from the dev server
 * whose model server it names, when that is on this computer. The read itself is tested with the dev server's
 * real linked models in `packages/bim-devserver/__tests__/local-linked-surfaces.test.ts`.
 */
import { cliLinkedSurfaces, parseArgs, startInMemoryModelServer, type CliOptions } from "@permitzip/bim-mcp/local";

const options = (...argv: string[]) => parseArgs(argv) as CliOptions;

test("a model server on this computer is asked for its linked models; another, or none, is not", () => {
  expect(typeof cliLinkedSurfaces(options("--model-server", "ws://127.0.0.1:3197/sync"))).toBe("function");
  expect(typeof cliLinkedSurfaces(options("--model-server", "ws://localhost:3197/sync"))).toBe("function");
  expect(cliLinkedSurfaces(options("--model-server", "wss://app.mutinybim.com/sync"))).toBeUndefined();
  expect(cliLinkedSurfaces(options())).toBeUndefined();
});

test("a launcher's own links win, and a launcher with none gets none from elsewhere", async () => {
  const server = startInMemoryModelServer();
  try {
    const own = async () => ({ sources: [], note: null });
    expect(cliLinkedSurfaces(options("--model-server", "ws://127.0.0.1:3197/sync"), { server, where: "a test", linkedSurfaces: own })).toBe(own);
    expect(cliLinkedSurfaces(options("--model-server", "ws://127.0.0.1:3197/sync"), { server, where: "a test" })).toBeUndefined();
  } finally {
    await server.close();
  }
});
