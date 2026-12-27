// SPDX-License-Identifier: Apache-2.0
import { proposalChecksApart } from "@permitzip/bim-mcp";
import { hostedChecks } from "../../src/hosted-checks";
import { createLocalWebStorage, type WebStorageContext } from "../../src/web-storage";

/** The real storage, whose branch checks run however little memory the machine running the tests has free. */
export const roomyStorage = (context: WebStorageContext) => createLocalWebStorage(context, undefined, undefined,
  hostedChecks((model, input, signal) => proposalChecksApart(model, input, signal, () => null)));
