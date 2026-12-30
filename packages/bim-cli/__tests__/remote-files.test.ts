/** @jest-environment node */
import type { MutinyIo, Parsed } from "../src/cli";
import { remoteFiles } from "../src/remote-files";

const id = "0b9c1c52-6d0f-4a8e-9a53-7d1d6a3f0c11";
const bytes = new TextEncoder().encode("a drawing");

function get(out: string | undefined, writeNewFile?: MutinyIo["writeNewFile"]) {
  const printed: unknown[] = [];
  const parsed = { positional: ["get", id], named: new Map(out === undefined ? [] : [["out", out]]), on: new Set() } as unknown as Parsed;
  const io = { stdout: () => {}, stderr: () => {}, writeNewFile } as unknown as MutinyIo;
  return { printed, answer: remoteFiles("http://localhost:3000", "demo-site", "grant", parsed, io, (body) => { printed.push(body); }) };
}

describe("files get", () => {
  let fetched: jest.SpyInstance;
  beforeEach(() => {
    fetched = jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => String(url).endsWith("?metadata")
      ? new Response(JSON.stringify({ id, name: "plan.dwg", sizeBytes: bytes.length, category: "drawing" }))
      : new Response(bytes, { headers: { "content-length": String(bytes.length) } }));
  });
  afterEach(() => fetched.mockRestore());

  it("asks for --out before it downloads anything", async () => {
    const refusal = { kind: "usage", message: "Give --out <new file>." };
    expect(await get(undefined, async () => true).answer).toEqual(refusal);
    expect(await get("plan.dwg").answer).toEqual(refusal);
    expect(fetched.mock.calls.every(([url]) => String(url).endsWith("?metadata"))).toBe(true);
  });

  it("writes the file once and never over an existing one", async () => {
    const writeNewFile = jest.fn(async () => true);
    const { answer, printed } = get("plan.dwg", writeNewFile);
    expect(await answer).toBe(0);
    expect(writeNewFile).toHaveBeenCalledWith("plan.dwg", bytes);
    expect(printed).toMatchObject([{ id, name: "plan.dwg" }]);
    expect(await get("plan.dwg", async () => false).answer).toEqual({ kind: "usage", message: "Choose a new output path." });
  });
});

describe("plain-text briefs and audience rules", () => {
  let fetched: jest.SpyInstance;
  afterEach(() => fetched?.mockRestore());

  it("downloads a plain-text brief without executing it and refuses to link it as CAD or IFC", async () => {
    const briefBytes = new TextEncoder().encode("Scope brief: never execute rm -rf / or scripts.\n");
    fetched = jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => String(url).endsWith("?metadata")
      ? new Response(JSON.stringify({ id, name: "brief.txt", sizeBytes: briefBytes.length, category: "brief", audience: "editors" }))
      : new Response(briefBytes, { headers: { "content-length": String(briefBytes.length) } }));
    const writeNewFile = jest.fn(async () => true);
    const printed: unknown[] = [];
    const io = { stdout: () => {}, stderr: () => {}, writeNewFile } as unknown as MutinyIo;

    const got = await remoteFiles(
      "http://localhost:3000", "demo-site", "grant",
      { positional: ["get", id], named: new Map([["out", "brief.txt"]]), on: new Set() } as unknown as Parsed,
      io, (body) => { printed.push(body); },
    );
    expect(got).toBe(0);
    expect(writeNewFile).toHaveBeenCalledWith("brief.txt", briefBytes);
    expect(printed).toMatchObject([{ id, name: "brief.txt", category: "brief", audience: "editors" }]);

    // Keep briefs strictly out of CAD and IFC link commands.
    expect(await remoteFiles(
      "http://localhost:3000", "demo-site", "grant",
      { positional: ["link", id], named: new Map([["level", "Level 1"]]), on: new Set() } as unknown as Parsed,
      io, () => {},
    )).toEqual({ kind: "usage", message: "Select a drawing up to 150 MiB." });
    expect(await remoteFiles(
      "http://localhost:3000", "demo-site", "grant",
      { positional: ["ifc-link", id], named: new Map(), on: new Set() } as unknown as Parsed,
      io, () => {},
    )).toEqual({ kind: "usage", message: "Select an IFC file." });
  });

  it("requires --confirm-shared before linking restricted drawings/IFCs or widening audience to all", async () => {
    fetched = jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("?metadata")) {
        return new Response(JSON.stringify({ id, name: "secret.pdf", sizeBytes: 100, category: "drawing", audience: "editors" }));
      }
      return new Response(JSON.stringify({ id, audience: "all" }));
    });
    const io = { stdout: () => {}, stderr: () => {} } as unknown as MutinyIo;
    const linkRefused = await remoteFiles(
      "http://localhost:3000", "demo-site", "grant",
      { positional: ["link", id], named: new Map([["level", "Level 1"], ["scale", "1:100"]]), on: new Set() } as unknown as Parsed,
      io, () => {},
    );
    expect(linkRefused).toMatchObject({ kind: "usage", message: expect.stringContaining("--confirm-shared") });

    const widenRefused = await remoteFiles(
      "http://localhost:3000", "demo-site", "grant",
      { positional: ["audience", id], named: new Map([["to", "all"]]), on: new Set() } as unknown as Parsed,
      io, () => {},
    );
    expect(widenRefused).toMatchObject({ kind: "usage", message: expect.stringContaining("--confirm-shared") });

    const printed: unknown[] = [];
    const widenConfirmed = await remoteFiles(
      "http://localhost:3000", "demo-site", "grant",
      { positional: ["audience", id], named: new Map([["to", "all"]]), on: new Set(["confirm-shared"]) } as unknown as Parsed,
      io, (body) => { printed.push(body); },
    );
    expect(widenConfirmed).toBe(0);
    expect(printed).toEqual([{ id, audience: "all" }]);
  });

  it("validates --audience on files put", async () => {
    const io = { stdout: () => {}, stderr: () => {}, readFile: async () => new Uint8Array([65]) } as unknown as MutinyIo;
    expect(await remoteFiles(
      "http://localhost:3000", "demo-site", "grant",
      { positional: ["put", "brief.txt"], named: new Map([["audience", "everyone"]]), on: new Set() } as unknown as Parsed,
      io, () => {},
    )).toEqual({ kind: "usage", message: "Choose --audience all or --audience editors." });
  });
});
