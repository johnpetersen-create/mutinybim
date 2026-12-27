import { EFFECT_SOURCE_POINT, sentNode, type EffectHandle, type EffectNode, type EffectRead, type EffectUse } from "../effects/graph";
import { SourceReads } from "../effects/source-reads";
import { LAMP_SOURCE_POINT, LampIndex, type Lamp } from "../lamps/lamps";
import { activePackSet } from "../packs/scope";
import { changesBetween } from "../store";
import type { BimElement, ModelState } from "../types";
import { answerId, answerRecord } from "./answer-record";
import { sentOf, type Decided } from "./named";

type Elements = ModelState["elements"];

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
function effectsForGuests({ nodes = [], uses = [], handles = [] }: EffectRead, nameOf: (node: string) => string): EffectRead | null {
  if (nodes.length + uses.length + handles.length === 0) return null;
  return {
    ...(nodes.length > 0 ? { nodes: nodes.map((node) => ({ ...sentOf(node, NODE), id: nameOf(node.id), name: "", ...(node.from ? { from: node.from.map(nameOf) } : {}) })) } : {}),
    ...(uses.length > 0 ? { uses: uses.map((use) => ({ ...sentOf(use, USE), node: nameOf(use.node) })) } : {}),
    ...(handles.length > 0 ? { handles: handles.map((handle) => ({ ...sentOf(handle, HANDLE), node: nameOf(handle.node) })) } : {}),
  };
}

/**
 * What the add-ons in force say of a model's lamps and of what follows what,
 * as the records that carry it to guests. It is kept across edits: an add-on is
 * asked again only about what an edit touched (`SourceReads`, `LampIndex`).
 */
export class PlayAnswers {
  /** How many lamps shine as plain ones because their shape is in a file. */
  plainLamps = 0;
  private elements: Elements = {};
  private readonly sources = activePackSet().items(EFFECT_SOURCE_POINT).map((row) => new SourceReads(row));
  private readonly lamps = new LampIndex();
  private readonly plain = new Map<string, number>();
  /** Names given so far: the parts of one link are named several times over. */
  private readonly names = new Map<string, string>();
  private begun = false;

  /** The model as it is now, with the add-ons it was made with in force. `next` does the work. */
  change(elements: Elements): void {
    const changes = this.begun ? changesBetween(this.elements, elements) : [];
    for (const source of this.sources) {
      if (this.begun) source.follow(changes);
      else source.askAll(elements);
    }
    this.lamps.change(elements);
    this.begun = true;
    this.elements = elements;
  }

  private readonly nameOf = (node: string): string => {
    let name = this.names.get(node);
    if (name === undefined) this.names.set(node, (name = sentNode(node)));
    return name;
  };

  /** How many answers there are to ask for again. */
  get waiting(): number {
    return this.sources.reduce((sum, source) => sum + source.waiting, this.lamps.left);
  }

  /** Ask once more. The record that is another one now, with null for one that is gone, null when none is, and undefined when nothing is left to ask. */
  next(): readonly [id: string, record: BimElement | null] | null | undefined {
    for (const source of this.sources) {
      const answer = source.next();
      if (answer === undefined) continue;
      const piece = source.ask(answer, this.elements);
      if (piece === null) return null;
      const stated = source.stated.get(piece);
      const effects = stated && effectsForGuests(stated, this.nameOf);
      const id = answerId(EFFECT_SOURCE_POINT.id, piece);
      return [id, effects ? answerRecord(id, { effects }) : null];
    }
    const found = this.lamps.next();
    if (!found) return found;
    const { answer, lamps } = found;
    const plain = lamps.filter((lamp) => lamp.shapeFromFile).length;
    this.plainLamps += plain - (this.plain.get(answer) ?? 0);
    if (plain > 0) this.plain.set(answer, plain);
    else this.plain.delete(answer);
    const id = answerId(LAMP_SOURCE_POINT.id, answer);
    return [id, lamps.length > 0 ? answerRecord(id, { lamps: lamps.map((lamp) => sentOf(lamp, lamp.shapeFromFile ? PLAIN_LAMP : LAMP)) }) : null];
  }
}
