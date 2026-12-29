/** @jest-environment node */
import type { MeetingSignal } from "@permitzip/bim-sync/meetings";
import { connections } from "../src/mesh";
import type { VoiceLock } from "../src/voice-lock";
import { AudioStub } from "./audio-stub";

/** A fresh copy: the page keeps its certificate. */
const certificateModule = () => {
  let loaded: typeof import("../src/certificate") | undefined;
  jest.isolateModules(() => { loaded = require("../src/certificate"); });
  if (!loaded) throw new Error("not loaded");
  return loaded;
};

const drain = () => new Promise((resolve) => setImmediate(resolve));
const globals = new Map<string, PropertyDescriptor | undefined>();
function mockGlobal(name: string, value: unknown) {
  if (!globals.has(name)) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true });
}

interface MockTrack { stopped?: boolean; stop(): void }
class MockChannel {
  readyState = "connecting";
  bufferedAmount = 0;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor(readonly label: string) {}
  send(_: string) {}
  close() {}
}
function slotOf(kind: string) {
  return {
    kind,
    receiver: { track: { kind } },
    stop: jest.fn(),
    sender: {
      track: undefined as MockTrack | null | undefined,
      async replaceTrack(track: MockTrack | null) {
        this.track = track;
      },
    },
  };
}
class MockConnection {
  static all: MockConnection[] = [];
  connectionState = "new";
  candidates: unknown[] = [];
  media: ReturnType<typeof slotOf>[] = [];
  remoteDescription?: { type: string };
  channel?: MockChannel;
  onicecandidate?: (e: { candidate: { type?: string; toJSON(): object } }) => void;
  onconnectionstatechange?: () => void;
  ontrack?: (e: { track: { kind: string; onunmute?: () => void }; transceiver: ReturnType<typeof slotOf> }) => void;
  /** What an offer from the other side has room for. */
  static offered = ["audio", "video"];
  ondatachannel?: (e: { channel: MockChannel }) => void;
  static generateCertificate = jest.fn();
  constructor(readonly config: { iceServers: unknown; certificates: unknown; iceTransportPolicy?: string }) {
    MockConnection.all.push(this);
  }
  addTransceiver(kind: string) {
    const slot = slotOf(kind);
    this.media.push(slot);
    return slot;
  }
  getTransceivers() {
    return this.media;
  }
  createDataChannel(label: string) {
    return (this.channel = new MockChannel(label));
  }
  open() {
    if (!this.channel) this.ondatachannel?.({ channel: this.createDataChannel("room") });
    if (!this.channel) throw new Error("no channel");
    this.channel.readyState = "open";
    this.channel.onopen?.();
  }
  fail() {
    this.connectionState = "failed";
    this.onconnectionstatechange?.();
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
  async addIceCandidate(candidate: unknown) {
    this.candidates.push(candidate);
  }
  async setRemoteDescription(desc: { type: string }) {
    this.remoteDescription = desc;
    if (desc.type === "offer") for (const kind of MockConnection.offered) this.addTransceiver(kind);
  }
  async setLocalDescription() {
    // Exercise browsers emitting ICE before their SDP promise settles.
    this.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: "early" }) } });
  }
}

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const rtc of open.splice(0)) rtc.close();
  jest.useRealTimers();
  for (const [name, old] of globals) {
    if (old) Object.defineProperty(globalThis, name, old);
    else Reflect.deleteProperty(globalThis, name);
  }
  globals.clear();
});

const strong = { expires: Infinity } as RTCCertificate;

