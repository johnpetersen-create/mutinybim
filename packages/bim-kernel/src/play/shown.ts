import { canonicalJson } from "../canonical";
import { resolveViewProps } from "../documents";
import { view3dKeeps, viewElementDisplay } from "../drawing/views";
import { hostVoidRow } from "../hosting/contract";
import { viewLevelNames } from "../levels";
import { displayContextOf, type DisplayContext } from "../organization/model";
import { partitionOf } from "../partition";
import { hostedIds, hostIdOf } from "../qto/hosted";
import { elementsOfKind } from "../store";
import { elementKindTable, kernelKindRow, kindNatureOf } from "../registry/element-kind-point";
import { asElementId } from "../types";
import type { BimElement, ModelState, ViewElement } from "../types";
import { wordsIn } from "./part-type";

type Elements = ModelState["elements"];

/** How someone who starts in this view sees the building. Without a view: the 3D model as everyone opens it, with the work that is finished. */
export function playDisplayContext(view: ViewElement | null): DisplayContext {
  return view ? displayContextOf(view) : { phaseFilterId: "pf-complete" };
}

/** A saved view guests get, read once: what it asks for, whichever template that came from. */
export interface PlayView {
  /** Null: guests start in the 3D model as everyone else opens it. */
  readonly view: ViewElement | null;
  /** Every word its game and course say: ids and parameter names among them. */
  readonly words: ReadonlySet<string>;
  /** What its own game names. The game can't be played without it, drawn or not. */
  readonly named: ReadonlySet<string>;
  readonly hidden: ReadonlySet<string>;
  /** Whether where a level stands, or what it is called, decides what it draws. */
  readonly byLevel: boolean;
  /** Changes with what it crops to and what its game says. Another answer means another copy. */
  readonly key: string;
  /** Everything else the view is set to, except what it hides one by one. */
  readonly settings: string;
  /** The same for views that draw the same things, so that each thing is asked about once for all of them. */
  readonly look: string;
  /** The same for views whose crop box holds the same things. */
  readonly crop: string;
}

const EVERYTHING: PlayView = { view: null, words: new Set(), named: new Set(), hidden: new Set(), byLevel: false, key: "", settings: "", look: "", crop: "" };

/** A stale link must never turn into the unfiltered building. */
export class GuestViewUnavailable extends Error {
  constructor() { super("The guest view is unavailable. Choose a shared 3D view and open a new link."); }
}

export function sharedPlayView(el: BimElement | undefined): el is ViewElement {
  return el?.kind === "view" && el.viewType === "three_d" && !el.deleted && !el.props?.workingFor;
}

/** Whether a saved view has a game that anyone in a walk may play. Somebody's own working view stays theirs. */
export const hasGame = (el: BimElement | undefined): boolean => sharedPlayView(el) && el.props?.walkGame !== undefined;

export function readPlayView(elements: Elements, id: string): PlayView {
  const stored = elements[asElementId(id)];
  if (!sharedPlayView(stored)) throw new GuestViewUnavailable();
  const { props, template } = resolveViewProps(elements, stored);
  // The template can supply the rules hiding a whole category.
  if (stored.props?.viewTemplateId !== undefined && !template) throw new GuestViewUnavailable();
  const { hiddenElementIds, walkPhoto: _photo, ...others } = props;
  const { walkGame, walkCourse, walkProfile, cropBox3d, cropView, level, levelElevationMm } = others;
  // A box cuts something away only while the view crops.
  const crop = cropView === false ? null : cropBox3d ?? [stored.cropMin, stored.cropMax];
  const box = crop && canonicalJson([crop, others.phaseId ?? null, others.phaseFilterId ?? null]);
  // How it looks at things says nothing of which they are.
  const { camera3d: _camera, atmosphere: _atmosphere, visualStyle: _style, projection: _projection, walkGame: _game, walkCourse: _course, walkProfile: _profile, cropBox3d: _box, ...shows } = others;
  return {
    view: { ...stored, props },
    // A game's own field names are no words of it: a part's "text" or "role" isn't asked for by a rule that says something.
    words: wordsIn([walkGame, walkCourse], new Set(), false),
    named: new Set(Object.values(walkGame?.bindings.parts ?? {}).flatMap((part) => (part === null ? [] : [part as string]))),
    hidden: new Set(hiddenElementIds),
    byLevel: level !== undefined || (cropBox3d !== undefined && cropView !== false),
    key: canonicalJson([{ walkGame, walkCourse, walkProfile }, crop, level ?? null, levelElevationMm ?? null]),
    settings: canonicalJson(others),
    look: canonicalJson([shows, [...(hiddenElementIds ?? [])].sort(), box]),
    crop: box ?? "",
  };
}

