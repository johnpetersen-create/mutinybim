import { classificationTable, readCode, type ClassificationAssignment } from "@permitzip/bim-kernel";
import { str255 } from "./labels";
import { $, list, str, type StepGraph, type StepRef } from "./step";

/**
 * Classification codes in an IFC export (#2145): one IfcClassification per system the file uses, one
 * IfcClassificationReference per code, and one IfcRelAssociatesClassification per code naming every object that
 * carries it. A type's codes go on its type object and an instance's own codes on the occurrence.
 *
 * Only what the person stored is written. A system's Name is its label and its Edition its version when a loaded
 * list holds it; otherwise the Name is the stored system id and the Edition is left empty. A code's Name is its title
 * only when a loaded list holds that code. The list's licence note stays in MutinyBIM and is never written.
 */

export interface ClassificationCounts {
  /** IfcClassification entities: one per system used. */
  readonly classificationSystems: number;
  /** IfcClassificationReference entities: one per system and code used. */
  readonly classificationReferences: number;
  /** Occurrences and type objects tied to at least one code. */
  readonly classifiedObjects: number;
}

interface CodeRef {
  readonly system: string;
  readonly code: string;
  readonly ref: StepRef;
  readonly members: StepRef[];
  readonly seen: Set<number>;
}

export class ClassificationWriter {
  private readonly systems = new Map<string, StepRef>();
  private readonly codes = new Map<string, CodeRef>();
  private readonly owners = new Set<number>();

  constructor(private readonly g: StepGraph) {}

  private systemRef(system: string): StepRef {
    const known = this.systems.get(system);
    if (known) return known;
    const def = classificationTable().byId.get(system);
    // Source, Edition, EditionDate, Name, Description, Specification (IFC4: Location), ReferenceTokens.
    const ref = this.g.add("IFCCLASSIFICATION", [$, def ? str255(def.version) : $, $, str255(def ? def.label : system), $, $, $]);
    this.systems.set(system, ref);
    return ref;
  }

  /** Ties each code to an object (an occurrence or a type object); a code an object already has is not tied twice. */
  add(owner: StepRef, codes: readonly ClassificationAssignment[]): void {
    for (const c of codes) {
      const key = `${c.system}\u0000${c.code}`;
      let entry = this.codes.get(key);
      if (!entry) {
        const title = readCode(c.system, c.code).label;
        // Location, Identification, Name, ReferencedSource, Description, Sort.
        const ref = this.g.add("IFCCLASSIFICATIONREFERENCE", [$, str255(c.code), title ? str255(title) : $, this.systemRef(c.system), $, $]);
        entry = { system: c.system, code: c.code, ref, members: [], seen: new Set() };
        this.codes.set(key, entry);
      }
      if (entry.seen.has(owner.ref)) continue;
      entry.seen.add(owner.ref);
      entry.members.push(owner);
      this.owners.add(owner.ref);
    }
  }

  /** Writes the relationships, in code order, and says what was written. */
  finish(relGuid: (system: string, code: string) => string): ClassificationCounts {
    const sorted = [...this.codes.values()].sort((a, b) => (a.system < b.system ? -1 : a.system > b.system ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    for (const c of sorted) {
      this.g.add("IFCRELASSOCIATESCLASSIFICATION", [str(relGuid(c.system, c.code)), $, $, $, list(c.members), c.ref]);
    }
    return { classificationSystems: this.systems.size, classificationReferences: this.codes.size, classifiedObjects: this.owners.size };
  }
}
