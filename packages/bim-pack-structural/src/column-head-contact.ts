// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, COLUMN_NOTCH_SIDES, draftElements, finish, guard, isLiveElement, refuse, surfaceFaceRow, TrackedReader,
  type ElementKindItem, type StoredAddOnElement,
} from "@permitzip/bim-kernel";
import type { PackCommandDef } from "@permitzip/bim-pack/runtime";

export const COLUMN_HEAD_CONTACT = "struct.column_head_contact";
export const CREATE_COLUMN_HEAD_CONTACT = "struct.create_column_head_contact";

export const MEMBER_JOINT_KINDS = ["flush_bearing", "notch", "clearance", "connector"] as const;
export type MemberJointKind = (typeof MEMBER_JOINT_KINDS)[number];

export const MEMBER_LOWER_FACES = ["head", "notch_seat", "top"] as const;
export type MemberLowerFace = (typeof MEMBER_LOWER_FACES)[number];

export const MEMBER_UPPER_FACES = ["underside"] as const;
export type MemberUpperFace = (typeof MEMBER_UPPER_FACES)[number];

const id = z.string().trim().min(1).max(200);

const notchSchema = z.object({
  side: z.enum(COLUMN_NOTCH_SIDES),
  widthMm: z.number().finite().positive(),
  depthMm: z.number().finite().positive(),
  slopeSeat: z.boolean().optional(),
}).strict();

const connectorSchema = z.object({
  specification: z.string().trim().min(1).max(200),
  partId: id.optional(),
}).strict();

const fields = {
  id,
  columnId: id,
  targetId: id,
  clearanceMm: z.number().finite().nonnegative().optional(),
  toleranceMm: z.number().finite().nonnegative().optional(),
  jointKind: z.enum(MEMBER_JOINT_KINDS).optional(),
  lowerFace: z.enum(MEMBER_LOWER_FACES).optional(),
  upperFace: z.enum(MEMBER_UPPER_FACES).optional(),
  notch: notchSchema.optional(),
  connector: connectorSchema.optional(),
};

const command = z.object({ type: z.literal(CREATE_COLUMN_HEAD_CONTACT), ...fields }).strict();
// Remember which kinds must be present in a partial read before declaring a member missing.
const record = z.object({
  kind: z.literal(COLUMN_HEAD_CONTACT),
  ...fields,
  lowerKind: id.optional(),
  targetKind: id,
  connectorPartKind: id.optional(),
});

export type MemberJointNotch = z.output<typeof notchSchema>;
export type MemberJointConnector = z.output<typeof connectorSchema>;
export type ColumnHeadContact = z.output<typeof record>;

declare module "@permitzip/bim-kernel/types" {
  interface AddOnElementTypes { "struct.column_head_contact": StoredAddOnElement<ColumnHeadContact> }
}
type CreateColumnHeadContactCommand = z.output<typeof command>;
declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes { [CREATE_COLUMN_HEAD_CONTACT]: CreateColumnHeadContactCommand }
}

export function readColumnHeadContact(el: object): ColumnHeadContact | null {
  const result = record.safeParse(el);
  return result.success ? result.data : null;
}

export function effectiveJointKind(c: ColumnHeadContact): MemberJointKind {
  if (c.jointKind) return c.jointKind;
  if (c.notch) return "notch";
  if (c.connector) return "connector";
  if ((c.clearanceMm ?? 0) > 0) return "clearance";
  return "flush_bearing";
}

export function effectiveLowerFace(c: ColumnHeadContact): MemberLowerFace {
  if (c.lowerFace) return c.lowerFace;
  if (effectiveJointKind(c) === "notch") return "notch_seat";
  return (c.lowerKind ?? "column") === "beam" ? "top" : "head";
}

export const COLUMN_HEAD_CONTACT_ROW: ElementKindItem = {
  kind: COLUMN_HEAD_CONTACT,
  label: "Explicit member bearing or joint contact",
  nature: "intent",
  upgrade: { newForOlderPeers: true },
  read: el => readColumnHeadContact(el) ? { ok: true } :
    { ok: false, reason: "Name the two members, participating faces and intended joint or clearance." },
};

export function acceptsLower(kind: string): boolean {
  return kind === "column" || kind === "beam";
}

