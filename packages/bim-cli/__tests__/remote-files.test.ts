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
