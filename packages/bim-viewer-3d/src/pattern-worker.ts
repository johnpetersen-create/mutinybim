// SPDX-License-Identifier: Apache-2.0
import { paintPattern, type PatternJob } from "./pattern-synthesis";

/** Paints finishes' patterns beside the page. Started by `pattern-painter.ts`, the only one that talks to it. */
self.onmessage = ({ data }: MessageEvent<{ readonly id: number; readonly job: PatternJob }>) => {
  const painted = paintPattern(data.job);
  self.postMessage({ id: data.id, painted }, { transfer: [painted.albedo.buffer, painted.normal.buffer, painted.roughness.buffer, painted.ao.buffer] });
};
