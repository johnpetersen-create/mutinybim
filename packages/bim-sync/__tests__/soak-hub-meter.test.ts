/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { timedProfile } from "../scripts/soak-hub-meter";
import { HubPositions } from "../scripts/soak-hub-positions";

const incoming = Buffer.from('{"type":"presence","presence":{"activity":{"kind":"idle","walk":{"x":1}}}}');
const outgoing = '{"type":"presence","presence":{"activity":{"kind":"idle","walk":{"x":1}}},"connectionId":"1"}';
const conn = { id: "1", send: () => {} };

test("each pose has one queue and finish sample, even when it reaches no one or spans a deadline", async () => {
  let time = 99;
  const meter = new HubPositions(() => time);
  meter.window(100, 20, 3);
  await meter.enqueue(Promise.resolve(), { handle: async () => {
    meter.sending('{"type":"presence","presence":{"activity":{"kind":"idle"}},"connectionId":"1"}');
  } }, conn, incoming);
  time = 100;
  const queued = meter.enqueue(Promise.resolve(), { handle: async () => {
    time = 109;
    meter.sending(outgoing);
    time = 115;
    meter.sending(outgoing);
    time = 121;
  } }, conn, incoming);
  time = 107;
  await queued;
  // Equal serialized poses on successive calls still count independently.
  await meter.enqueue(Promise.resolve(), { handle: async () => { meter.sending(outgoing); } }, conn, incoming);
  const result = meter.report();
  expect(result.warmup.positions).toMatchObject({ n: 1, registrations: 1, fanouts: 0, noFanout: 1 });
  expect(result.timed.positions).toMatchObject({
    n: 1, registrations: 0, fanouts: 2,
    queueMs: { n: 1, p95: 7 }, handlingMs: { n: 1, p95: 14 }, finishMs: { n: 1, p95: 21 },
    firstSendMs: { n: 1, p95: 9 }, lastSendMs: { n: 1, p95: 15 },
  });
  expect(result.drain.positions).toMatchObject({ n: 1, fanouts: 1, missingLast: 1, lastSendMs: { n: 0, p95: null } });
  expect(result.samples).toEqual([
    ["1", -1, -1, -1, null, null, 0, true],
    ["1", 0, 7, 21, 9, 15, 2, false],
    ["1", 21, 21, 21, 21, null, 1, false],
  ]);
});

test("errors, unmatched sends and still-queued messages are visible", async () => {
  const meter = new HubPositions(() => 1);
  meter.window(0, 20, 2);
  const queued = meter.enqueue(Promise.resolve(), { handle: async () => {
    meter.sending('{"type":"error","code":"invalid_json"}');
  } }, conn, Buffer.from("{"));
  expect(meter.report().uncounted).toBe(1);
  await queued;
  meter.sending(outgoing);
  meter.sending(outgoing);
  expect(meter.report()).toMatchObject({
    frames: 1, other: 1, uncounted: 0, malformed: 1, unmatchedFanouts: 2, positions: { n: 0 },
  });
});

test("the exported V8 profile retains only timed hits and rebases the first interval", () => {
  const callFrame = { functionName: "", scriptId: "1", lineNumber: 1, columnNumber: 0, url: "" };
  const profile = timedProfile({
    startTime: 100, endTime: 5100,
    nodes: [{ id: 1, callFrame, hitCount: 2 }, { id: 2, callFrame, hitCount: 2 }],
    samples: [1, 2, 1, 2], timeDeltas: [100, 1100, 200, 2600],
  }, 1, 4);
  expect(profile).toMatchObject({
    startTime: 1100, endTime: 4100, samples: [2, 1], timeDeltas: [200, 200],
    nodes: [{ id: 1, hitCount: 1 }, { id: 2, hitCount: 1 }],
  });
});

test("the first frame after arming starts measurement before the socket queue runs", async () => {
  const poses = new HubPositions(() => 100);
  const order: string[] = [];
  const hub = { handle: async () => { order.push("handle"); } };
  await poses.enqueue(Promise.resolve(), hub, conn, Buffer.from("{}"));
  poses.window(100, 20, 3, () => order.push("start"));
  const first = poses.enqueue(Promise.resolve(), hub, conn, incoming);
  const second = poses.enqueue(first, hub, conn, incoming);
  expect(order).toEqual(["handle", "start"]);
  await second;
  expect(order).toEqual(["handle", "start", "handle", "handle"]);
});