function setup(self: string, certificate: RTCCertificate | null = strong, media: VoiceLock | "open" = "open") {
  const signals: Array<{ readonly to: string; readonly data: MeetingSignal }> = [];
  const warnings: string[] = [];
  const tracks: MockTrack[] = [];
  const messages: string[] = [];
  const sounds: Array<{ muted?: boolean }> = [];
  const pcs = (MockConnection.all = []) as MockConnection[];
  mockGlobal("document", {
    body: { append() {} },
    createElement: () => {
      const sound: { muted?: boolean; remove(): void } = { remove() {} };
      sounds.push(sound);
      return sound;
    },
  });
  function capture() {
    const track: MockTrack = {
      stop() {
        this.stopped = true;
      },
    };
    tracks.push(track);
    return { getAudioTracks: () => [track], getVideoTracks: () => [track] };
  }
  mockGlobal("navigator", { mediaDevices: { getUserMedia: capture, getDisplayMedia: capture } });
  mockGlobal("RTCPeerConnection", MockConnection);
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
  const rtc = connections(self, {
    state() {},
    screen() {},
    blocked() {},
    signal: (data) => signals.push(data),
    warn: (s) => warnings.push(s),
    chat: (_, text) => messages.push(text),
  }, certificate, media);
  open.push(rtc);
  function receive(sender: string, type: MeetingSignal["type"], generation: number) {
    const payload: MeetingSignal = type === "ice" ? { type, generation, candidate: { candidate: "remote" } }
      : type === "retry" ? { type, generation } : { type, generation, sdp: type };
    return rtc.receive({ sender, payload });
  }
  const pc = (index: number) => {
    const found = pcs[index];
    if (!found) throw new Error(`no connection ${index}`);
    return found;
  };
  return { rtc, pcs, pc, signals, warnings, tracks, messages, sounds, receive };
}

test("offerer rebuilds only the failed pair, ignores duplicate retries and stale callbacks", async () => {
  const { rtc, pc, pcs, signals, tracks, receive, messages } = setup("a");
  rtc.update([{ id: "b", name: "b" }, { id: "c", name: "c" }]);
  await drain();
  const [old, healthy] = [pc(0), pc(1)];
  old.open();
  healthy.open();
  await rtc.toggleMic();
  await rtc.present();
  signals.length = 0;
  old.fail();
  await receive("b", "retry", 0);
  await drain();
  const next = pc(2);
  expect(pcs.length).toBe(3);
  expect(old.connectionState).toBe("closed");
  expect(rtc.connected("c")).toBe(true);
  expect(signals.map(({ to, data }) => [to, data.type, data.generation])).toEqual([
      ["b", "offer", 1],
      ["b", "ice", 1],
    ]);
  expect(tracks.length).toBe(2);
  expect(next.media.map((x) => x.sender.track)).toEqual(tracks);
  old.channel?.onmessage?.({ data: '{"chat":"late"}' });
  old.fail();
  expect(messages).toEqual([]);
  await receive("b", "answer", 0);
  await receive("b", "ice", 0);
  expect(next.remoteDescription).toBe(undefined);
  await receive("b", "answer", 1);
  expect(next.candidates.length).toBe(0);
  next.open();
  jest.advanceTimersByTime(60_000);
  expect(rtc.connected("b")).toBe(true);
  expect(rtc.retry()).toBe(0);
  expect(pcs.length).toBe(3);
  rtc.close();
  expect(tracks.every((track) => track.stopped)).toBe(true);
});

test("a stuck offer gets one automatic retry, then requires a manual retry", async () => {
  const { rtc, pcs, warnings, signals, tracks } = setup("a");
  rtc.update([{ id: "b", name: "b" }]);
  jest.advanceTimersByTime(60_000);
  jest.advanceTimersByTime(60_000);
  await drain();
  expect(pcs.length).toBe(2);
  expect(rtc.state("b")).toBe("failed");
  expect(warnings.length).toBe(1);
  expect(rtc.retry()).toBe(1);
  expect(rtc.retry()).toBe(0);
  expect(pcs.length).toBe(3);
  signals.length = 0;
  rtc.close();
  rtc.update([{ id: "b", name: "b" }]);
  await drain();
  jest.advanceTimersByTime(60_000);
  expect(pcs.length).toBe(3);
  expect(signals).toEqual([]);
  expect(tracks).toEqual([]);
});

