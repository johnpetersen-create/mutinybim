import assert from "node:assert/strict";
import { test } from "node:test";
import { connections } from "../src/peers.js";

const drain = () => new Promise((resolve) => setImmediate(resolve));
function setup(t, self) {
  const pcs = [],
    signals = [],
    warnings = [],
    tracks = [],
    messages = [];
  function mockGlobal(name, value) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]));
  }
  mockGlobal("document", { body: { append() {} }, createElement: () => ({ remove() {} }) });
  function capture() {
    const track = {
      stop() {
        this.stopped = true;
      },
    };
    tracks.push(track);
    return { getAudioTracks: () => [track], getVideoTracks: () => [track] };
  }
  mockGlobal("navigator", { mediaDevices: { getUserMedia: capture, getDisplayMedia: capture } });
  mockGlobal(
    "RTCPeerConnection",
    class {
      connectionState = "new";
      candidates = [];
      media = [];
      constructor() {
        pcs.push(this);
      }
      addTransceiver(kind) {
        const slot = {
          receiver: { track: { kind } },
          sender: {
            async replaceTrack(track) {
              this.track = track;
            },
          },
        };
        this.media.push(slot);
        return slot;
      }
      getTransceivers() {
        return this.media;
      }
      createDataChannel(label) {
        this.channel = { label, readyState: "connecting", bufferedAmount: 0, send() {}, close() {} };
        return this.channel;
      }
      open() {
        if (!this.channel) this.ondatachannel({ channel: this.createDataChannel("room") });
        this.channel.readyState = "open";
        this.channel.onopen();
      }
      fail() {
        this.connectionState = "failed";
        this.onconnectionstatechange();
      }
      close() {
        this.connectionState = "closed";
        this.channel?.onclose?.();
      }
      async createOffer() {
        return { type: "offer", sdp: "offer" };
      }
      async createAnswer() {
        return { type: "answer", sdp: "answer" };
      }
      async addIceCandidate(candidate) {
        this.candidates.push(candidate);
      }
      async setRemoteDescription(desc) {
        this.remoteDescription = desc;
        if (desc.type === "offer") for (const kind of ["audio", "video"]) this.addTransceiver(kind);
      }
      async setLocalDescription() {
        // Exercise browsers emitting ICE before their SDP promise settles.
        this.onicecandidate({ candidate: { toJSON: () => ({ candidate: "early" }) } });
      }
    },
  );
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rtc = connections(self, {
    state() {},
    screen() {},
    signal: (data) => signals.push(data),
    warn: (s) => warnings.push(s),
    chat: (_, text) => messages.push(text),
  });
  t.after(() => rtc.close());
  function receive(sender, type, generation) {
    return rtc.receive({
      sender,
      payload: { type, generation, sdp: type, candidate: { candidate: "remote" } },
    });
  }
  return { rtc, pcs, signals, warnings, tracks, messages, receive };
}

test("offerer rebuilds only the failed pair, ignores duplicate retries and stale callbacks", async (t) => {
  const { rtc, pcs, signals, tracks, receive, messages } = setup(t, "a");
  rtc.update([{ id: "b" }, { id: "c" }]);
  await drain();
  const [old, healthy] = pcs;
  old.open();
  healthy.open();
  await rtc.toggleMic();
  await rtc.present();
  signals.length = 0;
  old.fail();
  await receive("b", "retry", 0);
  await drain();
  const next = pcs[2];
  assert.equal(pcs.length, 3);
  assert.equal(old.connectionState, "closed");
  assert.equal(rtc.connected("c"), true);
  assert.deepEqual(
    signals.map(({ to, data }) => [to, data.type, data.generation]),
    [
      ["b", "offer", 1],
      ["b", "ice", 1],
    ],
  );
  assert.equal(tracks.length, 2);
  assert.deepEqual(
    next.media.map((x) => x.sender.track),
    tracks,
  );
  old.channel.onmessage({ data: '{"chat":"late"}' });
  old.fail();
  assert.deepEqual(messages, []);
  await receive("b", "answer", 0);
  await receive("b", "ice", 0);
  assert.equal(next.remoteDescription, undefined);
  await receive("b", "answer", 1);
  assert.equal(next.candidates.length, 0);
  next.open();
  t.mock.timers.tick(60_000);
  assert.equal(rtc.connected("b"), true);
  assert.equal(rtc.retry(), 0);
  assert.equal(pcs.length, 3);
  rtc.close();
  assert.ok(tracks.every((track) => track.stopped));
});

