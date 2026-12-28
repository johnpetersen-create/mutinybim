// SPDX-License-Identifier: Apache-2.0
/** Every read slot on the server is taken. It says nothing about the link that was asked for. */
export class ReadersBusy extends Error {
  constructor() { super("Reference readers busy."); }
}
/** The answer to a run that found the server busy: no link is named, because none is at fault. */
export const LINKED_READS_BUSY = "The server is busy reading other linked models, so none were read here. Linked clashes are unverified. Run it again in a minute.";
