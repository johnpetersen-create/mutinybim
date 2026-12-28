import { skinFileSourceSchema, SKIN_FILE_LIMITS } from "@permitzip/bim-kernel";
import { z } from "zod";
import { text } from "../item-base";
import { PART_TYPE_KEY_PATTERN } from "./part-type";

/**
 * A list of figures offered by name: people and other characters whose files
 * a host keeps and gives out when somebody is placed. It is data. This repo
 * has one, and an organization offers its own by giving its host another.
 */

const color = z.string().regex(/^#[0-9a-f]{6}$/i, "a color such as #c48d76");
/** Plain colours only, as whoever walks gets them before the figure itself. */
export const figureHandsSchema = z.looseObject({
  hand: color,
  /** Absent: the arm is as the hand is. */
  sleeve: color.optional(),
  /** `skin` is a bare hand. Absent: a glove. */
  finish: z.enum(["skin", "glove"]).optional(),
});
export type FigureHands = z.infer<typeof figureHandsSchema>;

export const offeredFigureSchema = z.looseObject({
  /** The part type a script places: `equipment.place(ctx, { type: "people.casual-woman", … })`. */
  id: z.string().regex(PART_TYPE_KEY_PATTERN, "a part type id such as people.casual-woman"),
  name: text(200),
  /** Of the character file. It is kept under this name and checked against it. */
  digest: z.string().regex(/^sha384:[0-9a-f]{96}$/, "sha384: and 96 hex digits"),
  bytes: z.number().int().positive().max(SKIN_FILE_LIMITS.bytes),
  /** Who made it and what they allow. The file says the same. */
  source: skinFileSourceSchema,
  /** Which of the file's movements it does when, such as still and walk. */
  motions: z.record(z.string().max(40), text(80)),
  /** The bone of its head, which then follows where it looks. */
  head: text(120).optional(),
  /** The hands somebody walking as this figure sees in front of them, in its own colours. Absent: plain gloves. */
  hands: figureHandsSchema.optional(),
});
export type OfferedFigure = z.infer<typeof offeredFigureSchema>;

export const FIGURE_LIST_FORMAT = "mutinybim-figures";
export const figureListSchema = z.looseObject({
  format: z.literal(FIGURE_LIST_FORMAT),
  version: z.literal(1),
  figures: z.array(offeredFigureSchema).max(500),
  /**
   * Who people look like in a walk when they chose nobody, by id: each keeps
   * one of these. A list that has it, even empty, also offers its figures to
   * everyone in a walk, guests included. The last list with one says who.
   */
  everyday: z.array(z.string().max(200)).max(16).optional(),
}).refine(({ figures }) => new Set(figures.map((f) => f.id)).size === figures.length, "Two figures in the list have the same id.");
export type FigureList = z.infer<typeof figureListSchema>;

/** The name of a figure's file in a folder or store: its digest's digits. */
export function figureFileName(digest: string): string {
  return `${digest.slice(digest.indexOf(":") + 1)}.mbskin`;
}

/** A list somebody gave this host, checked. Throws in words that say where it came from. */
export function readFigureList(text: string, from: string): FigureList {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`The list of figures in ${from} isn't JSON.`);
  }
  const read = figureListSchema.safeParse(data);
  if (!read.success) throw new Error(`The list of figures in ${from} can't be read: ${z.prettifyError(read.error)}`);
  return read.data;
}
