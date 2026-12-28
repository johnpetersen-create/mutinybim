import { preparePublicationReview, type Command, type ModelState, type PublicationClaim } from "@permitzip/bim-kernel";

// Synthetic fixture bytes: "Synthetic showcase project brief revision 02".
const source = { documentId: "showcase-synthetic-brief", revision: "02", locator: { kind: "page" as const, page: 2 },
  digest: "sha512:db81bf50961cf1a17e6a0e669d00237d714380725e220f05383143e56713d63798afa8543a74761c96bf8769ded3292b3d834f83ba003a4bda982ea3ea10ec45" };
const claims: readonly PublicationClaim[] = [
  { field: "client_address", state: "masked", source },
  { field: "site_location", state: "confirmed", source, value: "Fictional Parcel West", use: "draft-paper", reviewRef: "showcase-site-review" },
  { field: "official_contact", state: "confirmed", source, value: "Internal contact example", use: "registry-only", reviewRef: "showcase-contact-review" },
  { field: "contract_id", state: "unconfirmed", source, aliasOf: "drawing_project_code" },
  { field: "drawing_project_code", state: "confirmed", source, value: "SAMPLE-A17", use: "draft-paper", reviewRef: "showcase-sheet-review" },
];

export function publicationMetadataShowcaseCommands(model: ModelState): readonly Command[] {
  const { report } = preparePublicationReview(model, { claims, draft: { number: "G-704", name: "PUBLICATION METADATA REVIEW" } });
  const { draft } = report;
  if (!draft) throw new Error("showcase: G-704 needs the publication draft it prints");
  const sheetId = "sheet-g704-publication-review";
  const paragraph = (text: string, bold = false) => ({ runs: [{ text, bold }] });
  return [
    { type: "create_sheet", sheetId, number: "G-704", name: "PUBLICATION METADATA REVIEW", discipline: "general", group: "Coordination",
      sortOrder: 704, fields: { ...draft.fields, issue_purpose: "DRAFT / NOT ISSUED" },
    },
    { type: "create_text_note", itemId: "note-g704-publication-review", ownerId: sheetId, width: 445, textSize: 4, at: { x: 90, y: 112 },
      paragraphs: [paragraph("SYNTHETIC PUBLICATION DRAFT  /  NOT ISSUED", true),
        paragraph("Native draft title block fields come from these source-reviewed facts. This sheet does not issue a package."),
        paragraph(`Physical site for this draft: ${draft.fields.address}`),
        ...report.fields.map(({ label, state }) => paragraph(`${label}: ${state}`)),
        paragraph("Client address is withheld. The drawing project code is not substituted for the unconfirmed contract identifier."),
        paragraph("The contact is registry-only and never printed. The physical site and drawing code are approved for this draft."),
      ],
    },
  ];
}
