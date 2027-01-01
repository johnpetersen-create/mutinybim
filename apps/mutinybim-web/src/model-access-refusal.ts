// SPDX-License-Identifier: Apache-2.0
export class ModelAccessRefusal extends Error {
  constructor(readonly status: number, readonly words: string) { super(words); }
}
