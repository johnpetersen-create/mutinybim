/** What the page tells the worker. Keys go nowhere else, and never into a log. */
export type VoiceWorkerMessage =
  /** The id the server gave this connection for this meeting. Never used twice. */
  | { readonly kind: "self"; readonly id: string }
  | { readonly kind: "key"; readonly epoch: number; readonly key: Uint8Array<ArrayBuffer> };
export type VoiceWorkerTask = { readonly kind: "seal" } | { readonly kind: "open"; readonly speaker: string };

/** True when this browser can put our own encryption on each frame of voice. Without it there is no voice at all. */
export function canLockVoice(): boolean {
  return typeof RTCRtpScriptTransform === "function" && "transform" in RTCRtpSender.prototype && "transform" in RTCRtpReceiver.prototype
    && globalThis.crypto?.subtle !== undefined;
}

/** The meeting's own encryption on voice, over the browser's (voice-cipher.ts). */
export interface VoiceLock {
  /** Everything this slot sends is sealed, and everything it receives must open. Call before it carries any sound. */
  protect(slot: RTCRtpTransceiver, speaker: string): void;
  setKey(epoch: number, key: string): void;
  close(): void;
}

/** `id` is the one the server gave this connection for this meeting. Use one lock per id: its worker holds the frame counter. */
export function voiceLock(worker: Worker, id: string): VoiceLock {
  const tell = (message: VoiceWorkerMessage) => worker.postMessage(message);
  tell({ kind: "self", id });
  return {
    protect(slot, speaker) {
      slot.sender.transform = new RTCRtpScriptTransform(worker, { kind: "seal" } satisfies VoiceWorkerTask);
      slot.receiver.transform = new RTCRtpScriptTransform(worker, { kind: "open", speaker } satisfies VoiceWorkerTask);
    },
    setKey: (epoch, key) => tell({ kind: "key", epoch, key: Uint8Array.from(atob(key), (c) => c.charCodeAt(0)) }),
    close: () => worker.terminate(),
  };
}
