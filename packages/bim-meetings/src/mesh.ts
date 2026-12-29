import type { MeetingSignal } from "@permitzip/bim-sync/meetings";
import { voiceStage, type VoicePlace, type VoiceStage } from "./voice-stage";
import type { VoiceLock } from "./voice-lock";

/** Someone else in the meeting. */
export interface MeshPerson {
  readonly id: string;
  readonly name: string;
  /** The id the server gave their voice (`VoiceLock`). A new one means they came back, so the connection starts over. */
  readonly voice?: string;
  /** Only through the relay, so neither browser learns the other's address. Nothing connects where there is no relay. */
  readonly relayOnly?: boolean;
}

/** A direct message between two browsers. Everything in it came from the other person's page. */
interface DirectMessage {
  readonly chat?: unknown;
  readonly screen?: unknown;
  readonly want?: unknown;
  readonly pose?: unknown;
  readonly stage?: unknown;
}

export interface MeshCallbacks {
  /** Carry a connection note to one person, by whatever way this meeting has (a socket, or a server that is polled). */
  signal(note: { readonly to: string; readonly data: MeetingSignal }): void;
  /** Something about the connections or this person's microphone changed. */
  state(): void;
  /** A screen to show, or null to take it away. The id is your own for your own screen. */
  screen?(id: string, stream: MediaStream | null, name?: string): void;
  warn(message: string): void;
  /** The browser won't play sound until the person clicks something. Then call `listen`. */
  blocked(): void;
  chat?(name: string, text: string): void;
  pose?(id: string, pose: unknown, stage: unknown): void;
  want?(id: string, file: string, connection: RTCPeerConnection): void;
  file?(id: string, channel: RTCDataChannel): void;
}

interface Link extends MeshPerson {
  readonly pc: RTCPeerConnection;
  readonly generation: number;
  retried: boolean;
  audio: RTCRtpTransceiver | null;
  video: RTCRtpTransceiver | null;
  readonly sound: HTMLAudioElement;
  /** Their voice, once it is known to come through our own encryption. Only this may be placed. */
  opened: MediaStream | null;
  /** Set while they are heard from where they stand instead of from `sound`. */
  placed: ReturnType<VoiceStage["add"]> | null;
  readonly candidates: RTCIceCandidateInit[];
  channel: RTCDataChannel | null;
  stream: MediaStream | null;
  publish(description: RTCSessionDescriptionInit): void;
  watchdog?: ReturnType<typeof setInterval>;
  published?: boolean;
  failed?: boolean;
  lockError?: boolean;
  readonly requestedRelay: boolean;
  gatheredRelay?: boolean;
  waiting?: boolean;
  presenting?: boolean;
  negotiating?: boolean;
  /** The slot our own encryption is on. */
  locked?: RTCRtpTransceiver;
}

/** How long the other page has to answer. */
const FIRST_TRY_SECONDS = 15;
const SECOND_TRY_SECONDS = 45;

/** How often people are placed again. Steps between are eased, so nobody hears them. */
const PLACE_EVERY_MS = 100;

const NO_VOICE = "This browser can't make a secure voice connection. Update it, or use your call for audio.";

export type Mesh = ReturnType<typeof connections>;
export type VoiceFailure = "encryption" | "signaling" | "negotiation" | "relay" | "network";

// Discovery (STUN) cannot carry a relay-only connection.
export function hasTurn(servers: RTCIceServer[]): boolean {
  return servers.some(({ urls }) => [urls].flat().some((url) => /^turns?:/i.test(url)));
}

// A rejected network path must not abort an answer or prevent trying the next one.
async function tryCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit) {
  try {
    await pc.addIceCandidate(candidate);
  } catch {
    // ICE decides whether any of the other paths worked. Errors can contain private addresses.
  }
}

/**
 * Voice, straight from each browser to every other one.
 *
 * `media` says what else, and there is no default on purpose:
 * - A `VoiceLock`: voice only, with the meeting's own encryption on every frame. No screens, no direct messages.
 * - `"open"`: voice, one shared screen and small messages, protected only by the browser's own encryption.
 *
 * One offerer per pair. Pre-negotiate every media slot so muting and presenting
 * never restart the game or require renegotiation.
 *
 * `certificate` is `voiceCertificate()`. With null there are no connections at all, because the browser's own
 * default certificate isn't one we allow.
 */
