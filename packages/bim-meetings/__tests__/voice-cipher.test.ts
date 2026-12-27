/** @jest-environment node */
import { OLD_EPOCH_MS, REPLAY_WINDOW, VoiceCipher } from "../src/voice-cipher";

const key = (fill: number) => new Uint8Array(32).fill(fill);
const sound = (text: string) => new TextEncoder().encode(text).buffer;
const heard = (frame: ArrayBuffer | null) => (frame ? new TextDecoder().decode(frame) : null);

function two(fill = 7) {
  let now = 1000;
  const [avery, blake] = [new VoiceCipher("voice-avery", () => now), new VoiceCipher("voice-blake", () => now)];
  avery.setKey(1, key(fill));
  blake.setKey(1, key(fill));
  return { avery, blake, later: (ms: number) => { now += ms; } };
}
async function sealed(from: VoiceCipher, text: string): Promise<ArrayBuffer> {
  const frame = await from.seal(sound(text));
  if (!frame) throw new Error("nothing sealed");
  return frame;
}
const changed = (frame: ArrayBuffer, at: number) => {
  const copy = new Uint8Array(frame.slice(0));
  copy[at] = (copy[at] ?? 0) ^ 1;
  return copy.buffer;
};

test("both people hear each other, and the sound isn't on the wire", async () => {
  const { avery, blake } = two();
  const frame = await sealed(avery, "mind the beam");
  expect(new TextDecoder().decode(frame)).not.toContain("beam");
  expect(frame.byteLength).toBe("mind the beam".length + 28);
  expect(heard(await blake.open(frame, "voice-avery"))).toBe("mind the beam");
  expect(heard(await avery.open(await sealed(blake, "which one"), "voice-blake"))).toBe("which one");
});

test("no key means no sound, in or out", async () => {
  const { avery } = two();
  const early = new VoiceCipher("voice-casey");
  expect(await early.seal(sound("hello"))).toBeNull();
  expect(await early.open(await sealed(avery, "hello"), "voice-avery")).toBeNull();
  // Sound as the browser made it, from a page without the lock.
  expect(await avery.open(sound("plain sound that was never sealed by anybody"), "voice-blake")).toBeNull();
  expect(await avery.open(sound("tiny"), "voice-blake")).toBeNull();
});

test("a wrong key, another speaker's name and any changed byte are refused", async () => {
  const { avery, blake } = two();
  const frame = await sealed(avery, "mind the beam");
  expect(await two(8).blake.open(frame, "voice-avery")).toBeNull();
  expect(await blake.open(frame, "voice-casey")).toBeNull();
  // Epoch, both ends of the counter, the sound and the tag.
  for (const at of [3, 4, 11, 12, frame.byteLength - 1]) expect(await blake.open(changed(frame, at), "voice-avery")).toBeNull();
  expect(heard(await blake.open(frame, "voice-avery"))).toBe("mind the beam");
});

test("a frame plays once, late ones still play inside the window, and older ones don't", async () => {
  const { avery, blake } = two();
  const [first, second, third] = [await sealed(avery, "1"), await sealed(avery, "2"), await sealed(avery, "3")];
  expect(heard(await blake.open(third, "voice-avery"))).toBe("3");
  expect(heard(await blake.open(second, "voice-avery"))).toBe("2");
  expect(await blake.open(second, "voice-avery")).toBeNull();
  expect(await blake.open(third, "voice-avery")).toBeNull();
  const fourth = await sealed(avery, "4");
  const twice = await Promise.all([blake.open(fourth, "voice-avery"), blake.open(fourth.slice(0), "voice-avery")]);
  expect(twice.map(heard).sort()).toEqual(["4", null].sort());
  for (let i = 0; i < REPLAY_WINDOW - 1; i++) await avery.seal(sound("to somebody else"));
  await blake.open(await sealed(avery, "newest"), "voice-avery");
  expect(await blake.open(first, "voice-avery")).toBeNull();
});

test("someone who left can't hear what follows, and the old key ends after a short, fixed time", async () => {
  const { avery, blake, later } = two();
  const casey = new VoiceCipher("voice-casey", () => 1000);
  casey.setKey(1, key(7));
  const inFlight = await sealed(avery, "bye Casey");
  const afterwards = await sealed(avery, "too late");
  avery.setKey(2, key(9));
  blake.setKey(2, key(9));
  const secret = await sealed(avery, "about the budget");
  expect(await casey.open(secret, "voice-avery")).toBeNull();
  expect(heard(await blake.open(secret, "voice-avery"))).toBe("about the budget");
  expect(heard(await blake.open(inFlight, "voice-avery"))).toBe("bye Casey");
  later(OLD_EPOCH_MS);
  expect(await blake.open(afterwards, "voice-avery")).toBeNull();
  expect(await blake.open(await sealed(casey, "still here"), "voice-casey")).toBeNull();
});

test("no nonce is ever used twice: not across keys, not after a rejoin, and an old key can't be put back", async () => {
  const { avery, blake } = two();
  const nonce = (frame: ArrayBuffer) => Buffer.from(frame, 0, 12).toString("hex");
  const frames = await Promise.all(Array.from({ length: 50 }, () => sealed(avery, "same")));
  avery.setKey(2, key(9));
  frames.push(await sealed(avery, "same"));
  avery.setKey(1, key(7));
  avery.setKey(2, key(7));
  frames.push(await sealed(avery, "same"));
  expect(new Set(frames.map(nonce)).size).toBe(52);
  expect(new DataView(frames.at(-1) as ArrayBuffer).getUint32(0)).toBe(2);

  // Back under a new id: the counter starts over, so the key has to be another one.
  const back = new VoiceCipher("voice-avery-2");
  back.setKey(1, key(7));
  const again = await sealed(back, "same");
  expect(nonce(again)).toBe(nonce(frames[0] as ArrayBuffer));
  expect(Buffer.from(again).equals(Buffer.from(frames[0] as ArrayBuffer))).toBe(false);
  expect(heard(await blake.open(again, "voice-avery-2"))).toBe("same");
  expect(await blake.open(again, "voice-avery")).toBeNull();
});

test("takes only a full 256-bit key, and wipes the copy it was given", async () => {
  const cipher = new VoiceCipher("voice-avery");
  cipher.setKey(1, new Uint8Array(16).fill(1));
  expect(await cipher.seal(sound("x"))).toBeNull();
  const given = key(5);
  cipher.setKey(1, given);
  expect([...given]).toEqual(Array(32).fill(0));
  expect(await cipher.seal(sound("x"))).not.toBeNull();
});
