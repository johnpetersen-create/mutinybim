import { partDisciplines } from "../connections/trades";
import { disciplineCovers, disciplineLabel } from "../disciplines/registry";
import { disciplineOfCategory, readPartCategory } from "../parts";
import { partLabelOf } from "../routing/validate";
import { serviceById } from "../services/registry";
import type { BimElement, Discipline, PartInstance } from "../types";

/**
 * Which trade a placed part belongs to (`set_part_discipline`). A part takes
 * its category's discipline when it is placed, so one made in
 * another trade's category stood grey on its own sheet for good. This corrects
 * the one part. Its type, and what every other part of that category gets, stay.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** The discipline the part's category gives it; what null goes back to. */
export function categoryDisciplineOf(elements: Elements, part: PartInstance): Discipline {
  const type = elements[part.typeId];
  const raw = type?.kind === "part_type" ? type.definition.category : undefined;
  return disciplineOfCategory(raw === undefined ? "generic" : readPartCategory(raw)?.behavesAs ?? "generic");
}

/**
 * Why the part can't belong to a discipline, or null when it can. What it
 * connects to decides: a part with a water port belongs with water, or with its
 * wiring, never to a trade it has nothing of. Power alone settles nothing (every
 * trade's equipment is wired), so a part with no other connection may be anyone's.
 */
export function partDisciplineProblem(elements: Elements, part: PartInstance, discipline: Discipline): string | null {
  const own = part.partition?.discipline;
  const fallback = categoryDisciplineOf(elements, part);
  if (discipline === own || discipline === fallback) return null;
  // `partDisciplines` leads with the part's stored discipline, which is what is being questioned: stand in a neutral one, and read what follows it.
  const connects = partDisciplines(elements, { ...part, ...(part.partition ? { partition: { ...part.partition, discipline: "general" } } : {}) }).slice(1);
  if (connects.some((d) => d === discipline || disciplineCovers(d, discipline) || disciplineCovers(discipline, d))) return null;
  if (connects.every((d) => d === serviceById("power")?.discipline)) return null;
  const words = [...new Set([...connects, fallback])].map((d) => disciplineLabel(d));
  return `${partLabelOf(elements, part)} can't belong to ${disciplineLabel(discipline)}: what it connects to makes it ${words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}` : words[0]}`;
}