export function connections(self: string, callbacks: MeshCallbacks, certificate: RTCCertificate | null, media: VoiceLock | "open", iceServers: RTCIceServer[] = []) {
  const lock = media === "open" ? null : media;
  const peers = new Map<string, Link>();
  // A participant can disappear from presence before their ticket expires.
  // Never recycle the same negotiation ID if that participant comes back.
  const absent = new Map<string, { readonly generation: number; readonly voice?: string; readonly until: number }>();
  const silenced = new Set<string>();
  let mic: MediaStreamTrack | null = null;
  let display: MediaStreamTrack | null = null;
  let placeOf: ((id: string) => VoicePlace) | null = null;
  let stage: VoiceStage | null = null;
  let placing: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let warned = false;
  // A function, so code after an await reads what is true by then.
  const over = () => closed;
  const current = (link: Link) => !closed && peers.get(link.id) === link;
  const ready = (link: Link) =>
    !link.failed && !link.waiting && (lock ? link.pc.connectionState === "connected"
      : link.pc.connectionState !== "disconnected" && link.channel?.readyState === "open");

  /**
   * Seconds are counted one by one, so a page too busy to answer loses no time by it: it wakes to one second gone.
   * The second attempt waits longer before anyone is told, because the other page may be opening a large building.
   * A connection the network refuses fails at once either way.
   */
  function watch(link: Link) {
    clearInterval(link.watchdog);
    let left = link.retried ? SECOND_TRY_SECONDS : FIRST_TRY_SECONDS;
    link.watchdog = setInterval(() => {
      left -= 1;
      if (left > 0) return;
      clearInterval(link.watchdog);
      link.waiting = false;
      fail(link);
    }, 1000);
  }

  // The lower ID always starts the next attempt. A simultaneous retry request
  // carries the previous generation and will be ignored once we move on.
  function retry(link: Link) {
    if (!current(link) || link.waiting) return;
    if (self < link.id) {
      drop(link.id);
      add(link, link.generation + 1);
    } else {
      link.retried = true;
      link.waiting = true;
      link.failed = false;
      watch(link);
      callbacks.signal({ to: link.id, data: { type: "retry", generation: link.generation } });
    }
    callbacks.state();
  }

  function fail(link: Link) {
    if (!current(link) || link.waiting || link.failed) return;
    if (!link.retried) return retry(link);
    clearInterval(link.watchdog);
    link.failed = true;
    callbacks.warn("Voice could not connect to " + link.name + (lock ? "." : ". Retry or use your call for audio."));
    callbacks.state();
  }

  function reached(link: Link) {
    // A later network handoff is a new failure, even after an earlier successful retry.
    link.retried = false;
    clearInterval(link.watchdog);
    link.failed = false;
    link.waiting = false;
    callbacks.state();
  }

  function attach(link: Link, channel: RTCDataChannel) {
    link.channel = channel;
    channel.onclose = () => fail(link);
    channel.onopen = () => {
      if (!current(link)) return;
      reached(link);
      if (display) channel.send(JSON.stringify({ screen: true }));
    };
    channel.onmessage = (e: MessageEvent<unknown>) => {
      if (!current(link) || typeof e.data !== "string" || e.data.length > 1024) return;
      const msg = directMessage(e.data);
      if (!msg) return;
      if (typeof msg.chat === "string") callbacks.chat?.(link.name, msg.chat.slice(0, 300));
      if (typeof msg.screen === "boolean") {
        link.presenting = msg.screen;
        callbacks.screen?.(link.id, msg.screen ? link.stream : null, link.name);
      }
      if (msg.want && typeof msg.want === "string") callbacks.want?.(link.id, msg.want, link.pc);
      if (msg.pose) callbacks.pose?.(link.id, msg.pose, msg.stage);
    };
  }

  async function offer(link: Link) {
    if (mic) await link.audio?.sender.replaceTrack(mic);
    if (display) await link.video?.sender.replaceTrack(display);
    if (!current(link)) return;
    const description = await link.pc.createOffer();
    if (!current(link)) return;
    await link.pc.setLocalDescription(description);
    link.publish(description);
  }

  function add({ id, name, voice, relayOnly }: MeshPerson, generation = 0): Link | undefined {
    if (!certificate || (lock && !voice)) return;
    const pc = new RTCPeerConnection({ iceServers, certificates: [certificate], ...(relayOnly ? { iceTransportPolicy: "relay" as const } : {}) });
    const audio = self < id ? pc.addTransceiver("audio", { direction: "sendrecv" }) : null;
    const video = !lock && self < id ? pc.addTransceiver("video", { direction: "sendrecv" }) : null;
    const sound = document.createElement("audio");
    sound.autoplay = true;
    sound.muted = silenced.has(id);
    document.body.append(sound);
    const signal = (data: MeetingSignal) => {
      if (current(link)) callbacks.signal({ to: id, data: { ...data, generation } });
    };
    // Keep the offer/answer ahead of early trickle candidates on the wire.
    const early: MeetingSignal[] = [];
    const link: Link = {
      pc,
      generation,
      retried: generation > 0,
      requestedRelay: hasTurn(iceServers),
      audio,
      video,
      sound,
      opened: null,
      placed: null,
      id,
      candidates: [],
      name,
      ...(voice ? { voice } : {}),
      ...(relayOnly ? { relayOnly } : {}),
      channel: null,
      stream: null,
      publish({ type, sdp }) {
        if (type === "offer" || type === "answer") signal({ type, sdp: sdp ?? "" });
        link.published = true;
        for (const candidate of early.splice(0)) signal(candidate);
      },
    };
    peers.set(id, link);
    if (audio) protect(link, audio);
    watch(link);
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !current(link)) return;
      if (candidate.type === "relay") link.gatheredRelay = true;
      const { candidate: line = "", ...rest } = candidate.toJSON();
      const data: MeetingSignal = { type: "ice", candidate: { ...rest, candidate: line } };
      if (link.published) signal(data);
      else early.push(data);
    };
    pc.onconnectionstatechange = () => {
      if (!current(link)) return;
      if (["failed", "closed"].includes(pc.connectionState)) return fail(link);
      if (pc.connectionState === "disconnected" && !link.waiting) watch(link);
      if (pc.connectionState === "connected" && (lock || ready(link))) return reached(link);
      callbacks.state();
    };
    pc.ontrack = ({ track, transceiver }) => {
      if (!current(link)) return;
      if (lock) {
        // Only voice was agreed. Protecting the slot here is before any sound can arrive on it.
        if (track.kind !== "audio") return transceiver.stop();
        protect(link, transceiver);
      }
      const stream = new MediaStream([track]);
      if (track.kind === "audio") {
        sound.srcObject = stream;
        // Read from the slot itself, not from having asked for it.
        link.opened = lock && transceiver.receiver.transform ? stream : null;
        play(link);
        const start = () => {
          if (current(link)) sound.play().catch(() => { if (current(link)) callbacks.blocked(); });
        };
        track.onunmute = start;
        start();
      } else {
        link.stream = stream;
        const show = () => { if (current(link) && link.presenting) callbacks.screen?.(id, stream, name); };
        show();
        track.onunmute = show;
        track.onmute = () => { if (current(link)) callbacks.screen?.(id, null); };
      }
    };
    pc.ondatachannel = (e) => {
      if (lock || !current(link)) return e.channel.close();
      if (e.channel.label === "room" && !link.channel) attach(link, e.channel);
      else if (e.channel.label.startsWith("project:") && callbacks.file) callbacks.file(id, e.channel);
      else e.channel.close();
    };
    if (self < id) {
      if (!lock) attach(link, pc.createDataChannel("room"));
      offer(link).catch(() => fail(link));
    }
    return link;
  }

  /** Both directions of a voice slot go through the lock, once per slot. */
  function protect(link: Link, slot: RTCRtpTransceiver) {
    if (!lock || link.locked === slot || !link.voice) return;
    link.locked = slot;
    try {
      lock.protect(slot, link.voice);
    } catch {
      // Never without it. A closed connection carries nothing.
      link.lockError = true;
      console.warn("[meeting] voice could not be encrypted, so it stays off.");
      link.pc.close();
      fail(link);
    }
  }

  function drop(id: string) {
    const link = peers.get(id);
    if (!link) return;
    peers.delete(id);
    clearInterval(link.watchdog);
    link.pc.close();
    link.placed?.close();
    link.sound.srcObject = null;
    link.sound.remove();
    callbacks.screen?.(id, null);
  }

  /**
   * Play someone from where they stand, or plainly from their audio element.
   * The element keeps the stream either way, because Chromium has fed Web Audio
   * only silence from a connection no element had. It is muted only while the
   * stage really plays, so a browser that holds sound back never leaves anyone
   * silent.
   */
  function play(link: Link) {
    const silent = silenced.has(link.id);
    if (placeOf && link.opened && stage?.playing() && !silent) {
      const place = placeOf(link.id);
      if (link.placed) return link.placed.move(place);
      try {
        link.placed = stage.add(link.opened, place);
      } catch (err) {
        link.opened = null;
        console.warn("[meeting] a voice can't be placed here, so it plays at full volume:", err instanceof Error ? err.message : err);
      }
    } else {
      link.placed?.close();
      link.placed = null;
    }
    link.sound.muted = silent || link.placed !== null;
  }

  const playAll = () => { for (const link of peers.values()) play(link); };

  /** Returns who a chat reached directly, so the caller can pass it to the others some other way. */
  function send(data: DirectMessage): Set<string> | null {
    const body = JSON.stringify(data);
    const direct = data.chat ? new Set<string>() : null;
    for (const link of peers.values()) {
      if (!ready(link) || !link.channel || link.channel.bufferedAmount >= 65536) continue;
      try {
        link.channel.send(body);
        direct?.add(link.id);
      } catch {
        // A channel may close between its readiness check and send.
        fail(link);
      }
    }
    return direct;
  }

  async function stopDisplay() {
    display?.stop();
    display = null;
    callbacks.screen?.(self, null);
    send({ screen: false });
    callbacks.state();
    await Promise.all([...peers.values()].map((link) => link.video?.sender.replaceTrack(null)));
  }

  function mute() {
    mic?.stop();
    mic = null;
    // Best effort: a connection that is closing has nothing left to send.
    for (const { audio } of peers.values()) audio?.sender.replaceTrack(null).catch(() => undefined);
    callbacks.state();
  }

  return {
    retry() {
      let count = 0;
      for (const link of [...peers.values()]) {
        if (!link.failed) continue;
        retry(link);
        count++;
      }
      return count;
    },
    /** Everyone else in the meeting now. Connects to the new ones and lets go of the rest. */
    update(people: readonly MeshPerson[]) {
      if (closed) return;
      const now = Date.now();
      for (const [id, record] of absent) if (record.until <= now) absent.delete(id);
      for (const [id, link] of peers) {
        if (people.some((p) => p.id === id && p.voice === link.voice && Boolean(p.relayOnly) === Boolean(link.relayOnly))) continue;
        absent.set(id, { generation: link.generation, ...(link.voice ? { voice: link.voice } : {}), until: now + 45_000 });
        drop(id);
      }
      if (!certificate || typeof RTCPeerConnection === "undefined") {
        if (people.length > 0 && !warned) callbacks.warn(NO_VOICE);
        warned = true;
        return;
      }
      for (const person of people) {
        if (peers.has(person.id)) continue;
        const previous = absent.get(person.id);
        absent.delete(person.id);
        add(person, previous && previous.voice === person.voice ? previous.generation + Number(self < person.id) : 0);
      }
    },
    async receive({ sender, payload }: { readonly sender: string; readonly payload: MeetingSignal }) {
      let link = peers.get(sender);
      if (!link) return;
      const generation = payload.generation ?? 0;
      if (payload.type === "retry") {
        if (self < sender && generation === link.generation) retry(link);
        return;
      }
      if (generation > link.generation && payload.type === "offer" && sender < self) {
        drop(sender);
        link = add(link, generation);
        if (!link) return;
      }
      if (generation !== link.generation) return;
      const { pc, candidates } = link;
      if (payload.type === "ice") {
        if (pc.remoteDescription) await tryCandidate(pc, payload.candidate);
        else if (candidates.length < 128) candidates.push(payload.candidate);
        return;
      }
      if (payload.type !== (sender < self ? "offer" : "answer") || link.negotiating) return;
      link.negotiating = true;
      await pc.setRemoteDescription({ type: payload.type, sdp: payload.sdp });
      if (!current(link)) return;
      for (const candidate of candidates.splice(0)) {
        await tryCandidate(pc, candidate);
        if (!current(link)) return;
      }
      if (payload.type === "offer") {
        // The answerer must use the offered transceivers. Creating a second
        // pair would attach its microphone and screen to unnegotiated tracks.
        for (const transceiver of pc.getTransceivers()) {
          const kind = transceiver.receiver.track.kind;
          if (kind !== "audio" && kind !== "video") continue;
          if (lock) {
            if (kind !== "audio") continue;
            protect(link, transceiver);
            if (link.locked !== transceiver) continue;
          }
          link[kind] = transceiver;
          transceiver.direction = "sendrecv";
          await transceiver.sender.replaceTrack(kind === "audio" ? mic : display);
        }
        if (!current(link)) return;
        const answer = await pc.createAnswer();
        if (!current(link)) return;
        await pc.setLocalDescription(answer);
        link.publish(answer);
      }
    },
    async toggleMic() {
      if (closed) return;
      if (mic) return mute();
      if (!certificate) return callbacks.warn(NO_VOICE);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const track = stream.getAudioTracks()[0];
      if (!track) return;
      // Two quick presses can both get here. Keep one microphone open.
      if (over() || mic) return track.stop();
      mic = track;
      track.onended = mute;
      try {
        await Promise.all([...peers.values()].map((link) => link.audio?.sender.replaceTrack(track)));
      } catch (err) {
        mute();
        throw err;
      }
      callbacks.state();
    },
    async present() {
      if (closed) return;
      if (display) return stopDisplay();
      if (lock) return;
      if (!certificate) return callbacks.warn(NO_VOICE);
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 12, max: 24 } },
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      if (!track) return;
      if (over()) return track.stop();
      display = track;
      track.onended = () => { stopDisplay().catch(() => undefined); };
      await Promise.all([...peers.values()].map((link) => link.video?.sender.replaceTrack(track)));
      send({ screen: true });
      callbacks.screen?.(self, stream, "You");
      callbacks.state();
    },
    listen() {
      for (const { sound } of peers.values()) if (sound.srcObject) sound.play().catch(() => callbacks.blocked());
    },
    /** Stop playing someone here, whatever their browser still sends. */
    silence(id: string, on: boolean) {
      if (on) silenced.add(id);
      else silenced.delete(id);
      const link = peers.get(id);
      if (link) play(link);
    },
    /**
     * Hear each voice from where `of` says that person is, or everyone plainly with null, as at the start.
     * Only with a `VoiceLock`: sound without the meeting's own encryption never gets here.
     */
    placeVoices(of: ((id: string) => VoicePlace) | null) {
      if (closed || !lock) return;
      clearInterval(placing);
      placeOf = of;
      if (of) {
        stage ??= voiceStage(playAll);
        if (stage) placing = setInterval(playAll, PLACE_EVERY_MS);
      }
      playAll();
      if (!of) {
        stage?.close();
        stage = null;
      }
    },
    /** Relay access is short-lived. Connections made from now on use this one. */
    setIceServers(next: RTCIceServer[]) {
      iceServers = next;
    },
    connected(id: string) {
      const link = peers.get(id);
      return link !== undefined && Boolean(ready(link));
    },
    /** Local observations only. Never expose addresses, credentials, descriptions or browser error text. */
    failure(id: string): VoiceFailure | null {
      const link = peers.get(id);
      if (!link?.failed) return null;
      if (link.lockError) return "encryption";
      if (!link.published && (self < id || link.negotiating)) return "negotiation";
      if (!link.negotiating) return "signaling";
      if (!link.pc.remoteDescription) return "negotiation";
      if (link.requestedRelay && link.pc.iceGatheringState === "complete" && !link.gatheredRelay) return "relay";
      return "network";
    },
    state(id: string) {
      const link = peers.get(id);
      return link?.failed ? "failed" : link?.waiting ? "connecting" : link?.pc.connectionState;
    },
    muted: () => !mic,
    /** The live microphone, for showing when this person talks. */
    microphone: () => mic,
    presenting: () => !!display,
    send,
    close() {
      closed = true;
      absent.clear();
      for (const id of [...peers.keys()]) drop(id);
      clearInterval(placing);
      stage?.close();
      mic?.stop();
      display?.stop();
      lock?.close();
    },
  };
}

function directMessage(raw: string): DirectMessage | null {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}
