/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which chain step made each part type, and which other step later saved or deleted it. Saving a part type
 * changes every part placed from it at once, so a step that rewrites another step's type changes that step's
 * parts too. The engine accepts the save without comment; the chain report names it, so it is never invisible.
 *
 * The owner is kept here, by the runner, from what each step's output did to the model. It is not stored on
 * the part type.
 */

import { canonicalJson } from "@permitzip/bim-kernel";

/** The fields this module reads from a model element. */
export interface ElementLike {
  readonly kind: string;
  readonly version?: unknown;
  readonly authoredRev?: unknown;
}

export type Elements = Readonly<Record<string, ElementLike>>;

/** A part type that a step saved or deleted although another step made it. */
export interface TypeRewrite {
  readonly typeId: string;
  /** The step that made the type. */
  readonly owner: string;
  /** The step that saved or deleted it. */
  readonly by: string;
  readonly change: "saved" | "deleted";
  readonly pass: number;
}

function content(element: ElementLike): string {
  const { version: _version, authoredRev: _authoredRev, ...values } = element;
  return canonicalJson(values);
}

export class TypeOwners {
  private readonly owners = new Map<string, string>();
  readonly rewrites: TypeRewrite[] = [];

  /** The step that made a part type, or undefined for a type no observed step made. */
  ownerOf(typeId: string): string | undefined {
    return this.owners.get(typeId);
  }

  /**
   * Record what one step did to the part types: a new type belongs to the step that made it; a type another
   * step made that this step changed or removed is a rewrite. Returns this step's rewrites.
   */
  observe(step: string, pass: number, before: Elements, after: Elements): readonly TypeRewrite[] {
    const found: TypeRewrite[] = [];
    for (const [id, el] of Object.entries(after)) {
      if (el.kind !== "part_type") continue;
      const was = before[id];
      const owner = this.owners.get(id);
      if (was === undefined || was.kind !== "part_type") {
        if (owner === undefined) this.owners.set(id, step);
        else if (owner !== step) found.push({ typeId: id, owner, by: step, change: "saved", pass });
        continue;
      }
      if (owner !== undefined && owner !== step && was !== el && content(was) !== content(el)) {
        found.push({ typeId: id, owner, by: step, change: "saved", pass });
      }
    }
    for (const [id, was] of Object.entries(before)) {
      if (was.kind !== "part_type" || after[id]?.kind === "part_type") continue;
      const owner = this.owners.get(id);
      if (owner !== undefined && owner !== step) found.push({ typeId: id, owner, by: step, change: "deleted", pass });
    }
    this.rewrites.push(...found);
    return found;
  }
}

/** One line per rewrite, for the chain report. */
export function rewriteLine(r: TypeRewrite): string {
  return `part type ${r.typeId}: made by ${r.owner}, ${r.change} by ${r.by}${r.pass === 2 ? " (pass 2)" : ""}`;
}
