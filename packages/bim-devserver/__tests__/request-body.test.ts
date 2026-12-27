/** @jest-environment node */
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { readRequestBody, requestJson } from "../src/request-body";

function request(text: string, decoded = false): IncomingMessage {
  const req = new IncomingMessage(new Socket());
  if (decoded) req.setEncoding("utf8");
  req.push(Buffer.from(text));
  req.push(null);
  return req;
}

it("counts bytes with or without an HTTP decoder and leaves rejected requests open for a reply", async () => {
  for (const decoded of [true, false]) {
    await expect(readRequestBody(request("é", decoded), 2)).resolves.toEqual(Buffer.from("é"));
    const over = request("é", decoded);
    await expect(readRequestBody(over, 1)).resolves.toBe("too large");
    expect(over.destroyed).toBe(false);
  }
});

it("applies the same 64 KiB limit to small JSON routes", async () => {
  const exact = JSON.stringify("é".repeat(32767));
  await expect(requestJson(request(exact, true))).resolves.toHaveLength(32767);
  await expect(requestJson(request(exact + " "))).resolves.toBeNull();
  await expect(requestJson(request("{"))).resolves.toBeNull();
});

it("drains later chunks after an oversized upload so the connection can be reused", async () => {
  const req = new IncomingMessage(new Socket());
  req.push(Buffer.from("over"));
  await expect(readRequestBody(req, 3)).resolves.toBe("too large");
  req.push(Buffer.alloc(32768));
  req.push(null);
  await new Promise(resolve => setImmediate(resolve));
  expect(req.readableEnded).toBe(true);
});
