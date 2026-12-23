/** @jest-environment node */
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { MAX_SCRIPT_SOURCE_CHARS } from "@permitzip/bim-library";
import { discover } from "../src/discovery";
import { previewPart } from "../src/part-preview";

function request(text: string): IncomingMessage {
  const req = new IncomingMessage(new Socket());
  req.method = "POST";
  req.headers["content-type"] = "application/json";
  req.setEncoding("utf8");
  req.push(Buffer.from(text));
  req.push(null);
  return req;
}

it("counts UTF-8 bytes and rejects invalid preview requests before starting the runner", async () => {
  const runner = { availability: jest.fn(), run: jest.fn() };
  const limit = 6 * MAX_SCRIPT_SOURCE_CHARS + 65536;
  await expect(previewPart(request("é".repeat(limit / 2 + 1)), "local", runner)).resolves.toMatchObject({ status: 413 });
  await expect(previewPart(request("{}"), "local", runner)).resolves.toMatchObject({ status: 400 });
  expect(runner.availability).not.toHaveBeenCalled();
});

it("accepts synchronous discovery results and only pages collections", () => {
  expect(discover("kit => null", 0)).toBe('{"result":null}');
  expect(() => discover("kit => 42", 1)).toThrow(/Offset requires/);
  expect(() => discover("kit => Promise.resolve(42)", 0)).toThrow(/synchronous JSON/);
  expect(() => discover("42", 0)).toThrow(/synchronous JS arrow/);
  expect(JSON.parse(discover('kit => ["first", "last"]', 1))).toMatchObject({ result: ["last"], total_rows: 2 });
});

it("accepts the exact byte limit for parsing and drains a rejected binary upload", async () => {
  const limit = 6 * MAX_SCRIPT_SOURCE_CHARS + 65536;
  const runner = { availability: jest.fn(), run: jest.fn() };
  const upload = (size: number) => {
    const req = new IncomingMessage(new Socket());
    req.method = "POST";
    req.headers["content-type"] = "application/json";
    req.push(Buffer.alloc(size, 32));
    return req;
  };
  const exact = upload(limit);
  exact.push(null);
  await expect(previewPart(exact, "local", runner)).resolves.toMatchObject({ status: 400 });
  const over = upload(limit + 1);
  await expect(previewPart(over, "local", runner)).resolves.toMatchObject({ status: 413 });
  over.push(Buffer.alloc(32768));
  over.push(null);
  await new Promise(resolve => setImmediate(resolve));
  expect(over.readableEnded).toBe(true);
  expect(runner.availability).not.toHaveBeenCalled();
});