export function acceptsUnderside(kind: string): boolean {
  return kind === "beam" || kind === "slab" || surfaceFaceRow(kind)?.role === "roof";
}

export const COLUMN_HEAD_CONTACT_COMMAND: PackCommandDef = {
  type: CREATE_COLUMN_HEAD_CONTACT,
  schema: command,
  execute(model, input) {
    return guard(() => {
      const parsed = command.safeParse(input);
      if (!parsed.success) refuse("invalid_value", "Name a lower column or beam and an upper beam, roof or slab. Use zero or a positive clearance and tolerance in millimetres.");
      const { id, columnId, targetId, clearanceMm, toleranceMm, jointKind, lowerFace, upperFace, notch, connector } = parsed.data;
      if (columnId === targetId) refuse("invalid_value", "Choose two distinct members for a joint.");
      const reader = new TrackedReader(model);
      const key = asElementId(id);
      if (reader.find(key)) refuse("already_exists", "Choose another contact ID.", [key]);
      const lower = reader.get(asElementId(columnId));
      if (!isLiveElement(lower)) refuse("element_not_found", "Choose an existing lower member.");
      if (!acceptsLower(lower.kind)) refuse("wrong_kind", "Choose a column or beam for the lower member.", [lower.id]);
      const target = reader.get(asElementId(targetId));
      if (!isLiveElement(target)) refuse("element_not_found", "Choose an existing upper member.");
      if (!acceptsUnderside(target.kind)) refuse("wrong_kind", "Choose a beam, roof or flat slab above this member.", [target.id]);

      const resolvedKind: MemberJointKind = jointKind ?? (notch ? "notch" : connector ? "connector" : (clearanceMm ?? 0) > 0 ? "clearance" : "flush_bearing");
      if (resolvedKind === "notch") {
        if (lower.kind !== "column") refuse("wrong_kind", "A notch joint requires a vertical column or post as the lower member.", [lower.id]);
        if (!notch) refuse("invalid_value", "Specify explicit notch side, width and depth for a notch joint; notches are never inferred.");
      }
      if (resolvedKind === "clearance" && !(clearanceMm !== undefined && clearanceMm > 0)) {
        refuse("invalid_value", "A deliberate clearance joint requires a positive clearance distance.");
      }
      if (resolvedKind === "connector" && !connector) {
        refuse("invalid_value", "Specify the connector explicitly for a connector joint; fasteners are never inferred.");
      }
      if (lowerFace === "notch_seat" && lower.kind !== "column") {
        refuse("wrong_kind", "Only a vertical column or post has a notch_seat face.", [lower.id]);
      }

      let connectorPartKind: string | undefined;
      if (connector?.partId) {
        const part = reader.get(asElementId(connector.partId));
        if (!isLiveElement(part)) refuse("element_not_found", `Referenced connector element "${connector.partId}" does not exist.`);
        connectorPartKind = part.kind;
      }

      const working = draftElements(model.elements);
      working[key] = {
        kind: COLUMN_HEAD_CONTACT, id: key, version: 0, authoredRev: {},
        columnId, targetId, targetKind: target.kind,
        ...(lower.kind !== "column" ? { lowerKind: lower.kind } : {}),
        ...(clearanceMm !== undefined && { clearanceMm }),
        ...(toleranceMm !== undefined && { toleranceMm }),
        ...(jointKind !== undefined && { jointKind }),
        ...(lowerFace !== undefined && { lowerFace }),
        ...(upperFace !== undefined && { upperFace }),
        ...(notch !== undefined && { notch }),
        ...(connector !== undefined && { connector }),
        ...(connectorPartKind !== undefined && { connectorPartKind }),
        ...(lower.partition && { partition: lower.partition }),
      };
      const summaryLine = lower.kind === "column" && !jointKind && !notch && !connector
        ? `Marked the head of column ${columnId} for a contact check against ${targetId}.`
        : `Defined ${resolvedKind.replace("_", " ")} joint ${id} between ${lower.kind} ${columnId} (${lowerFace ?? (resolvedKind === "notch" ? "notch_seat" : lower.kind === "beam" ? "top" : "head")}) and ${target.kind} ${targetId} (${upperFace ?? "underside"}).`;
      return finish(reader, working, [key], [], () => [], {
        summary: [summaryLine],
      });
    });
  },
};
