/** @jest-environment jsdom */
import { IN_FULL, voiceStage } from "../src/voice-stage";
import { AudioStub } from "./audio-stub";

beforeEach(() => { AudioStub.all = []; Object.assign(globalThis, { AudioContext: AudioStub }); });
afterEach(() => { Reflect.deleteProperty(globalThis, "AudioContext"); });

const voice = {} as MediaStream;

test("full volume from the middle is as loud as without it, and the ear on their side hears a voice at its volume", () => {
  const stage = voiceStage(jest.fn());
  const placed = stage?.add(voice, IN_FULL);
  const audio = AudioStub.at(0);
  expect(audio.heard(0)).toEqual({ left: expect.closeTo(1), right: 1 });
  for (const balance of [-0.8, -0.3, 0.5]) {
    placed?.move({ volume: 0.6, balance });
    const { left, right } = audio.heard(0);
    expect(Math.max(left, right)).toBeCloseTo(0.6);
    expect(Math.sign(right - left)).toBe(Math.sign(balance));
  }
  // Two channels in, left as they are, would each keep to their own ear.
  expect(audio.voices[0]?.ears.map(({ channelCount, channelCountMode }) => [channelCount, channelCountMode])).toEqual([[1, "explicit"], [1, "explicit"]]);
});

test("does nothing for someone standing still", () => {
  const stage = voiceStage(jest.fn());
  const placed = stage?.add(voice, { volume: 1, balance: 0 });
  placed?.move({ volume: 1, balance: 0 });
  placed?.move({ volume: 1, balance: 0.001 });
  const moves = () => AudioStub.at(0).voices[0]?.ears.map((ear) => ear.gain.moves.length);
  expect(moves()).toEqual([0, 0]);
  placed?.move({ volume: 0.5, balance: 0.4 });
  expect(moves()).toEqual([1, 1]);
});

test("a voice keeps its volume while the listener turns right round, and a new move sets off from where the last had got to", () => {
  const stage = voiceStage(jest.fn());
  const placed = stage?.add(voice, { volume: 0.6, balance: 0.8 });
  const audio = AudioStub.at(0);
  const [left, right] = audio.voices[0]?.ears ?? [];
  if (!left || !right) throw new Error("no voice");
  placed?.move({ volume: 0.6, balance: -0.5 });
  const [there] = left.gain.moves;
  expect(there?.points.length).toBeGreaterThan(4);
  // It crosses the middle on the way, where both ears hear it in full.
  for (const [i, point] of (there?.points ?? []).entries()) expect(Math.max(point.value, right.gain.moves[0]?.points[i]?.value ?? NaN)).toBeCloseTo(0.6);
  expect(there?.points.some(({ value }, i) => Math.abs(value - (right.gain.moves[0]?.points[i]?.value ?? NaN)) < 0.001)).toBe(true);
  // Halfway there they turn back.
  audio.currentTime = (there?.points.at(-1)?.at ?? NaN) / 2;
  placed?.move({ volume: 0.6, balance: 0.8 });
  expect(right.gain.moves[1]?.start).toBeCloseTo(0.6);
  expect(left.gain.moves[1]?.start).toBeCloseTo(0.6 * Math.tan((0.85 * Math.PI) / 4));
});

test("waits for the person when the browser holds sound back, and lets go of everything", () => {
  AudioStub.allowed = false;
  const changed = jest.fn();
  const stage = voiceStage(changed);
  const audio = AudioStub.at(0);
  expect(stage?.playing()).toBe(false);
  AudioStub.allowed = true;
  document.dispatchEvent(new Event("pointerdown"));
  expect(stage?.playing()).toBe(true);
  expect(changed).toHaveBeenCalledTimes(1);
  stage?.add(voice, IN_FULL).close();
  expect(audio.connected()).toBe(0);
  stage?.close();
  expect(audio.state).toBe("closed");
  audio.resumed = 0;
  document.dispatchEvent(new Event("pointerdown"));
  expect(audio.resumed).toBe(0);
  expect(changed).toHaveBeenCalledTimes(1);
});

test("a browser without Web Audio has no stage", () => {
  Reflect.deleteProperty(globalThis, "AudioContext");
  expect(voiceStage(jest.fn())).toBeNull();
});