/** The views that go: where guests start, first, and every game, which they can play from anywhere in a walk as everyone else can. */
export function playViews(elements: Elements, startViewId: string | null): PlayView[] {
  const games = elementsOfKind(elements, "view").filter((view) => hasGame(view) && view.id !== startViewId).map((view) => readPlayView(elements, view.id));
  return [startViewId === null ? EVERYTHING : readPlayView(elements, startViewId), ...games];
}

/** Whether a record stands somewhere in the building, so a view can draw it or not. Levels, types, finishes and settings don't. */
export function standsSomewhere(kind: string): boolean {
  const row = kernelKindRow(kind) ?? elementKindTable().row(kind);
  return kind !== "level" && (!row || kindNatureOf(row) === "physical");
}

/** What a guest gets of the things that stand in the building: what any of their views draws, and what that can't do without. */
export interface PlayShown {
  /** Whether a view's own settings show it, as far as is known without measuring it against a crop box. Costs a few reads. */
  mayShow(el: BimElement, elements?: Elements): boolean;
  sent(el: BimElement, elements?: Elements): boolean;
}

/** What each crop box holds, of the records asked about so far, by crop (`PlayView.crop`). */
export type KeptInCrop = Map<string, Map<string, boolean>>;

const gone = (el: BimElement): boolean => "deleted" in el && Boolean(el.deleted);

interface Drawing {
  looks(el: BimElement, elements: Elements): boolean;
  /** Whether its crop box holds it. Null: that hasn't been measured. */
  known(el: BimElement): boolean | null;
  inBox(el: BimElement): boolean;
}

function drawingOf(model: ModelState, view: ViewElement | null, kept: Map<string, boolean>): Drawing {
  const display = viewElementDisplay(model, playDisplayContext(view), view);
  const levels = view ? viewLevelNames(model, view.props?.level, view.props?.levelElevationMm) : null;
  // Measured from outside the box: whoever walks in it can turn round and see what is behind the view's camera.
  const keeps = view ? view3dKeeps(model, { ...view, props: { ...view.props, camera3d: undefined } }) : null;
  const known = (el: BimElement) => (keeps ? kept.get(el.id) ?? null : true);
  return {
    looks: (el, elements) => (levels === null || levels.has(partitionOf(el).level)) && display(el, elements).visible,
    known,
    inBox(el) {
      const had = known(el);
      if (had !== null) return had;
      let answer = false;
      // One damaged shape stays behind by itself. It must not keep guests out of the building.
      try { answer = keeps?.(el) ?? true; }
      catch (err) { console.error("[guests] couldn't tell whether a view's crop box holds this, so guests don't get it", { id: el.id, err }); }
      kept.set(el.id, answer);
      return answer;
    },
  };
}

/**
 * What a view draws is worked out once for all views that draw alike, the one
 * most guests see first, and the first that draws a thing ends the asking.
 *
 * `kept` remembers what a crop box holds, because asking takes the thing's own
 * solid. Whoever changes a record takes its answers out.
 */
export function playShown(model: ModelState, views: readonly PlayView[], kept: KeptInCrop): PlayShown {
  const drawings = new Map<string, Drawing>();
  for (const { view, look, crop } of views) {
    if (drawings.has(look)) continue;
    let known = kept.get(crop);
    if (!known) kept.set(crop, (known = new Map<string, boolean>()));
    drawings.set(look, drawingOf(model, view, known));
  }
  const each = [...drawings.values()];
  const drawn = (el: BimElement, elements: Elements) => !gone(el) && (views.some(({ named }) => named.has(el.id)) || each.some((one) => one.looks(el, elements) && one.inBox(el)));
  return {
    mayShow: (el, elements = model.elements) => each.some((one) => one.looks(el, elements) && one.known(el) !== false),
    sent(el, elements = model.elements) {
      if (!standsSomewhere(el.kind) || drawn(el, elements)) return true;
      // A door needs the wall it is in, and a wall that is drawn needs the hole its door makes in it.
      if (hostVoidRow(el.kind)) {
        const id = hostIdOf(el);
        const host = id === null ? undefined : elements[asElementId(id)];
        return host !== undefined && drawn(host, elements);
      }
      return hostedIds(model.elements, el.id).some((id) => {
        const inIt = elements[asElementId(id)];
        return inIt !== undefined && hostVoidRow(inIt.kind) !== null && drawn(inIt, elements);
      });
    },
  };
}
