import { earsOf, isWalkSoundAddress, WALK_SOUNDS, type Heard } from "@permitzip/bim-kernel";

/** A note: when it starts, how long it rings, its pitch, and what it bends to. */
interface Note {
  readonly at: number;
  readonly for: number;
  readonly hz: number;
  readonly to?: number;
  readonly wave: OscillatorType;
  readonly level: number;
}

const note = (at: number, length: number, hz: number, wave: OscillatorType = "sine", level = 0.3, to?: number): Note => ({ at, for: length, hz, wave, level, ...(to !== undefined ? { to } : {}) });

const NOTES: Readonly<Record<(typeof WALK_SOUNDS)[number], readonly Note[]>> = {
  chime: [note(0, 0.5, 880), note(0.16, 0.7, 1318.5)],
  bell: [note(0, 1.4, 1568, "sine", 0.35), note(0, 0.9, 3951, "sine", 0.12)],
  click: [note(0, 0.04, 1800, "square", 0.12)],
  buzzer: [note(0, 0.5, 120, "sawtooth", 0.2)],
  alarm: [0, 0.5, 1, 1.5].map((at) => note(at, 0.45, 620, "square", 0.12, 940)),
  cheer: [523.3, 659.3, 784, 1046.5].map((hz, i) => note(i * 0.11, 0.6, hz, "triangle", 0.25)),
  creak: [note(0, 0.35, 95, "sawtooth", 0.09, 150), note(0.3, 0.5, 150, "sawtooth", 0.09, 80)],
  thud: [note(0, 0.28, 110, "sine", 0.5, 38), note(0, 0.05, 240, "triangle", 0.2)],
  whoosh: [note(0, 0.4, 180, "triangle", 0.3, 1100), note(0.1, 0.45, 260, "sine", 0.25, 1500)],
  heartbeat: [0, 0.9, 1.8].flatMap((at) => [note(at, 0.12, 62, "sine", 0.55, 48), note(at + 0.22, 0.14, 54, "sine", 0.45, 42)]),
  music_box: [1318.5, 1568, 2093, 1568, 1760, 1396.9, 1174.7, 1318.5].map((hz, i) => note(i * 0.28, 0.6, hz, "sine", 0.16)),
};

/** How much of a sound's level a gentle play keeps, and how slowly it comes in. */
const GENTLE_LEVEL = 0.35;
const GENTLE_IN_SECONDS = 0.12;
/** Past this many at once a new sound isn't started. */
const MAX_AT_ONCE = 8;
/** A game's own sounds held at a time, and how big one may be. */
const MAX_FETCHED = 16;
const MAX_BYTES = 5_000_000;
const MAX_SECONDS = 30;
/** How quickly each ear follows the walker, and a change too small to hear. */
const FOLLOW_SECONDS = 0.03;
const SAME = 0.002;

/**
 * The sounds of one play. The built-in ones are made here; one at an address
 * is fetched the first time it is needed, with no sign-in, no page address
 * and no redirect, and only ever decoded as sound. Silent where the page has
 * no audio.
 */
export class WalkSounds {
  private context: AudioContext | null = null;
  private readonly fetched = new Map<string, Promise<AudioBuffer | null>>();
  private readonly stop = new AbortController();
  private playing = 0;
  /** What is playing at a place, by the node its sound goes into, until it ends. */
  private readonly places = new Map<AudioNode, { readonly ears: readonly GainNode[]; readonly hears: () => Heard; told: Heard; until: number }>();

  /** `gentle`: quieter, and nothing starts all at once. */
  constructor(private readonly gentle = false) {}

