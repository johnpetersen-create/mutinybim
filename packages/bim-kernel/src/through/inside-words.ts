import { paperLengthText, type UnitSystem } from "../display-units";
import { UNNAMED_MATERIAL } from "../play/material";
import type { InsideWindow } from "./look-inside";
import type { LayersMissing } from "./through-model";

export interface InsideWords {
  /** What is under the middle of the window, else what it opens. */
  readonly name: string;
  readonly size: string | null;
  /** What it is in, when it is inside something. */
  readonly within: string | null;
  /** What it is behind, when it is seen right through something. */
  readonly behind: string | null;
  /** The placed layers, from the window in. */
  readonly layers: readonly { readonly name: string; readonly size: string }[];
  /** What the model doesn't say or this view doesn't show here, in plain words. */
  readonly notes: readonly string[];
}

/** What someone calls it: the kinds whose build-up a model can state. */
const BUILT_UP: Readonly<Record<string, string>> = { wall: "wall", slab: "slab", ceiling: "ceiling", roof: "roof" };

const MISSING: Readonly<Record<LayersMissing, (what: string) => string>> = {
  none: (what) => `This ${what}'s layers aren't in the model`,
  side: (what) => `The model doesn't say which face this ${what}'s layers start from`,
  thickness: (what) => `This ${what}'s layers don't add up to its thickness`,
  shape: (what) => `The model doesn't say where this ${what}'s layers lie`,
};

const sentence = (text: string) => text.replace(/^.*\./, "").replace(/_/g, " ").replace(/^[a-z]/, (c) => c.toUpperCase());
const sized = ({ name, size }: { readonly name: string; readonly size: string | null }) => (size ? `${name}, ${size}` : name);

/** A round window in words, the same for a person, a guest and a script. Says what isn't there as plainly as what is. */
export function insideWords({ opened, under, steps, members, inside, unseen }: InsideWindow, units: UnitSystem): InsideWords {
  const [first] = opened;
  const main = under ?? first ?? { name: "Nothing in the model", size: null };
  const notes = new Set<string>();
  let framed = steps.some((step) => step.hollow);
  for (const { kind, layersMissing } of opened) {
    const what = BUILT_UP[kind.split(".").pop() ?? kind];
    if (!what) continue;
    if (what === "wall") framed = true;
    if (layersMissing) notes.add(MISSING[layersMissing](what));
  }
  const hidden = new Set(unseen);
  if (framed && members.length === 0) notes.add("No framing modeled here");
  else if (members.length > 0 && members.every((id) => hidden.has(id))) notes.add("Framing here is hidden in this view");
  const others = inside.filter((id) => hidden.has(id) && !members.includes(id)).length;
  if (others > 0) notes.add(`${others} more ${others === 1 ? "thing" : "things"} here ${others === 1 ? "is" : "are"} hidden in this view`);
  const past = under && opened.length > 0 ? opened.map(sized).join(" + ") : null;
  return {
    name: main.name, size: main.size,
    within: under?.behind ? null : past,
    behind: under?.behind ? past : null,
    layers: steps.filter((step) => step.layer).map(({ name, function: does, thicknessMm }) => ({ name: name && name !== UNNAMED_MATERIAL ? name : does ? sentence(does) : "Layer", size: paperLengthText(thicknessMm, units) })),
    notes: [...notes],
  };
}
