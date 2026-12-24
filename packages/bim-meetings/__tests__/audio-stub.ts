class Param {
  value = 0;
  /** Where each move goes, piece by piece. */
  readonly moves: { readonly start: number; readonly points: { readonly value: number; readonly at: number }[] }[] = [];
  cancelScheduledValues() {}
  setValueAtTime(value: number) {
    this.moves.push({ start: value, points: [] });
  }
  linearRampToValueAtTime(value: number, at: number) {
    this.moves.at(-1)?.points.push({ value, at });
    this.value = value;
  }
}
class Node {
  connected = false;
  readonly gain = new Param();
  channelCount = 2;
  channelCountMode = "max";
  connect(next: unknown) {
    this.connected = true;
    return next;
  }
  disconnect() {
    this.connected = false;
  }
}

/** Web Audio, as far as a voice in a meeting uses it. */
export class AudioStub {
  static all: AudioStub[] = [];
  /** False: the browser wants the person to do something first. */
  static allowed = true;
  static at(index: number): AudioStub {
    const found = AudioStub.all[index];
    if (!found) throw new Error(`no audio ${index}`);
    return found;
  }
  state = "suspended";
  resumed = 0;
  currentTime = 0;
  readonly destination = {};
  onstatechange: (() => void) | null = null;
  readonly voices: { readonly stream: unknown; readonly source: Node; readonly ears: Node[]; readonly both: Node }[] = [];
  private readonly nodes: Node[] = [];
  constructor() {
    AudioStub.all.push(this);
  }
  private node() {
    const made = new Node();
    this.nodes.push(made);
    return made;
  }
  createMediaStreamSource(stream: unknown) {
    const [source, both] = [this.node(), this.node()];
    this.voices.push({ stream, source, ears: [], both });
    return source;
  }
  createGain() {
    const ear = this.node();
    this.latest().ears.push(ear);
    return ear;
  }
  createChannelMerger() {
    return this.latest().both;
  }
  private latest() {
    const voice = this.voices.at(-1);
    if (!voice) throw new Error("no voice yet");
    return voice;
  }
  /** What each ear of the voice at `index` ends up at. */
  heard(index: number) {
    const [left, right] = this.voices[index]?.ears ?? [];
    return { left: left?.gain.value ?? NaN, right: right?.gain.value ?? NaN };
  }
  connected() {
    return this.nodes.filter((node) => node.connected).length;
  }
  resume() {
    this.resumed++;
    if (AudioStub.allowed) this.become("running");
    return Promise.resolve();
  }
  become(state: string) {
    if (this.state === state) return;
    this.state = state;
    this.onstatechange?.();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
}