  /** `hears` says how it reaches the walker from its place now. Null: it has none, and plays as it is. */
  play(sound: string, hears: (() => Heard) | null): void {
    if ((hears && hears().volume <= 0.01) || this.playing >= MAX_AT_ONCE || typeof AudioContext === "undefined" || this.stop.signal.aborted) return;
    const context = (this.context ??= new AudioContext());
    // A page may keep sound off until someone clicks; starting a game is a click.
    void context.resume().catch(() => {});
    if (Object.hasOwn(NOTES, sound)) {
      const out = hears ? this.placed(context, hears) : context.destination;
      for (const n of NOTES[sound as keyof typeof NOTES]) this.ring(context, n, out);
      return;
    }
    if (!isWalkSoundAddress(sound)) return;
    void this.fetch(context, sound).then((buffer) => {
      if (!buffer || this.stop.signal.aborted || this.playing >= MAX_AT_ONCE) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      this.start(context, source, context.currentTime, Math.min(buffer.duration, MAX_SECONDS), 0.6, hears ? this.placed(context, hears) : context.destination);
    });
  }

  /** The walker moved or turned: what still plays at a place is heard from where they are now. */
  follow(): void {
    const now = this.context?.currentTime ?? 0;
    for (const [out, place] of this.places) {
      if (now > place.until) {
        this.places.delete(out);
        continue;
      }
      const heard = place.hears();
      if (Math.abs(heard.volume - place.told.volume) < SAME && Math.abs(heard.balance - place.told.balance) < SAME) continue;
      place.told = heard;
      const { left, right } = earsOf(heard);
      [left, right].forEach((level, side) => place.ears[side]?.gain.setTargetAtTime(level, now, FOLLOW_SECONDS));
    }
  }

  dispose(): void {
    this.stop.abort();
    this.fetched.clear();
    this.places.clear();
    void this.context?.close().catch(() => {});
    this.context = null;
  }

  private ring(context: AudioContext, n: Note, out: AudioNode): void {
    const from = context.currentTime + n.at;
    const source = context.createOscillator();
    source.type = n.wave;
    source.frequency.setValueAtTime(n.hz, from);
    if (n.to !== undefined) source.frequency.linearRampToValueAtTime(n.to, from + n.for);
    this.start(context, source, from, n.for, n.level, out);
  }

  private start(context: AudioContext, source: AudioScheduledSourceNode, from: number, seconds: number, level: number, out: AudioNode): void {
    const gain = context.createGain();
    const loud = this.gentle ? level * GENTLE_LEVEL : level;
    gain.gain.setValueAtTime(this.gentle ? 0 : loud, from);
    if (this.gentle) gain.gain.linearRampToValueAtTime(loud, from + Math.min(GENTLE_IN_SECONDS, seconds * 0.5));
    gain.gain.setValueAtTime(loud, from + seconds * 0.7);
    gain.gain.linearRampToValueAtTime(0, from + seconds);
    source.connect(gain).connect(out);
    const place = this.places.get(out);
    if (place) place.until = Math.max(place.until, from + seconds);
    this.playing++;
    source.onended = () => { this.playing--; };
    source.start(from);
    source.stop(from + seconds);
  }

  /** Sound sent here comes from its place: made one channel, then as loud in each ear as it is heard there. */
  private placed(context: AudioContext, hears: () => Heard): AudioNode {
    const told = hears();
    const { left, right } = earsOf(told);
    const all = context.createGain();
    all.channelCount = 1;
    all.channelCountMode = "explicit";
    const both = context.createChannelMerger(2);
    const ears = [left, right].map((level, side) => {
      const ear = context.createGain();
      ear.gain.value = level;
      all.connect(ear).connect(both, 0, side);
      return ear;
    });
    both.connect(context.destination);
    this.places.set(all, { ears, hears, told, until: 0 });
    return all;
  }

  private fetch(context: AudioContext, address: string): Promise<AudioBuffer | null> {
    let sound = this.fetched.get(address);
    if (!sound) {
      if (this.fetched.size >= MAX_FETCHED) return Promise.resolve(null);
      sound = this.read(context, address).catch(() => null);
      this.fetched.set(address, sound);
    }
    return sound;
  }

  private async read(context: AudioContext, address: string): Promise<AudioBuffer | null> {
    const answer = await fetch(address, { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: this.stop.signal });
    if (!answer.ok || !answer.body) return null;
    const chunks: BlobPart[] = [];
    let size = 0;
    const reader = answer.body.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      size += next.value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(next.value);
    }
    return context.decodeAudioData(await new Blob(chunks).arrayBuffer());
  }
}
