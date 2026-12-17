import { plannedServiceLink, serviceLinkCommandSchema } from "../connections/commands";
import { sourceTradeOf } from "../connections/model";
import { linkAdapterId, type ServiceLink } from "../connections/types";
import type { BimElement, ElementId, PartInstance } from "../types";
import type { ImportGroupContext, ImportRuleDef } from "./rule-point";
import type { ImportGroup, ImportRuleResult } from "./types";

/**
 * Served-from links from a linked model (round 9 I9). The file writes a link
 * as a group: one member feeds the others. The rule makes the link the way
 * `create_service_link` makes one, with that command's own checks, so a link
 * that comes in is one the link commands go on working on; a group the
 * command would refuse stays out, with the command's reason. A link names
 * its source and members and each of them names it back, so once the rule
 * has answered, `closeLinks` writes the names on those records.
 */

const fail = (reason: string): ImportRuleResult => ({ ok: false, reason });

/** Names a reason spells out before "and N more". */
const NAMES_SHOWN = 3;

function listed(names: readonly string[]): string {
  const shown = names.length > NAMES_SHOWN ? [...names.slice(0, NAMES_SHOWN), `${names.length - NAMES_SHOWN} more`] : names;
  return shown.length <= 1 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/**
 * The records a link's check reads, by id: the parts, their types and levels, the links they already feed or are
 * served by, those links' own parts, and the chain of links that serves them up to its top. A few records per link
 * and one per step up, so planning stays O(members + depth) however large the file.
 */
function recordsAround(ctx: ImportGroupContext, parts: readonly PartInstance[]): Record<string, BimElement> {
  const out: Record<string, BimElement> = {};
  const add = (id: ElementId): BimElement | undefined => {
    const have = out[id];
    if (have) return have;
    const record = ctx.record(id);
    if (record) out[id] = record;
    return record;
  };
  const addPart = (part: PartInstance) => {
    out[part.id] = part;
    add(part.typeId);
    add(part.levelId);
  };
  for (const part of parts) {
    addPart(part);
    for (const linkId of [...(part.feeds ?? []), ...Object.values(part.served ?? {})]) {
      const link = add(linkId);
      if (link?.kind !== "service_link") continue;
      for (const id of [link.source.elementId, ...link.members.map((m) => m.elementId)]) {
        const other = add(id);
        if (other?.kind === "part") addPart(other);
      }
    }
  }
  // What serves each of them, and what serves that, all the way up: the command follows that chain to refuse a link
  // that would close a ring, and a ring closed several links up must be refused here as it is on the whole model.
  const seen = new Set<ElementId>();
  const above = [...parts];
  for (let part = above.pop(); part; part = above.pop()) {
    if (seen.has(part.id)) continue;
    seen.add(part.id);
    for (const linkId of Object.values(part.served ?? {})) {
      const link = add(linkId);
      const source = link?.kind === "service_link" ? add(link.source.elementId) : undefined;
      if (source?.kind !== "part") continue;
      addPart(source);
      above.push(source);
    }
  }
  return out;
}

/** `value` at a dotted path of `into` (`a.b` sets `into.a.b`). */
function setAt(into: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  let at = into;
  for (const key of keys.slice(0, -1)) {
    const next = at[key];
    const child: Record<string, unknown> = typeof next === "object" && next !== null && !Array.isArray(next) ? { ...(next as Record<string, unknown>) } : {};
    at[key] = child;
    at = child;
  }
  const last = keys[keys.length - 1];
  if (last !== undefined) at[last] = value;
}

/** The command whose arguments a link's own values are written through; `create_service_link` takes the same ones. */
const VALUES_COMMAND = "edit_service_link";

const serviceLink: ImportRuleDef = {
  id: "kernel.service_link",
  label: "Served-from links",
  forKinds: ["service_link"],
  convert: () => fail("the file writes these as groups, not as things placed in the building"),
  convertGroup(group: ImportGroup, ctx: ImportGroupContext): ImportRuleResult {
    const said = group.link ?? null;
    const nameOf = (sourceId: string): string => {
      const product = ctx.product(sourceId);
      return product?.tag?.trim() || product?.name?.trim() || sourceId;
    };
    const partOf = (sourceId: string): PartInstance | null => {
      const record = ctx.converted(sourceId);
      return record?.kind === "part" ? record : null;
    };
    const memberIds = (group.memberIds ?? []).filter((id) => id !== said?.sourceId);
    if (said?.sourceId && !partOf(said.sourceId)) return fail(`${nameOf(said.sourceId)}, which feeds it, didn't come in as a part`);
    const stayed = memberIds.filter((id) => !partOf(id));
    if (stayed.length > 0) return fail(`${memberIds.length === 1 ? "the one thing" : `${stayed.length} of the ${memberIds.length} things`} on it didn't come in as ${stayed.length === 1 ? "a part" : "parts"} (${listed(stayed.map(nameOf))})`);
    let parts = memberIds.flatMap((id) => partOf(id) ?? []);
    let source = said?.sourceId ? partOf(said.sourceId) : null;
    const records = recordsAround(ctx, source ? [source, ...parts] : parts);
    if (!source) {
      // A file another tool wrote doesn't say which member feeds the others: the one member that can feed anything here.
      if (parts.length === 0) return fail("the file puts nothing in it");
      const able = parts.filter((part) => sourceTradeOf(records, part) !== null);
      const [only, ...more] = able;
      if (!only) return fail("the file doesn't say which of the things in it feeds the others, and none of them can feed anything as they came in");
      if (more.length > 0) return fail(`the file doesn't say which of the things in it feeds the others, and ${able.length} of them could`);
      source = only;
      parts = parts.filter((part) => part.id !== only.id);
    }
    const from = source;
    const base = {
      type: "create_service_link" as const,
      linkId: ctx.idFor(group.sourceId),
      sourceId: from.id,
      ...(said && said.positions.length > 0 ? { positions: [...said.positions] } : {}),
      ...(said?.adapter ? { adapter: said.adapter } : {}),
      ...(said?.role ? { role: said.role } : {}),
      ...(said?.sourcePort ? { sourcePort: said.sourcePort } : {}),
      // Listed once the rest is read: the command's schema holds one request to so many members, and a link may have
      // more (members are added to one over several requests), so the whole membership isn't put through that limit.
      members: [],
      description: (group.name ?? "").trim().slice(0, 120),
    };
    // The link's own values the file carries, each through the argument its field is written by.
    const withValues: Record<string, unknown> = { ...base };
    const left: string[] = [];
    for (const field of ctx.written(group, VALUES_COMMAND)) {
      if (field.value === null) left.push(field.label.toLowerCase());
      else setAt(withValues, field.argument, field.value);
    }
    let command = serviceLinkCommandSchema.safeParse(withValues);
    if (!command.success) {
      // A value the command wouldn't take from a person either: the link comes in without the file's values.
      for (const field of ctx.written(group, VALUES_COMMAND)) if (field.value !== null) left.push(field.label.toLowerCase());
      command = serviceLinkCommandSchema.safeParse(base);
    }
    if (!command.success || command.data.type !== "create_service_link") return fail("the file's values for it aren't ones a link here can have");
    // Every member is still checked, as the command checks each one it is given.
    // The connector of each member the file names (its port first, then its id), so a member with several can be served.
    const sourceOfPart = new Map<string, string>();
    for (const id of memberIds) {
      const part = partOf(id);
      if (part) sourceOfPart.set(part.id, id);
    }
    const connectorFor = (part: PartInstance): string | null => {
      const sourceId = sourceOfPart.get(part.id);
      if (!sourceId) return null;
      const port = said?.memberPorts?.[sourceId];
      const viaPort = port ? (ctx.connectorOf?.(sourceId, port) ?? null) : null;
      if (viaPort) return viaPort;
      // An id is only taken when the part came in with a connector of that id; otherwise the command picks, as before.
      const named = said?.memberConnectors?.[sourceId];
      const type = records[part.typeId] ?? ctx.record(part.typeId);
      return named && type?.kind === "part_type" && type.definition.connectors.some((c) => c.id === named) ? named : null;
    };
    const members = parts.map((part) => {
      const connector = connectorFor(part);
      return connector ? { elementId: part.id, connector } : { elementId: part.id };
    });
    const made = plannedServiceLink(records, { ...command.data, members });
    if (!made.ok) return fail(made.message);
    const link = made.link;
    if (said?.adapter && said.adapter !== linkAdapterId(link)) return fail(`the file says it belongs to the ${said.adapter} network, and what feeds it here is ${linkAdapterId(link)}`);
    if (said?.role && said.role !== link.role) return fail(`the file calls it a ${said.role.replace(/_/g, " ")}, and with what is on it here it would be a ${link.role.replace(/_/g, " ")}`);
    if (said?.sourcePort && said.sourcePort !== link.source.port) return fail(`the file feeds it from an output named "${said.sourcePort}", which ${nameOf(said.sourceId ?? "") || "its source"} doesn't have here`);
    const label = link.description || group.sourceId;
    if (left.length > 0) ctx.note(`${label}: its ${listed([...new Set(left)])} ${left.length === 1 ? "wasn't" : "weren't"} brought in (the file's value couldn't be read as one a link here takes); set ${left.length === 1 ? "it" : "them"} again`);
    if (!said?.sourceId) ctx.note(`${label}: the file doesn't say what feeds it, so it was taken to be ${from.mark || "the one thing in it that can feed the others"}; change it if that is wrong`);
    const record: ServiceLink = { ...link, provenance: ctx.provenance(group) };
    return { ok: true, records: [record] };
  },
};

export const KERNEL_LINK_IMPORT_RULES: readonly ImportRuleDef[] = [serviceLink];

export interface CloseLinksInput {
  /** A record of the plan as it stands now. */
  record(id: ElementId): BimElement | undefined;
  /** Put a record with a name added in place of the one with its id. */
  replace(record: BimElement): void;
}

/**
 * Write the links among `records` on the records they name: what feeds a link lists it, and each thing it serves
 * names it against its connector. All of them or none: when one can't take the name (it isn't a part of this plan,
 * or that connector is already served by another link), nothing is written and the reason comes back, so the
 * caller leaves the link out and no half-made link is ever planned.
 */
export function closeLinks(input: CloseLinksInput, records: readonly BimElement[]): string | null {
  const links = records.filter((r): r is ServiceLink => r.kind === "service_link");
  if (links.length === 0) return null;
  // Worked out on copies first, so a later link that can't be written leaves an earlier one unwritten too.
  const next = new Map<ElementId, PartInstance>();
  const partNow = (id: ElementId): PartInstance | null => {
    const have = next.get(id) ?? input.record(id);
    return have?.kind === "part" ? have : null;
  };
  for (const link of links) {
    const source = partNow(link.source.elementId);
    if (!source) return "what feeds it isn't a part that came in";
    if (!(source.feeds ?? []).includes(link.id)) next.set(source.id, { ...source, feeds: [...(source.feeds ?? []), link.id] });
    for (const member of link.members) {
      const part = partNow(member.elementId);
      if (!part) return "something on it isn't a part that came in";
      const have = part.served?.[member.connector];
      if (have !== undefined && have !== link.id) return `${part.mark || "one of the things on it"} is already on another link the file has`;
      next.set(part.id, { ...part, served: { ...(part.served ?? {}), [member.connector]: link.id } });
    }
  }
  for (const part of next.values()) input.replace(part);
  return null;
}
