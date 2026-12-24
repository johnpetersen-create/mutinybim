/** Louder than this (0 to 1, about -40 dBFS) counts as talking. Quieter is a room with the browser's noise suppression on. */
const LOUD = 0.01;
/** Stay "talking" through the gaps between words. */
const HOLD_MS = 700;
const EVERY_MS = 120;

/** Says when a microphone picks up a voice, and when it stops. Returns a way to stop listening. */
export function watchTalking(track: MediaStreamTrack, report: (talking: boolean) => void): () => void {
  if (typeof AudioContext === "undefined") return () => undefined;
  const audio = new AudioContext();
  const source = audio.createMediaStreamSource(new MediaStream([track]));
  const meter = audio.createAnalyser();
  meter.fftSize = 512;
  source.connect(meter);
  const samples = new Float32Array(meter.fftSize);
  let heardAt = -Infinity;
  let talking = false;
  const timer = setInterval(() => {
    meter.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const now = performance.now();
    if (Math.sqrt(sum / samples.length) > LOUD) heardAt = now;
    const next = now - heardAt < HOLD_MS;
    if (next === talking) return;
    talking = next;
    report(talking);
  }, EVERY_MS);
  return () => {
    clearInterval(timer);
    audio.close().catch(() => undefined);
  };
}