test("a page that was busy loses no time by it, and nobody is told until the other has had long enough to load", async () => {
  const { rtc, pcs, warnings, receive } = setup("a");
  rtc.update([{ id: "b", name: "b" }]);
  await drain();
  // However long a page hangs, it wakes to a single tick.
  jest.advanceTimersToNextTimer();
  expect(pcs.length).toBe(1);
  jest.advanceTimersByTime(14_000);
  expect(pcs.length).toBe(2);
  jest.advanceTimersByTime(44_000);
  expect([rtc.state("b"), warnings]).toEqual([pcs[1]?.connectionState, []]);
  jest.advanceTimersByTime(1000);
  expect([rtc.state("b"), warnings.length]).toEqual(["failed", 1]);
  // Even then an answer connects.
  await receive("b", "answer", 1);
  pcs[1]?.open();
  expect([rtc.state("b"), rtc.connected("b")]).toEqual([pcs[1]?.connectionState, true]);
});

test("answerer requests recovery once per failure and reattaches active tracks to new offers", async () => {
  const { rtc, pc, pcs, receive, signals, tracks } = setup("b");
  rtc.update([{ id: "a", name: "a" }]);
  await receive("a", "offer", 0);
  pc(0).open();
  await rtc.toggleMic();
  await rtc.present();
  signals.length = 0;
  pc(0).fail();
  pc(0).channel?.onclose?.();
  expect(rtc.state("a")).toBe("connecting");
  expect(rtc.connected("a")).toBe(false);
  expect(signals).toEqual([{ to: "a", data: { type: "retry", generation: 0 } }]);
  await receive("a", "offer", 1);
  await receive("a", "offer", 1);
  await receive("a", "offer", 0);
  expect(pcs.length).toBe(2);
  expect(signals.map((s) => s.data.type)).toEqual(["retry", "answer", "ice"]);
  expect(pc(1).media.map((x) => x.sender.track)).toEqual(tracks);
  pc(1).fail();
  expect(rtc.state("a")).toBe("failed");
  expect(rtc.retry()).toBe(1);
  expect(rtc.retry()).toBe(0);
  expect(signals.at(-1)?.data.generation).toBe(1);
  await receive("a", "offer", 2);
  pc(2).open();
  expect(rtc.connected("a")).toBe(true);
  expect(tracks.length).toBe(2);
});

test("an answerer times out waiting for a replacement and cancels recovery on departure", async () => {
  const { rtc, pcs, signals, receive } = setup("b");
  rtc.update([{ id: "a", name: "a" }]);
  jest.advanceTimersByTime(15_000);
  expect(signals.length).toBe(1);
  jest.advanceTimersByTime(45_000);
  expect(rtc.state("a")).toBe("failed");
  expect(rtc.retry()).toBe(1);
  rtc.update([]);
  await receive("a", "offer", 1);
  jest.advanceTimersByTime(60_000);
  expect(signals.length).toBe(2);
  expect(pcs.length).toBe(1);
  expect(rtc.retry()).toBe(0);
});

test("a transient departure cannot replay old negotiation data into the replacement connection", async () => {
  const { rtc, pc, receive, pcs, signals } = setup("a");
  rtc.update([{ id: "b", name: "b" }]);
  await drain();
  rtc.update([]);
  rtc.update([{ id: "b", name: "b" }]);
  await drain();
  expect(signals.filter((s) => s.data.type === "offer").map((s) => s.data.generation)).toEqual([0, 1]);
  await receive("b", "answer", 0);
  await receive("b", "retry", 0);
  expect(pc(1).remoteDescription).toBe(undefined);
  expect(pcs.length).toBe(2);
  await receive("b", "answer", 1);
  pc(1).open();
  expect(rtc.connected("b")).toBe(true);
});

test("chat identifies only successful direct sends for the server fallback", async () => {
  const { rtc, pc, pcs } = setup("a");
  rtc.update([{ id: "b", name: "b" }, { id: "c", name: "c" }, { id: "d", name: "d" }]);
  await drain();
  for (const pc of pcs) pc.open();
  const [full, closing] = [pc(1).channel, pc(2).channel];
  if (!full || !closing) throw new Error("no channel");
  full.bufferedAmount = 65536;
  closing.send = () => {
    throw new Error("closed while sending");
  };
  expect([...(rtc.send({ chat: "hello" }) ?? [])]).toEqual(["b"]);
  expect(pcs.length).toBe(4);
  expect(rtc.connected("b")).toBe(true);
});

