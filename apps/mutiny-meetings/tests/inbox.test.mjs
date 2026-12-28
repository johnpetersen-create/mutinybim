import assert from "node:assert/strict";
import { test } from "node:test";
import { createInbox } from "../src/inbox.js";

const people = [{ id: "a", name: "Alice" }, { id: "b", name: "Bob" }];
const answer = { id: 1, sender: "a", payload: { type: "answer", generation: 0, sdp: "answer" } };
const chat = { id: 2, sender: "b", payload: { type: "chat", messageId: "m", text: "hello" } };
const retry = { id: 3, sender: "a", payload: { type: "retry", generation: 0 } };

test("a pending WebRTC answer cannot hold the room ack, another peer's chat or the next retry", () => {
  const messages = [];
  const received = [];
  const inbox = createInbox((...args) => messages.push(args), assert.fail);
  const rtc = {
    receive(signal) {
      received.push(signal.id);
      // Closing the old RTCPeerConnection can leave setRemoteDescription pending forever.
      return signal === answer ? new Promise(() => {}) : Promise.resolve();
    },
  };
  inbox.accept([answer, chat], people, rtc);
  assert.equal(inbox.ack, 2);
  assert.deepEqual(messages, [["Bob", "hello"]]);
  inbox.accept([retry, { ...chat, id: 4 }], people, rtc);
  assert.deepEqual(received, [1, 3]);
  assert.equal(inbox.ack, 4);
  assert.equal(messages.length, 1);
});

test("a rejected signal warns once without replaying the batch or accepting chat from an absent peer", async () => {
  let warnings = 0;
  const inbox = createInbox(assert.fail, () => warnings++);
  inbox.accept([answer, chat], [], {
    async receive() {
      throw new Error("closed");
    },
  });
  await Promise.resolve();
  assert.equal(warnings, 1);
  assert.equal(inbox.ack, 2);
});
