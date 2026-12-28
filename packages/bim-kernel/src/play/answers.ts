import { EFFECT_SOURCE_POINT, sentNode, type EffectHandle, type EffectNode, type EffectRead, type EffectUse } from "../effects/graph";
import { EffectIndex, type StatedAnew } from "../effects/uses";
import { LAMP_SOURCE_POINT, LampIndex, type Lamp } from "../lamps/lamps";
import type { ModelState } from "../types";
import { UsableIndex } from "../use/usable";
import { answerId, type Answer } from "./answer-record";
import { sentOf, type Decided } from "./named";

/** The ids of nodes go as `sentNode` has them. Names are for "because", which a walk never says. */
const NODE: Decided<EffectNode> = { id: true, name: false, from: true, rule: true, startsOff: true };
/** `without` is what somebody reads when they try it. */
const USE: Decided<EffectUse> = { elementId: true, node: true, as: true, without: true };
/** "Way 3" is on the thing they use. What it is for can name a room or a person. */
const HANDLE: Decided<EffectHandle> = { elementId: true, node: true, positions: true, use: true, name: true, note: false };

const LAMP: Decided<Lamp> = {
  id: true, elementId: true, positionMm: true, direction: true, intensityCandela: true, lumens: true, colorHex: true, beamAngleDeg: true, penumbra: true, rangeMm: true,
  floorElevationMm: true, apertureMm: true, apertureShape: true, plane: true, signDepthMm: true, rotationDeg: true, mountKind: true, emitterRole: true,
  activeInNormal: true, activeInBlackout: true, blackoutScale: true, blackout90MinScale: true, candelaCurve: true, photometricDistribution: true, shapeFromFile: false,
};
/** The shape of the light says what is in the file. How wide and how bright it is doesn't. */
const PLAIN_LAMP: Decided<Lamp> = { ...LAMP, candelaCurve: false, photometricDistribution: false };

/** What isn't linked (`unstated`) is for whoever designs it, and `groups` have done their work by now. */
function effectsForGuests({ nodes = [], uses = [], handles = [], off = [] }: EffectRead, nameOf: (node: string) => string): EffectRead | null {
  if (nodes.length + uses.length + handles.length + off.length === 0) return null;
  return {
    ...(nodes.length > 0 ? { nodes: nodes.map((node) => ({ ...sentOf(node, NODE), id: nameOf(node.id), name: "", ...(node.from ? { from: node.from.map(nameOf) } : {}) })) } : {}),
    ...(uses.length > 0 ? { uses: uses.map((use) => ({ ...sentOf(use, USE), node: nameOf(use.node) })) } : {}),
    ...(handles.length > 0 ? { handles: handles.map((handle) => ({ ...sentOf(handle, HANDLE), node: nameOf(handle.node) })) } : {}),
    ...(off.length > 0 ? { off: off.map(nameOf) } : {}),
  };
}

/**
 * What a model's lamps are and what follows what, as the answers guests get of
 * it (`Said`). The links are read as a walk reads them, so a switch that is
 * drawn off or that something follows counts here too. It is kept across edits:
 * an add-on is asked again only about what an edit touched.
 */
export class PlayAnswers {
  private readonly uses = new UsableIndex();
  private readonly links = new EffectIndex(true);
  private anew: StatedAnew[] = [];
  private readonly lamps = new LampIndex();
  private readonly plain = new Map<string, number>();
  /** How many lamps shine as plain ones, because their shape is in a file. */
  plainLamps = 0;
  /** Names given so far: the parts of one link are named several times over. */
  private readonly names = new Map<string, string>();

  /** The model as it is now, with the add-ons it was made with in force. `next` does the work. */
  change(elements: ModelState["elements"]): void {
    this.uses.read(elements);
    this.links.change(elements, this.uses);
    this.lamps.change(elements);
  }

  private readonly nameOf = (node: string): string => {
    let name = this.names.get(node);
    if (name === undefined) this.names.set(node, (name = sentNode(node)));
    return name;
  };

  /** How many answers there are to ask for again. */
  get waiting(): number {
    return this.links.waiting + this.lamps.left;
  }

  /** Do a little more. An answer that is another one now, with null for one that is gone, null when none is, and undefined when nothing is left to do. */
  next(): readonly [id: string, answer: Answer | null] | null | undefined {
    const told = this.anew.pop();
    if (told) {
      const effects = told.read && effectsForGuests(told.read, this.nameOf);
      return [answerId(EFFECT_SOURCE_POINT.id, told.piece), effects ? { effects, ...(told.by ? { by: told.by } : {}) } : null];
    }
    if (this.links.reading) {
      this.links.step(() => false);
      this.links.takeLinked();
      this.anew = this.links.takeStated();
      return null;
    }
    const found = this.lamps.next();
    if (!found) return found;
    const { answer, lamps } = found;
    const plain = lamps.filter((lamp) => lamp.shapeFromFile).length;
    this.plainLamps += plain - (this.plain.get(answer) ?? 0);
    if (plain > 0) this.plain.set(answer, plain);
    else this.plain.delete(answer);
    return [answerId(LAMP_SOURCE_POINT.id, answer), lamps.length > 0 ? { lamps: lamps.map((lamp) => sentOf(lamp, lamp.shapeFromFile ? PLAIN_LAMP : LAMP)) } : null];
  }
}
