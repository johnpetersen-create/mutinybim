/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { WALK_SOUNDS } from "@permitzip/bim-kernel";
import { WalkSounds } from "../src/walk-sounds";

/** As much of the browser's sound as a play touches. */
class FakeAudio {
  static started: string[] = [];
  /** What each sound's level was set to at once, and what it was let rise to. */
  static levels: { readonly at: number[]; readonly rises: number[] } = { at: [], rises: [] };
  /** Every gain made, and the splitting into ears. */
  static gains: { gain: { value: number }; channelCount?: number }[] = [];
  static placed = 0;
  /** The sound's own clock. */
  static now = 0;
  /** Where each ear was told to go. */
  static told: number[] = [];
  get currentTime() { return FakeAudio.now; }
  readonly destination = {};
  resume = () => Promise.resolve();
  close = () => Promise.resolve();
  private readonly param = () => ({ setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime: (v: number) => { FakeAudio.told.push(v); } });
  private source(kind: string) {
    return { frequency: this.param(), type: "", buffer: null, onended: null, connect: (to: unknown) => to, start: () => { FakeAudio.started.push(kind); }, stop() {} };
  }
  createGain = () => {
    const made = { gain: { ...this.param(), setValueAtTime: (v: number) => { FakeAudio.levels.at.push(v); }, linearRampToValueAtTime: (v: number) => { FakeAudio.levels.rises.push(v); }, value: 1 }, connect: (to: unknown) => to };
    FakeAudio.gains.push(made);
    return made;
  };
  createChannelMerger = () => { FakeAudio.placed++; return { connect: (to: unknown) => to }; };
  createOscillator = () => this.source("made");
  createBufferSource = () => this.source("fetched");
  decodeAudioData = () => Promise.resolve({ duration: 1 });
}

/** Give what is under way up to a second to finish. */
async function settled(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((next) => setTimeout(next, 10));
}
const answer = (bytes: number) => jest.fn(() => Promise.resolve(new Response(new Uint8Array(bytes))));

describe("a walk game's sounds", () => {
  const before = { audio: Reflect.get(globalThis, "AudioContext") as unknown, fetch: globalThis.fetch };
  beforeEach(() => {
    FakeAudio.started = [];
    FakeAudio.levels = { at: [], rises: [] };
    FakeAudio.gains = [];
    FakeAudio.placed = 0;
    FakeAudio.now = 0;
    FakeAudio.told = [];
    Reflect.set(globalThis, "AudioContext", FakeAudio);
  });
  afterEach(() => {
    Reflect.set(globalThis, "AudioContext", before.audio);
    globalThis.fetch = before.fetch;
  });

  it("makes every built-in one itself, and none too far off to hear", () => {
    const fetched = answer(10);
    globalThis.fetch = fetched as unknown as typeof fetch;
    for (const name of WALK_SOUNDS) {
      const sounds = new WalkSounds();
      FakeAudio.started = [];
      sounds.play(name, () => ({ volume: 0.005, balance: 0.4 }));
      expect(FakeAudio.started).toEqual([]);
      sounds.play(name, null);
      expect(FakeAudio.started.length).toBeGreaterThan(0);
      sounds.dispose();
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it("plays one at a place as loud in each ear as it is heard there, from one channel, and one with no place as it is", () => {
    const sounds = new WalkSounds();
    sounds.play("click", () => ({ volume: 0.7, balance: 0.5 }));
    expect(FakeAudio.placed).toBe(1);
    expect(FakeAudio.gains.map(({ gain, channelCount }) => [gain.value, channelCount])).toEqual([[1, 1], [expect.closeTo(0.29), undefined], [0.7, undefined], [1, undefined]]);
    sounds.play("click", null);
    expect(FakeAudio.placed).toBe(1);
    sounds.dispose();
  });

  it("goes on being heard from where the walker is while it plays, and then lets go", async () => {
    globalThis.fetch = answer(10) as unknown as typeof fetch;
    let here = { volume: 1, balance: 0 };
    const hears = jest.fn(() => here);
    const sounds = new WalkSounds();
    sounds.play("https://example.com/a.mp3", hears);
    await settled(() => FakeAudio.started.length === 1);
    sounds.follow();
    expect(FakeAudio.told).toEqual([]);
    // They walk away from it, with it on their right.
    here = { volume: 0.2, balance: 1 };
    sounds.follow();
    sounds.follow();
    expect(FakeAudio.told).toEqual([0, 0.2]);
    // It lasts one second. After that nobody asks how it is heard.
    FakeAudio.now = 1.1;
    here = { volume: 1, balance: 0 };
    sounds.follow();
    hears.mockClear();
    sounds.follow();
    expect(FakeAudio.told).toHaveLength(2);
    expect(hears).not.toHaveBeenCalled();
    sounds.dispose();
  });

  it("fetches one from a public https address once, without sign-in or redirect, and never from anywhere else", async () => {
    const fetched = answer(10);
    globalThis.fetch = fetched as unknown as typeof fetch;
    const sounds = new WalkSounds();
    for (const no of ["http://example.com/a.mp3", "https://localhost/a.mp3", "javascript:alert(1)", "constructor"]) sounds.play(no, null);
    expect(fetched).not.toHaveBeenCalled();
    sounds.play("https://example.com/a.mp3", null);
    sounds.play("https://example.com/a.mp3", null);
    await settled(() => FakeAudio.started.length === 2);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched).toHaveBeenCalledWith("https://example.com/a.mp3", expect.objectContaining({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" }));
    expect(FakeAudio.started).toEqual(["fetched", "fetched"]);
    sounds.dispose();
    sounds.play("bell", null);
    expect(FakeAudio.started).toHaveLength(2);
  });

  it("stays quiet for one that is too big, and still plays the next", async () => {
    const sizes: Readonly<Record<string, number>> = { "https://example.com/huge.mp3": 5_000_001, "https://example.com/most.mp3": 5_000_000 };
    const given: Response[] = [];
    globalThis.fetch = ((address: string) => {
      const response = new Response(new Uint8Array(sizes[address] ?? 0));
      given.push(response);
      return Promise.resolve(response);
    }) as unknown as typeof fetch;
    const sounds = new WalkSounds();
    sounds.play("https://example.com/huge.mp3", null);
    await settled(() => given[0]?.bodyUsed === true);
    sounds.play("https://example.com/most.mp3", null);
    await settled(() => FakeAudio.started.length > 0);
    await settled(() => FakeAudio.started.length > 1);
    expect(given).toHaveLength(2);
    expect(FakeAudio.started).toEqual(["fetched"]);
    sounds.dispose();
  });

  it("starts every sound from silence and keeps it soft in a gentle play", () => {
    const loudest = (gentle: boolean) => {
      FakeAudio.levels = { at: [], rises: [] };
      const sounds = new WalkSounds(gentle);
      sounds.play("thud", null);
      sounds.dispose();
      return { first: FakeAudio.levels.at[0], most: Math.max(...FakeAudio.levels.at) };
    };
    const [ordinary, gentle] = [loudest(false), loudest(true)];
    expect(ordinary.first).toBeGreaterThan(0.4);
    expect(gentle.first).toBe(0);
    expect(gentle.most).toBeLessThan(ordinary.most * 0.4);
  });
});