test("silences a person here, keeps them silent through a reconnect, and uses fresh relay access for new connections", async () => {
  const { rtc, pc, sounds, receive } = setup("b");
  rtc.update([{ id: "a", name: "a" }]);
  expect(sounds[0]?.muted).toBe(false);
  rtc.silence("a", true);
  expect(sounds[0]?.muted).toBe(true);
  rtc.setIceServers([{ urls: "stun:192.0.2.1:3478" }]);
  expect(pc(0).config.iceServers).toEqual([]);
  await receive("a", "offer", 1);
  expect(pc(1).config.iceServers).toEqual([{ urls: "stun:192.0.2.1:3478" }]);
  expect(sounds[1]?.muted).toBe(true);
  rtc.silence("a", false);
  expect(sounds[1]?.muted).toBe(false);
});

test("a relay-only person is only ever reached through the relay, retries included, and starts over when that changes", async () => {
  const { rtc, pcs, pc, receive } = setup("b");
  rtc.update([{ id: "a", name: "a", relayOnly: true }, { id: "c", name: "c" }]);
  await receive("a", "offer", 1);
  await drain();
  expect(pcs.map((one) => one.config.iceTransportPolicy)).toEqual(["relay", undefined, "relay"]);
  rtc.update([{ id: "a", name: "a", relayOnly: true }, { id: "c", name: "c" }]);
  expect(pcs.length).toBe(3);
  rtc.update([{ id: "a", name: "a", relayOnly: true }, { id: "c", name: "c", relayOnly: true }]);
  expect(pc(1).connectionState).toBe("closed");
  expect(pc(3).config.iceTransportPolicy).toBe("relay");
});

test("two quick presses open one microphone", async () => {
  const { rtc, tracks } = setup("a");
  await Promise.all([rtc.toggleMic(), rtc.toggleMic()]);
  expect(tracks.map((track) => Boolean(track.stopped))).toEqual([false, true]);
  expect(rtc.muted()).toBe(false);
});

test("no connection is ever made with the browser's own P-256 certificate, retries and answers included", async () => {
  const { rtc, pcs, pc, receive } = setup("b");
  rtc.update([{ id: "a", name: "a" }, { id: "c", name: "c" }]);
  pc(1).fail();
  await receive("a", "offer", 1);
  await drain();
  expect(pcs.length).toBe(4);
  expect(pcs.map((made) => made.config.certificates)).toEqual(Array(4).fill([strong]));

  const without = setup("a", null);
  without.rtc.update([{ id: "b", name: "b" }]);
  without.rtc.update([{ id: "b", name: "b" }]);
  await without.rtc.toggleMic();
  await without.rtc.present();
  expect(without.pcs.length).toBe(0);
  expect(without.tracks).toEqual([]);
  expect(without.warnings).toHaveLength(3);
});

test("asks for RSA-3072 once per page, renews one about to run out, and has none when the browser refuses", async () => {
  mockGlobal("RTCPeerConnection", MockConnection);
  const make = MockConnection.generateCertificate;
  make.mockReset();
  make.mockResolvedValueOnce({ expires: Date.now() + 30 * 86_400_000 });
  const first = certificateModule();
  const [one, two] = await Promise.all([first.voiceCertificate(), first.voiceCertificate()]);
  expect(one).toBe(two);
  expect(await first.voiceCertificate()).toBe(one);
  expect(make).toHaveBeenCalledTimes(1);
  expect(make.mock.calls[0]?.[0]).toMatchObject({ name: "RSASSA-PKCS1-v1_5", modulusLength: 3072 });

  make.mockReset();
  make.mockResolvedValueOnce({ expires: Date.now() + 60_000 }).mockResolvedValueOnce({ expires: Date.now() + 30 * 86_400_000 });
  const ending = certificateModule();
  const old = await ending.voiceCertificate();
  expect(await ending.voiceCertificate()).not.toBe(old);

  make.mockReset();
  make.mockRejectedValue(new Error("not supported"));
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const refused = certificateModule();
  expect(await refused.voiceCertificate()).toBeNull();
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});

