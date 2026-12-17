# Exchange a native question without sharing its model

The script kit can prepare a portable JSON packet for a saved question, one
of its native subject elements, and a reviewed PDF page already pinned to
that question. Manually hand off the JSON through your usual channel. The
kit does not send anything, include a document file or grant source access.

1. Read the question and its subject. Choose the zero-based PDF evidence
   index on the question. Use `documents.prepareQuestionExchange` with that
   selection and explicitly approved public wording. Retain the returned
   packet digest separately. The packet does not copy the question's native
   text, private notes, internal PDF asset key or complete evidence list.
2. The recipient uses `documents.prepareQuestionExchangeResponse` with the
   exact received JSON, their display name, and a public reply. They do not
   need the original model. The display name is a claim, not a signature.
3. Back in the original model, read the question and its subject. Include
   both `question_answer` and `question_reply` in `reads.kinds`. For a wall,
   use `reads: { kinds: ["question", "wall", "question_answer", "question_reply"] }`.
   The preview counts answers and replies together to assign the next reply
   ID and checks existing replies for duplicates. Pass the packet, response,
   and independently retained `expectedPacketDigest` to
   `documents.attachQuestionExchangeResponse`. Review the reply before applying.

The native command rechecks the packet, response, question version, subject
version and PDF digest with its exact page and locator at apply. An edit
elsewhere in the model does not make an otherwise current packet stale.
An already attached response produces no second reply. The authenticated
local actor is the thread author and the claimed remote name is visible in
the reply text. Attaching evidence never answers or closes the question or
approves its subject.

This verifies the saved evidence pin, not the physical PDF file or the
identity of the person who sent the JSON. It is not a BCF importer.
