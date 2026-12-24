/**
 * AES-256-GCM on every frame of meeting voice, over what the browser itself negotiates (docs/CRYPTOGRAPHY.md,
 * "Project meeting voice"). WebCrypto only. The meeting's server makes and hands out the keys, so this keeps voice
 * from relays and networks, not from that server.
 *
 * A frame on the wire: epoch (4 bytes), counter (8), then the ciphertext and its 16-byte tag.
 */
const HEADER = 12;
const TAG = 16;
/** Frames already on their way when the key changes still play for this long. */
export const OLD_EPOCH_MS = 5000;
/** How far behind the newest frame one may arrive, in counters. One counter serves up to seven listeners, so about three seconds. */
export const REPLAY_WINDOW = 1024;
const LAST_COUNTER = Number.MAX_SAFE_INTEGER;

interface Epoch {
  readonly material: Promise<CryptoKey>;
  /** One key per speaker, by the id the server gave their connection. */
  readonly keys: Map<string, Promise<CryptoKey>>;
  readonly heard: Map<string, Heard>;
  /** Set once a newer epoch replaces this one. */
  until: number;
}

/** The last frame seen in each slot of the window. */
interface Heard {
  newest: number;
  readonly slots: Float64Array;
}

const text = new TextEncoder();

/** One person's voice keys in one meeting. Make one per server-issued id and never reuse the id: the counter lives here. */
export class VoiceCipher {
  private readonly epochs = new Map<number, Epoch>();
  private epoch = 0;
  private counter = 0;

  constructor(private readonly self: string, private readonly now: () => number = Date.now) {}

  /** A new key for everyone still in the meeting. `key` is wiped. An older epoch than the current one is ignored. */
  setKey(epoch: number, key: Uint8Array<ArrayBuffer>): void {
    if (key.length !== 32 || !Number.isInteger(epoch) || epoch <= this.epoch || epoch > 0xffffffff) return;
    const material = crypto.subtle.importKey("raw", key, "HKDF", false, ["deriveKey"]);
    // The import takes its own copy before it returns.
    key.fill(0);
    material.catch(() => undefined);
    const until = this.now() + OLD_EPOCH_MS;
    for (const [number, old] of this.epochs) {
      if (old.until <= this.now()) this.epochs.delete(number);
      else old.until = Math.min(old.until, until);
    }
    this.epochs.set(epoch, { material, keys: new Map(), heard: new Map(), until: Infinity });
    this.epoch = epoch;
  }

  /** Null when there is no key yet: the frame must not be sent. */
  async seal(frame: ArrayBuffer): Promise<ArrayBuffer | null> {
    const number = this.epoch;
    const epoch = this.epochs.get(number);
    if (!epoch || this.counter >= LAST_COUNTER) return null;
    // Taken before anything waits, and never set back, so no two frames share a nonce.
    const counter = ++this.counter;
    const header = headerOf(number, counter);
    const key = await keyOf(epoch, number, this.self);
    const sealed = await crypto.subtle.encrypt(params(header, this.self), key, frame);
    const out = new Uint8Array(HEADER + sealed.byteLength);
    out.set(header);
    out.set(new Uint8Array(sealed), HEADER);
    return out.buffer;
  }

  /** Null for anything that isn't a fresh frame this speaker sealed with a key we still take: it must not be played. */
  async open(frame: ArrayBuffer, speaker: string): Promise<ArrayBuffer | null> {
    if (frame.byteLength < HEADER + TAG) return null;
    const header = new Uint8Array(frame, 0, HEADER);
    const view = new DataView(frame);
    const number = view.getUint32(0);
    const counter = view.getUint32(4) * 2 ** 32 + view.getUint32(8);
    const epoch = this.epochs.get(number);
    if (!epoch) return null;
    if (epoch.until <= this.now()) {
      this.epochs.delete(number);
      return null;
    }
    let heard = epoch.heard.get(speaker);
    if (!heard) epoch.heard.set(speaker, heard = { newest: 0, slots: new Float64Array(REPLAY_WINDOW) });
    if (!fresh(heard, counter)) return null;
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt(params(header, speaker), await keyOf(epoch, number, speaker), new Uint8Array(frame, HEADER));
    } catch {
      return null;
    }
    // Asked again: the same frame may have come twice while the first was being opened.
    if (!fresh(heard, counter)) return null;
    heard.newest = Math.max(heard.newest, counter);
    heard.slots[counter % REPLAY_WINDOW] = counter;
    return plain;
  }
}

function fresh(heard: Heard, counter: number): boolean {
  return counter > 0 && counter <= LAST_COUNTER && counter > heard.newest - REPLAY_WINDOW && heard.slots[counter % REPLAY_WINDOW] !== counter;
}

function headerOf(epoch: number, counter: number): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(HEADER);
  const view = new DataView(header.buffer);
  view.setUint32(0, epoch);
  view.setUint32(4, Math.floor(counter / 2 ** 32));
  view.setUint32(8, counter % 2 ** 32);
  return header;
}

/** The header is also the 96-bit nonce: a counter used once per key. Epoch, counter and speaker are all authenticated. */
function params(header: Uint8Array<ArrayBuffer>, speaker: string): AesGcmParams {
  const id = text.encode(speaker);
  const additionalData = new Uint8Array(HEADER + id.length);
  additionalData.set(header);
  additionalData.set(id, HEADER);
  return { name: "AES-GCM", iv: header, additionalData, tagLength: TAG * 8 };
}

function keyOf(epoch: Epoch, number: number, speaker: string): Promise<CryptoKey> {
  let key = epoch.keys.get(speaker);
  if (!key) {
    key = epoch.material.then((material) => crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-384", salt: new Uint8Array(0), info: text.encode(`mutinybim meeting voice 1\n${number}\n${speaker}`) },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ));
    key.catch(() => undefined);
    epoch.keys.set(speaker, key);
  }
  return key;
}
