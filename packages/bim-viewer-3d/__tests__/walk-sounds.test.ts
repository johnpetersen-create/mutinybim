/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { WALK_SOUNDS } from "@permitzip/bim-kernel";
import { WalkSounds } from "../src/walk-sounds";

/** As much of the browser's sound as a play touches. */
class FakeAudio {
  static started: string[] = [];
  readonly currentTime = 0;
  readonly destination = {};
  resume = () => Promise.resolve();
  close = () => Promise.resolve();
  private readonly param = () => ({ setValueAtTime() {}, linearRampToValueAtTime() {} });
  private source(kind: string) {
    return { frequency: this.param(), type: "", buffer: null, onended: null, connect: (to: unknown) => to, start: () => { FakeAudio.started.push(kind); }, stop() {} };
  }
  createGain = () => ({ gain: this.param(), connect: (to: unknown) => to });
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
      sounds.play(name, 0);
      expect(FakeAudio.started).toEqual([]);
      sounds.play(name, 1);
      expect(FakeAudio.started.length).toBeGreaterThan(0);
      sounds.dispose();
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it("fetches one from a public https address once, without sign-in or redirect, and never from anywhere else", async () => {
    const fetched = answer(10);
    globalThis.fetch = fetched as unknown as typeof fetch;
    const sounds = new WalkSounds();
    for (const no of ["http://example.com/a.mp3", "https://localhost/a.mp3", "javascript:alert(1)", "constructor"]) sounds.play(no, 1);
    expect(fetched).not.toHaveBeenCalled();
    sounds.play("https://example.com/a.mp3", 1);
    sounds.play("https://example.com/a.mp3", 1);
    await settled(() => FakeAudio.started.length === 2);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched).toHaveBeenCalledWith("https://example.com/a.mp3", expect.objectContaining({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" }));
    expect(FakeAudio.started).toEqual(["fetched", "fetched"]);
    sounds.dispose();
    sounds.play("bell", 1);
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
    sounds.play("https://example.com/huge.mp3", 1);
    await settled(() => given[0]?.bodyUsed === true);
    sounds.play("https://example.com/most.mp3", 1);
    await settled(() => FakeAudio.started.length > 0);
    await settled(() => FakeAudio.started.length > 1);
    expect(given).toHaveLength(2);
    expect(FakeAudio.started).toEqual(["fetched"]);
    sounds.dispose();
  });
});
