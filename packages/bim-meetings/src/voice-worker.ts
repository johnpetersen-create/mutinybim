import { VoiceCipher } from "./voice-cipher";
import type { VoiceWorkerMessage, VoiceWorkerTask } from "./voice-lock";

/**
 * Runs beside the page, one per meeting joined. The browser hands it every frame of voice. A frame that can't be
 * sealed or opened is dropped, so nothing here ever passes sound on as it came.
 */
let cipher: VoiceCipher | undefined;

addEventListener("message", ({ data }: MessageEvent<VoiceWorkerMessage>) => {
  if (data.kind === "self") cipher ??= new VoiceCipher(data.id);
  else cipher?.setKey(data.epoch, data.key);
});

/** What the browser hands a worker for each `RTCRtpScriptTransform` (the page's type library doesn't have it). */
interface TransformEvent extends Event {
  readonly transformer: {
    readonly readable: ReadableStream<RTCEncodedAudioFrame>;
    readonly writable: WritableStream<RTCEncodedAudioFrame>;
    readonly options: VoiceWorkerTask;
  };
}
const isTransform = (event: Event): event is TransformEvent => "transformer" in event;

addEventListener("rtctransform", (event) => {
  if (!isTransform(event)) return;
  const { readable, writable, options: task } = event.transformer;
  readable.pipeThrough(new TransformStream<RTCEncodedAudioFrame, RTCEncodedAudioFrame>({
    async transform(frame, out) {
      const data = await cross(frame.data, task);
      if (!data) return;
      frame.data = data;
      out.enqueue(frame);
    },
  })).pipeTo(writable).catch(() => undefined);
});

async function cross(data: ArrayBuffer, task: VoiceWorkerTask): Promise<ArrayBuffer | null> {
  if (!cipher) return null;
  try {
    return await (task.kind === "seal" ? cipher.seal(data) : cipher.open(data, task.speaker));
  } catch {
    return null;
  }
}