test("with the meeting's own encryption, nothing but voice is connected, and every slot is locked before it carries sound", async () => {
  MockConnection.offered = ["audio"];
  const locked: Array<{ readonly speaker: string; readonly carrying: unknown }> = [];
  const lock: VoiceLock = {
    protect: (slot, speaker) => { locked.push({ speaker, carrying: slot.sender.track }); },
    setKey: jest.fn(),
    close: jest.fn(),
  };
  // One person we call, one who calls us.
  const { rtc, pc, receive, tracks } = setup("b", strong, lock);
  rtc.update([{ id: "a", name: "a", voice: "voice-a" }, { id: "c", name: "c", voice: "voice-c" }]);
  await rtc.toggleMic();
  await receive("a", "offer", 0);
  await drain();
  expect(locked).toEqual([{ speaker: "voice-c", carrying: undefined }, { speaker: "voice-a", carrying: undefined }]);
  for (const n of [0, 1]) {
    expect(pc(n).media.map((slot) => slot.kind)).toEqual(["audio"]);
    expect(pc(n).media[0]?.sender.track).toBe(tracks[0]);
    expect(pc(n).channel).toBeUndefined();
  }
  const stranger = { close: jest.fn(), label: "room" };
  pc(0).ondatachannel?.({ channel: stranger as unknown as MockChannel });
  expect(stranger.close).toHaveBeenCalled();
  const video = slotOf("video");
  pc(0).ontrack?.({ track: { kind: "video" }, transceiver: video });
  expect(video.stop).toHaveBeenCalled();
  await rtc.present();
  expect(rtc.presenting()).toBe(false);

  expect(rtc.connected("a")).toBe(false);
  pc(0).connectionState = "connected";
  pc(0).onconnectionstatechange?.();
  expect(rtc.connected("a")).toBe(true);
  // Back with a new voice id: a new connection, locked to that id.
  rtc.update([{ id: "a", name: "a", voice: "voice-a2" }, { id: "c", name: "c", voice: "voice-c" }]);
  expect(pc(0).connectionState).toBe("closed");
  await receive("a", "offer", 0);
  expect(locked.at(-1)).toMatchObject({ speaker: "voice-a2" });
  rtc.close();
  expect(lock.close).toHaveBeenCalled();
  MockConnection.offered = ["audio", "video"];
});

test("a voice slot that can't be locked closes the connection instead of going without", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const lock: VoiceLock = { protect: () => { throw new Error("no transform"); }, setKey: jest.fn(), close: jest.fn() };
  const { rtc, pcs } = setup("a", strong, lock);
  rtc.update([{ id: "b", name: "b", voice: "voice-b" }, { id: "c", name: "c" }]);
  await rtc.toggleMic();
  await drain();
  // Nobody without a voice id gets a connection either.
  expect(pcs.length).toBeGreaterThan(0);
  for (const made of pcs) expect(made.connectionState).toBe("closed");
  warn.mockRestore();
});

