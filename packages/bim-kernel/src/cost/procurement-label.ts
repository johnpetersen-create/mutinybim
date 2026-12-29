// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/** A name a procurement plan accepts for an id, revision or source line: 1 to 240 characters, no space at either end, no control characters. */
export const procurementLabel = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