test("a stuck offer gets one automatic retry, then requires a manual retry", async (t) => {
  const { rtc, pcs, warnings, signals, tracks } = setup(t, "a");
  rtc.update([{ id: "b" }]);
  t.mock.timers.tick(60_000);
  t.mock.timers.tick(60_000);
  await drain();
  assert.equal(pcs.length, 2);
  assert.equal(rtc.state("b"), "failed");
  assert.equal(warnings.length, 1);
  assert.equal(rtc.retry(), 1);
  assert.equal(rtc.retry(), 0);
  assert.equal(pcs.length, 3);
  signals.length = 0;
  rtc.close();
  rtc.update([{ id: "b" }]);
  await drain();
  t.mock.timers.tick(60_000);
  assert.equal(pcs.length, 3);
  assert.deepEqual(signals, []);
  assert.deepEqual(tracks, []);
});

test("answerer requests recovery once per failure and reattaches active tracks to new offers", async (t) => {
  const { rtc, pcs, receive, signals, tracks } = setup(t, "b");
  rtc.update([{ id: "a" }]);
  await receive("a", "offer", 0);
  pcs[0].open();
  await rtc.toggleMic();
  await rtc.present();
  signals.length = 0;
  pcs[0].fail();
  pcs[0].channel.onclose();
  assert.equal(rtc.state("a"), "connecting");
  assert.equal(rtc.connected("a"), false);
  assert.deepEqual(signals, [{ to: "a", data: { type: "retry", generation: 0 } }]);
  await receive("a", "offer", 1);
  await receive("a", "offer", 1);
  await receive("a", "offer", 0);
  assert.equal(pcs.length, 2);
  assert.deepEqual(
    signals.map((s) => s.data.type),
    ["retry", "answer", "ice"],
  );
  assert.deepEqual(
    pcs[1].media.map((x) => x.sender.track),
    tracks,
  );
  pcs[1].fail();
  assert.equal(rtc.state("a"), "failed");
  assert.equal(rtc.retry(), 1);
  assert.equal(rtc.retry(), 0);
  assert.equal(signals.at(-1).data.generation, 1);
  await receive("a", "offer", 2);
  pcs[2].open();
  assert.equal(rtc.connected("a"), true);
  assert.equal(tracks.length, 2);
});

test("an answerer times out waiting for a replacement and cancels recovery on departure", async (t) => {
  const { rtc, pcs, signals, receive } = setup(t, "b");
  rtc.update([{ id: "a" }]);
  t.mock.timers.tick(15_000);
  assert.equal(signals.length, 1);
  t.mock.timers.tick(15_000);
  assert.equal(rtc.state("a"), "failed");
  assert.equal(rtc.retry(), 1);
  rtc.update([]);
  await receive("a", "offer", 1);
  t.mock.timers.tick(60_000);
  assert.equal(signals.length, 2);
  assert.equal(pcs.length, 1);
  assert.equal(rtc.retry(), 0);
});

test("a transient departure cannot replay old negotiation data into the replacement connection", async (t) => {
  const { rtc, receive, pcs, signals } = setup(t, "a");
  rtc.update([{ id: "b" }]);
  await drain();
  rtc.update([]);
  rtc.update([{ id: "b" }]);
  await drain();
  assert.deepEqual(
    signals.filter((s) => s.data.type === "offer").map((s) => s.data.generation),
    [0, 1],
  );
  await receive("b", "answer", 0);
  await receive("b", "retry", 0);
  assert.equal(pcs[1].remoteDescription, undefined);
  assert.equal(pcs.length, 2);
  await receive("b", "answer", 1);
  pcs[1].open();
  assert.ok(rtc.connected("b"));
});

test("chat identifies only successful direct sends for the server fallback", async (t) => {
  const { rtc, pcs } = setup(t, "a");
  rtc.update([{ id: "b" }, { id: "c" }, { id: "d" }]);
  await drain();
  for (const pc of pcs) pc.open();
  pcs[1].channel.bufferedAmount = 65536;
  pcs[2].channel.send = () => {
    throw new Error("closed while sending");
  };
  assert.deepEqual([...rtc.send({ chat: "hello" })], ["b"]);
  assert.equal(pcs.length, 4);
  assert.equal(rtc.connected("b"), true);
});
