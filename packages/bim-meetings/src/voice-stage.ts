/** How a voice reaches this person: `volume` is 0 to 1, `balance` -1 (left) to 1 (right). */
export interface VoicePlace {
  readonly volume: number;
  readonly balance: number;
}

/** Full volume from the middle: someone who has no place. */
export const IN_FULL: VoicePlace = { volume: 1, balance: 0 };

/** How long a voice takes to move to its new place. Longer than the time between updates, so they run together. */
const MOVE_S = 0.2;
/** How many straight pieces one move is made of. */
const PIECES = 8;
/** A smaller move than this can't be heard. */
const SAME = 0.002;

export type VoiceStage = NonNullable<ReturnType<typeof voiceStage>>;

/**
 * Plays voices from the left or right, nearer or further. `changed` runs when
 * the browser starts or stops playing it. Null in a browser that can't.
 */
export function voiceStage(changed: () => void) {
  if (typeof AudioContext === "undefined") return null;
  let audio: AudioContext;
  try {
    audio = new AudioContext();
  } catch {
    // A browser at its audio context limit can still play the ordinary audio elements.
    return null;
  }
  // A browser may hold sound back until the person does something, and a phone takes it away for a call.
  const wake = () => { if (audio.state !== "running") audio.resume().catch(() => undefined); };
  const gestures = ["pointerdown", "keydown"] as const;
  for (const gesture of gestures) document.addEventListener(gesture, wake, true);
  audio.onstatechange = changed;
  wake();
  return {
    playing: () => audio.state === "running",
    add(voice: MediaStream, first: VoicePlace) {
      const source = audio.createMediaStreamSource(voice);
      const both = audio.createChannelMerger(2);
      const ears = ([0, 1] as const).map((side) => {
        const ear = audio.createGain();
        // One channel in: both ears hear the whole voice.
        ear.channelCount = 1;
        ear.channelCountMode = "explicit";
        ear.gain.value = levels(first)[side];
        source.connect(ear).connect(both, 0, side);
        return ear;
      });
      both.connect(audio.destination);
      let from = first;
      let to = first;
      let since = audio.currentTime;
      return {
        move(next: VoicePlace) {
          if (Math.abs(next.volume - to.volume) < SAME && Math.abs(next.balance - to.balance) < SAME) return;
          // Set off from wherever the last move had got to.
          const now = audio.currentTime;
          from = between(from, to, Math.min(1, (now - since) / MOVE_S));
          to = next;
          since = now;
          // The place moves in a line and each ear follows from it. Easing the ears themselves would make a voice dip as it crosses.
          const pieces = [...Array.from({ length: PIECES }, (_, i) => (i + 1) / PIECES), crossing(from, to)].filter((part) => part > 0).sort((a, b) => a - b);
          ears.forEach(({ gain }, side) => {
            gain.cancelScheduledValues(now);
            gain.setValueAtTime(levels(from)[side] ?? 0, now);
            for (const part of pieces) gain.linearRampToValueAtTime(levels(between(from, to, part))[side] ?? 0, now + part * MOVE_S);
          });
        },
        close() {
          for (const node of [source, ...ears, both]) node.disconnect();
        },
      };
    },
    close() {
      audio.onstatechange = null;
      for (const gesture of gestures) document.removeEventListener(gesture, wake, true);
      audio.close().catch(() => undefined);
    },
  };
}

/** How loud a voice is in the left and right ear. The one on its side hears it at `volume`. */
function levels({ volume, balance }: VoicePlace): readonly [left: number, right: number] {
  const other = volume * Math.tan(((1 - Math.abs(balance)) * Math.PI) / 4);
  return balance < 0 ? [volume, other] : [other, volume];
}

function between(from: VoicePlace, to: VoicePlace, part: number): VoicePlace {
  return { volume: from.volume + (to.volume - from.volume) * part, balance: from.balance + (to.balance - from.balance) * part };
}

/** How far along a move a voice passes through the middle, where the louder ear changes. 0: it doesn't. */
function crossing(from: VoicePlace, to: VoicePlace): number {
  return from.balance * to.balance < 0 ? from.balance / (from.balance - to.balance) : 0;
}
