// SPDX-License-Identifier: Apache-2.0

/** A name that can't be an object key (see object-key.ts for the rules). */
export class InvalidObjectKey extends Error {
  /** Stable tag for matching this failure. */
  readonly _tag = "InvalidObjectKey" as const;

  /**
   * @param key - The refused name, as given.
   * @param reason - Why it was refused, in plain words.
   */
  constructor(
    /** The refused name, as given. */
    readonly key: string,
    /** Why it was refused, in plain words. */
    readonly reason: string,
  ) {
    super(`"${key}" can't be a stored file's name: ${reason}.`);
    this.name = "InvalidObjectKey";
  }
}

/** What a store was doing when it failed. */
export type ObjectStoreOperation = "put" | "head" | "get" | "list" | "delete" | "deletePrefix" | "signReadUrl";

const VERB: Record<ObjectStoreOperation, string> = {
  put: "store",
  head: "read",
  get: "read",
  list: "list",
  delete: "remove",
  deletePrefix: "remove",
  signReadUrl: "sign a link to",
};

/** A store couldn't do what it was asked: the disk, the network or the bucket failed or refused. */
export class ObjectStoreUnavailable extends Error {
  /** Stable tag for matching this failure. */
  readonly _tag = "ObjectStoreUnavailable" as const;

  /**
   * @param operation - What the store was doing.
   * @param key - The key or folder it was working on.
   * @param backend - Which kind of store failed (`disk`, `s3`, …).
   * @param detail - A safe summary of the failure: a status, an error code. Never a credential or signed URL.
   * @param cause - The underlying error, when there was one.
   */
  constructor(
    /** What the store was doing. */
    readonly operation: ObjectStoreOperation,
    /** The key or folder it was working on. */
    readonly key: string,
    /** Which kind of store failed (`disk`, `s3`, …). */
    readonly backend: string,
    /** A safe summary of the failure. */
    readonly detail: string,
    cause?: unknown,
  ) {
    super(`The file store couldn't ${VERB[operation]} "${key || "/"}": ${detail}.`, cause === undefined ? undefined : { cause });
    this.name = "ObjectStoreUnavailable";
  }
}

/** An object is larger than the caller would read whole. */
export class ObjectTooLarge extends Error {
  /** Stable tag for matching this failure. */
  readonly _tag = "ObjectTooLarge" as const;

  /**
   * @param key - The object's key.
   * @param sizeBytes - How large it is.
   * @param maxBytes - The most the caller would read.
   */
  constructor(
    /** The object's key. */
    readonly key: string,
    /** How large it is. */
    readonly sizeBytes: number,
    /** The most the caller would read. */
    readonly maxBytes: number,
  ) {
    super(`"${key}" is ${sizeBytes} bytes, more than the ${maxBytes} this reads whole.`);
    this.name = "ObjectTooLarge";
  }
}

/** The known failures every store operation shares (`getBytes` can also fail with `ObjectTooLarge`). */
export type ObjectStoreError = InvalidObjectKey | ObjectStoreUnavailable;