describe("hearing voices from where people stand", () => {
  const lock = (seals = true): VoiceLock => ({
    protect: (slot) => { if (seals) Object.assign(slot.receiver, { transform: {} }); },
    setKey: jest.fn(),
    close: jest.fn(),
  });
  const people = ["b", "c"].map((id) => ({ id, name: id, voice: `voice-${id}` }));

  /** Two people whose voices have arrived. */
  function meeting(media: VoiceLock | "open" = lock()) {
    const made = setup("a", strong, media);
    AudioStub.all = [];
    AudioStub.allowed = true;
    mockGlobal("AudioContext", AudioStub);
    mockGlobal("MediaStream", class { constructor(readonly tracks: unknown[]) {} });
    Object.assign(document, { addEventListener: jest.fn(), removeEventListener: jest.fn() });
    const arrive = (index: number) => {
      const slot = made.pc(index).media[0];
      if (!slot) throw new Error("no slot");
      made.pc(index).ontrack?.({ track: { kind: "audio" }, transceiver: slot });
    };
    made.rtc.update(people);
    for (const sound of made.sounds) Object.assign(sound, { play: () => Promise.resolve() });
    arrive(0);
    arrive(1);
    return { ...made, arrive, muted: () => made.sounds.map((sound) => sound.muted) };
  }

  test("nothing is made or timed until it is chosen, and choosing full volume again puts all of it away", () => {
    const { rtc, muted } = meeting();
    const timers = jest.getTimerCount();
    rtc.placeVoices(null);
    expect(AudioStub.all).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(timers);
    const places: Record<string, { volume: number; balance: number }> = { b: { volume: 0.5, balance: -0.4 }, c: { volume: 1, balance: 0 } };
    const asked = jest.fn((id: string) => places[id] ?? { volume: 1, balance: 0 });
    rtc.placeVoices(asked);
    // Heard once, not twice: the element holds the voice for Chromium, muted.
    expect(muted()).toEqual([true, true]);
    const audio = AudioStub.at(0);
    expect(audio.voices).toHaveLength(2);
    expect(audio.heard(0).left).toBeGreaterThan(audio.heard(0).right);
    places.b = { volume: 0.5, balance: 0.7 };
    asked.mockClear();
    jest.advanceTimersByTime(1000);
    expect(asked).toHaveBeenCalledTimes(20);
    expect(audio.voices).toHaveLength(2);
    expect(audio.heard(0).left).toBeLessThan(audio.heard(0).right);
    expect(audio.voices[0]?.ears[0]?.gain.moves.length).toBe(1);
    rtc.placeVoices(null);
    expect(muted()).toEqual([false, false]);
    expect(audio.connected()).toBe(0);
    expect(audio.state).toBe("closed");
    expect(jest.getTimerCount()).toBe(timers);
  });

  test("a muted person stays muted, and everything of someone who leaves goes with them", () => {
    const { rtc, muted } = meeting();
    rtc.placeVoices(() => ({ volume: 1, balance: 0 }));
    const audio = AudioStub.at(0);
    expect(audio.connected()).toBe(8);
    rtc.silence("b", true);
    jest.advanceTimersByTime(500);
    expect(audio.connected()).toBe(4);
    expect(muted()).toEqual([true, true]);
    rtc.silence("b", false);
    expect(audio.connected()).toBe(8);
    rtc.update(people.slice(0, 1));
    expect(audio.connected()).toBe(4);
    rtc.close();
    expect(audio.connected()).toBe(0);
    expect(audio.state).toBe("closed");
    expect(jest.getTimerCount()).toBe(0);
  });

  test("while the browser holds sound back or takes it away, people are heard the ordinary way", () => {
    const { rtc, muted } = meeting();
    AudioStub.allowed = false;
    rtc.placeVoices(() => ({ volume: 0.3, balance: 0 }));
    expect(muted()).toEqual([false, false]);
    const audio = AudioStub.at(0);
    audio.become("running");
    expect(muted()).toEqual([true, true]);
    audio.become("interrupted");
    expect(muted()).toEqual([false, false]);
    expect(audio.connected()).toBe(0);
  });

  test("a browser that cannot create another context keeps ordinary playback and respects mute", () => {
    const { rtc, muted } = meeting();
    rtc.silence("b", true);
    const timers = jest.getTimerCount();
    mockGlobal("AudioContext", class {
      constructor() { throw new Error("audio context limit reached"); }
    });
    const place = jest.fn(() => ({ volume: 0.2, balance: 0.5 }));
    expect(() => rtc.placeVoices(place)).not.toThrow();
    expect(muted()).toEqual([true, false]);
    expect(jest.getTimerCount()).toBe(timers);
    expect(place).not.toHaveBeenCalled();
    mockGlobal("AudioContext", AudioStub);
    rtc.placeVoices(place);
    expect(muted()).toEqual([true, true]);
    expect(AudioStub.at(0).voices).toHaveLength(1);
  });

  test("a voice that can't be placed is heard the ordinary way", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const { rtc, muted } = meeting();
    const make = jest.spyOn(AudioStub.prototype, "createMediaStreamSource").mockImplementation(() => { throw new Error("different sample rates"); });
    rtc.placeVoices(() => ({ volume: 0.3, balance: 0 }));
    jest.advanceTimersByTime(500);
    expect(muted()).toEqual([false, false]);
    expect(warn).toHaveBeenCalledTimes(2);
    make.mockRestore();
    warn.mockRestore();
  });

  test("a voice that doesn't come through the meeting's own encryption never reaches Web Audio", () => {
    const unsealed = meeting(lock(false));
    unsealed.rtc.placeVoices(() => ({ volume: 1, balance: 0 }));
    jest.advanceTimersByTime(500);
    expect(AudioStub.at(0).voices).toHaveLength(0);
    unsealed.rtc.close();
    const open = meeting("open");
    open.rtc.placeVoices(() => ({ volume: 1, balance: 0 }));
    expect(AudioStub.all).toHaveLength(0);
  });
});

