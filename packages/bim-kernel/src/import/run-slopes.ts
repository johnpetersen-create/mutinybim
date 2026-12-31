import { domainWord } from "../routing/rules";
import { AIR_RUN_DOMAIN, type RunSegment } from "../routing/types";
import { isPlumbLeg, leansTooLittle, sub3 } from "../routing/geometry";
import { isListedSlope } from "../routing/pipe/turn-angles";
import { RUN_LEVEL_MM } from "../routing/validate";

/**
 * The import's note on air runs that come in at a slope none of the usual elbows make. The file may mean it (a run
 * pitched to drain) or draw it by mistake, so they are kept as drawn and counted, with how many are so near level or
 * upright that a mistake is likelier. Null when there are none.
 */
export function slopedRunsNote(runs: readonly RunSegment[]): string | null {
  let count = 0;
  let near = 0;
  let word = "";
  for (const r of runs) {
    if (r.domain !== AIR_RUN_DOMAIN || r.flex) continue;
    const v = sub3(r.end, r.start);
    if (Math.abs(v.z) < RUN_LEVEL_MM || isPlumbLeg(v) || isListedSlope(v)) continue;
    word = domainWord(r.domain);
    count++;
    if (leansTooLittle(v)) near++;
  }
  if (count === 0) return null;
  const which = count === 1 ? `1 ${word} is` : `${count} ${word}s are`;
  const check = near === 0 ? "" : count === 1
    ? ". It is within half a degree of level or upright; check that the file means it"
    : `. ${near} of them ${near === 1 ? "is" : "are"} within half a degree of level or upright; check that the file means it`;
  return `${which} at an unusual slope, kept as the file draws ${count === 1 ? "it" : "them"}${check}`;
}
