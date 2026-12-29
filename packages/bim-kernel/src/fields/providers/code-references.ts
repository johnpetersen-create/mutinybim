// SPDX-License-Identifier: Apache-2.0
import { ruleCitationLabel, type RuleRecord } from "../../graph/types";
import type { FieldProvider } from "../../registry/types";
import { locked, textOrNull, type ProviderField } from "./support";

/** Public fields only. Never walk an arbitrary path on a record containing party notes. */
function column(path: string, label: string, value: (r: RuleRecord) => string | undefined): ProviderField {
  return {
    path, label, classes: ["doc.code_reference"], group: "Identity", valueType: "text",
    writer: locked("Edit the code reference to change this value."),
    read: (el) => {
      if (el.kind !== "rule") return null;
      const text = value(el.rule);
      return typeof text === "string" ? textOrNull(text) : null;
    },
  };
}

export const CODE_REFERENCE_FIELDS: FieldProvider = {
  id: "code_references",
  fields: [
    column("rule_id", "Rule ID", (r) => r.ruleId),
    column("citation", "Citation", (r) => ruleCitationLabel(r.citation)),
    column("instrument", "Instrument", (r) => r.citation.instrument),
    column("edition", "Edition", (r) => r.citation.edition),
    column("section", "Section", (r) => r.citation.section),
    column("jurisdiction", "Jurisdiction", (r) => r.citation.jurisdiction),
    column("adopted_as", "Adopted as", (r) => r.citation.adoptedAs),
    column("title", "Title", (r) => r.title),
    column("summary", "Summary", (r) => r.summary),
    column("discipline", "Discipline", (r) => r.discipline),
    column("verification", "Reference verification", (r) => r.verification.status),
    column("scope", "Scope", (r) => r.scope),
    column("anchors", "Explicit anchors", (r) => r.appliesAt?.anchors?.map((a) => a.id === null ? a.kind : `${a.kind} ${a.id}`).join(", ")),
    column("stages", "Stages", (r) => r.appliesAt?.stages?.join(", ")),
  ],
};