test("a recovered encrypted peer gets one automatic retry on a later network loss", () => {
  const lock: VoiceLock = { protect: jest.fn(), setKey: jest.fn(), close: jest.fn() };
  const { rtc, pc, pcs } = setup("a", strong, lock);
  rtc.update([{ id: "b", name: "b", voice: "voice-b" }]);
  pc(0).fail();
  pc(1).connectionState = "connected";
  pc(1).onconnectionstatechange?.();
  pc(1).fail();
  expect(pcs).toHaveLength(3);
  pc(2).fail();
  expect(rtc.state("b")).toBe("failed");
});

test("a rejected early network candidate cannot prevent a muted answer or hide a usable path", async () => {
  const lock: VoiceLock = { protect: jest.fn(), setKey: jest.fn(), close: jest.fn() };
  const { rtc, pc, receive, signals, tracks } = setup("b", strong, lock);
  rtc.update([{ id: "a", name: "a", voice: "voice-a" }]);
  jest.spyOn(pc(0), "addIceCandidate").mockRejectedValueOnce(new Error("private candidate details"));
  await receive("a", "ice", 0);
  await receive("a", "ice", 0);
  await receive("a", "offer", 0);
  expect(pc(0).candidates).toHaveLength(1);
  expect(signals.map(({ data }) => data.type)).toEqual(["answer", "ice"]);
  expect(tracks).toEqual([]);
  expect(rtc.muted()).toBe(true);
  pc(0).connectionState = "connected";
  pc(0).onconnectionstatechange?.();
  expect(rtc.connected("a")).toBe(true);
  expect(rtc.failure("a")).toBeNull();
});

test("voice failure distinguishes absent signaling from completed relay gathering without leaking network details", async () => {
  const lock: VoiceLock = { protect: jest.fn(), setKey: jest.fn(), close: jest.fn() };
  const { rtc, pc, receive, warnings } = setup("a", strong, lock);
  rtc.setIceServers([{ urls: "turns:private.test", username: "sensitive", credential: "secret" }]);
  rtc.update([{ id: "b", name: "b", voice: "voice-b" }]);
  await drain();
  jest.advanceTimersByTime(15_000);
  await drain();
  jest.advanceTimersByTime(45_000);
  expect(rtc.failure("b")).toBe("signaling");
  rtc.retry();
  await drain();
  await receive("b", "answer", 2);
  Object.assign(pc(2), { iceGatheringState: "complete" });
  pc(2).fail();
  expect(rtc.failure("b")).toBe("relay");
  rtc.retry();
  await drain();
  await receive("b", "answer", 3);
  Object.assign(pc(3), { iceGatheringState: "complete" });
  pc(3).onicecandidate?.({ candidate: { type: "relay", toJSON: () => ({ candidate: "relay" }) } });
  pc(3).fail();
  expect(rtc.failure("b")).toBe("network");
  expect(warnings.join(" ")).not.toMatch(/private|sensitive|secret/);
});
