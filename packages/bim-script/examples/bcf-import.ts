// SPDX-License-Identifier: Apache-2.0
/**
 * A BCF 3.0 file back from the coordination tool, read into a preview and
 * applied for approval. Each topic maps to a question by its GUID: the one an
 * earlier import stored, or the one the bcf export gave the question.
 * Otherwise it becomes a new question on the elements its IFC GlobalIds match
 * (by the IFC export's rules, in the project the exports used). GlobalIds
 * this model doesn't have are named, never dropped. A comment already in a
 * question's thread is not added again, and a status the file changed is
 * reported but never applied.
 *
 * On Showcase this file is the tool's second one: a new comment on the D104
 * closer question sheet G-982 lists (and a Closed status, reported), a reply
 * on RFI-104, a new topic on door D105 that names a sprinkler main Showcase
 * doesn't have, a topic only about the consultant's own duct (left out, with
 * why), and an entry with an unsafe path (named in problems, not read).
 *
 * Pass a real file as its bytes or base64 instead of SAMPLE_BCF. The script
 * changes nothing until the person approves the preview.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- bcf-import --showcase`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

/** The .bcf file's base64: synthetic, made for Showcase project "showcase". */
const SAMPLE_BCF = [
  "UEsDBBQAAAgIAAAAIQD6OoKEOAAAAEAAAAALAAAAYmNmLnZlcnNpb26zsa/IzVEoSy0qzszPs1Uy1DNQUkjNS85PycxLt1UKDXHT",
  "tVCyt7MJgyhQgNKeKbZKxnoGSvp2AFBLAwQUAAAICAAAACEAVR76Jv0BAACsAwAALwAAADhkM2MxZjBlLTVhN2ItNGMyMS05ZTRm",
  "LTFiMmMzZDRlNWY2MC9tYXJrdXAuYmNmjZNNb9swDIbv+xWEThsGxZLtOB9TVGTJ+oG1QLF62K6yRNdabSuQlSzdrx/iJk2C7rCT",
  "KJovzYevLS62TQ0b9J117YzwASOArXbGto8z8j2/pGNyId+JO+Wf1isprlEZ9FJc2hq7lwNuSn3v3S/UYUbYdtHgxny+/7atbv3P",
  "5z/z6/ZuSeCm+7IN6FtVz0jwaySRFNG+SXRomruV1XC1tmZGxibRvGRIh2pU0FTHnE4wLSkvYp2YFIdlxgj0ivx5hTOyqFVX7TMP",
  "QYV1t8u5Dg2RIrehRtlfPRRe6ScMoHcK7OC3DRWECmHJWQqlVw1ChcqI6EUmFh5VsK5dqoAyZnFGeUzjLGeTKWNTxj4yPmVMRGd1",
  "r6r5OlTOy68DuAkO3mvnvLFt/+jDUbOvEvOus48tmtzJudeVDaiDiE6yYomd9na1E8kHxBZs209/2hgaZ7AGFeAWN1gDH4joVCcW",
  "rmmwDd1rtF97XGZqYjijSZFqmpoh0nE5YpTzOE6SNB0Os4xIcb4JlvN0mpxu4mUDZ+QiOiDu3yjz3dDnllQ2dD3M0QUonkEVbh0g",
  "YdA0AxEd9CfROUSiRgXDmNNUDw1NMSvpRI05PSKMRm8g3tr5XxA/EBq3QdNPfcBId5N+glWNqtsZ05bWN31FT2QwKFv/myQ6OhP1",
  "37IU0f7n+wtQSwMEFAAACAgAAAAhANUAFVWdAQAAmQIAAC8AAAAyODdiZTY1OC01NjcxLTUwNTYtODBjZS01M2NmOGIwZGIxNmEv",
  "bWFya3VwLmJjZm1SXW/bMAx8368Q9NRhkC07/mogq/DiZQ22YkXnYXu1JabW5kiBJLdpf/2QxGlToE88kHekTiS72m0G9ADWKaNL",
  "HAUUI9DCSKXvS/yrWZICX/EP7Ka1/8YtZ9fQSrCcLdUA7hjQai1urfkLwpeY7hYbeJCfb+92/Xf75+m5utY3NUYr92Xnwep2KLG3",
  "I+CQs3BqEp6aNmarBPo6KlniuMg7yNKCpFkekZSmGSmoAJLOxLroqOyirMXooGietlDixdC6fsr89K0fXYl/bEFjzhrlB+B3yxWJ",
  "aIJqYyyq9+hRSd+z8FhmCwutV0bXrQce0zgjUUzirKGXc0rnlH6i0ZxSFr7hvaiq0ffG8m8BWnmDLoQxVip9KH181UwsVjmn7jXI",
  "xvDKil55EJ6FZ1lWgxNWbfciXmn3CBYkMhqZ0SKnJAQsPKewhdlsQHv3gqZ/TLpCROtZTFKZAUnWOSVFdxmT2SxJ0jTL8rwoMGfv",
  "mI7OTR/NvjHJwpObaSL/DchCK1ESI6WD/WsrEtEIeWMCFp5Y76D9ERwWx1k4Xdp/UEsDBBQAAAgIAAAAIQD29h5LxwEAAC0DAAAv",
  "AAAAYzRlMmE4YjYtMWQzZi00ZTVhLThiN2MtOWQwZTFmMmEzYjRjL21hcmt1cC5iY2aFUl2P2jAQfO+vsPzUqgp2QhICcowo9Hqo",
  "RUW9tOqrcZaLe4kd2Q7H9ddXQPg46aT6ZUe7M7s71rLpvqnRDqxTRuc4HFCMQEtTKv2Y45/FXZDhKX/HVsI+dS1n9yBKsJzdqRrc",
  "KaDlVq6t+QPS55ju5w3syk/rH/vqm/398nd2r1cLjJbu896D1aLOsbcdYMIZ6ZuQc9PCtEqiL50qcyxjiES2SYOwHG6DGBIRZJuR",
  "DMYlhXAbieEmlhgdFcVLCzme18JVfebBC9+5HH9vQWPOCuVr4A+tVfqpBosaoTSS1jgHDvkK0CKkCapAlIycuGxuQXhl9EJ44BGN",
  "0iCMgigt6HhC6YTSjzScUMrIK95FNet8ZSz/OkBLb9B7aYwtlT6WPlw1PYvNnFOPGsrC8JmVlfIgPSM3WbYAJ61qDyK+OixvO+1Q",
  "QlHToA3U5vno4mBgwMgtmc1N04D27oL6703kuIxoPAxSGG2DmGZhMJZiGMRxkqTpaJRl4zHm7A370a39k+1Xdhk5++on8rnQl/1Q",
  "aU172nzKyJnxBnKc/VLw3Bp1wesD/s950OsL8U0LvjujwUZud4xcKye8vsHnoeR4TJyR/vr/AVBLAwQUAAAICAAAACEA0aqtYjkB",
  "AABFAgAAMwAAAGM0ZTJhOGI2LTFkM2YtNGU1YS04YjdjLTlkMGUxZjJhM2I0Yy92aWV3cG9pbnQuYmNmdm2SXU/CMBSG7/0VS+9L",
  "twljJl2JYWLQGBFlAe7KdqYlpSVbhx+/3nSD0Ci9afvmfd5z+kFHXzvpHaCqhVYJCno+8kDluhDqPUGLtwmO0Yhd0UzUDZfihxuh",
  "1VSV2rtvRJGgvA8hjzcRDorrEvdhwHG8GebYP48AMTrWu71WoEzN6CtIyG2MI3vTMu8Cw615kDdabl8em/Cu//QxH4bzFJGLZn+s",
  "Vd1Iw5VJm9x09UJrJk6VTNRiI6Qw314KJW+kOSsJMlUDLeH2OIOq3lv+AGO+g4oz2s2ZgM+ZFsowumRBSMmS0RXDMSUrRtcsomRt",
  "o/56OyEV1amnJcN+Lzri7arlsd8buBEO0QmLfQa50ZVN8E/4EQ5c8mycCJDFc2m7YZFPibunt+0x5/ZZWWBruwIlF+6B/PsK7BdQ",
  "SwMEFAAACAgAAAAhAK/bS4Z1AQAAaAIAAC8AAABlNmY3YThiOS0wYzFkLTRlMmYtOWEzYi00YzVkNmU3ZjhhOWIvbWFya3VwLmJj",
  "ZoVSy07DMBC88xWWTyCU2gnQlxyj0gCtAFFBQFxde0MMqR3ZTmn5etQXLSd82dHOzuyubXa5mFVoDs5ra1IctyhGYKRV2ryn+CW/",
  "ibr4kh+xB+E+m5qzEQgFjrMbXYHfBDQu5MTZD5AhxXQxnMFcXU2eFuW9e1t+D0bmIcNo7K8XAZwRVYqDawATzsjWhOxMc1triW4b",
  "rVIM7aIjutNeRGWsonNIiqgnzqbRubxQbegUXdGbYrRW5MsaUjyshC+3mecgQuNT/FiDwZzlOlTAs0YGZE21RNog2zg0swoqRjYs",
  "GzoQQVuTiQA8oUk7ipMoaee016e0T+kpjfuUMvKn7lc1aEJpHb9roXGw6Fha65Q2a+pkr9lWsYH3+t2Ayi0fOFnqADIwcpBlGXjp",
  "dL0S8cfGIbUaPnuJOkiu9gSPvnQo12sEJ5YtRg4V7FXDV221CX6DJyv8z83S/YnxgQWf71BrKos5I3tmgycHeNeUrN+BM7L9OD9Q",
  "SwMEFAAACAgAAAAhAJ0oGZggAQAAGAIAADMAAABlNmY3YThiOS0wYzFkLTRlMmYtOWEzYi00YzVkNmU3ZjhhOWIvdmlld3BvaW50",
  "LmJjZnZtkU1vwjAMhu/7FVXuISlsHUiu0QRi4jS0jQq4hdadIoUEtSn7+PVTWxARWy5OXvl57dgw/TqY6ERVrZ1NWTyQLCKbu0Lb",
  "j5St3xd8zKZ4B5muG2X0j/La2aUtXfTc6CJllJSParyfcJnHBb+nYcknarTn8npihjBzh6OzZH2N8EaG8tYmkKNlmfeGcuZs3Riv",
  "rJ83ue8tRkwgiADMdK332mj/Hc2pVI3xVyVlvmqoI8KyK6rqY8ufaKYOVCmEPmaaPldOW4+wwXgIYoOwRT4GsUXYYQJi11rd5vbC",
  "XFeXnjbI5SA5492t47kcPIQWAdEL62NGuXdV6yAv+BmOQ/KauNBkipey7QYTCSJ8w1P3zdd2Uxi3tUMBxD9zEH+2i79QSwMEFAAA",
  "CAgAAAAhAMolkPIYAAAAFgAAAA0AAAAuLi9yZWFkbWUudHh0y8svUShILCpRyE9TSFRwcnZTSMvMSQUAUEsBAhQAFAAACAgAAAAh",
  "APo6goQ4AAAAQAAAAAsAAAAAAAAAAAAAAAAAAAAAAGJjZi52ZXJzaW9uUEsBAhQAFAAACAgAAAAhAFUe+ib9AQAArAMAAC8AAAAA",
  "AAAAAAAAAAAAYQAAADhkM2MxZjBlLTVhN2ItNGMyMS05ZTRmLTFiMmMzZDRlNWY2MC9tYXJrdXAuYmNmUEsBAhQAFAAACAgAAAAh",
  "ANUAFVWdAQAAmQIAAC8AAAAAAAAAAAAAAAAAqwIAADI4N2JlNjU4LTU2NzEtNTA1Ni04MGNlLTUzY2Y4YjBkYjE2YS9tYXJrdXAu",
  "YmNmUEsBAhQAFAAACAgAAAAhAPb2HkvHAQAALQMAAC8AAAAAAAAAAAAAAAAAlQQAAGM0ZTJhOGI2LTFkM2YtNGU1YS04YjdjLTlk",
  "MGUxZjJhM2I0Yy9tYXJrdXAuYmNmUEsBAhQAFAAACAgAAAAhANGqrWI5AQAARQIAADMAAAAAAAAAAAAAAAAAqQYAAGM0ZTJhOGI2",
  "LTFkM2YtNGU1YS04YjdjLTlkMGUxZjJhM2I0Yy92aWV3cG9pbnQuYmNmdlBLAQIUABQAAAgIAAAAIQCv20uGdQEAAGgCAAAvAAAA",
  "AAAAAAAAAAAAADMIAABlNmY3YThiOS0wYzFkLTRlMmYtOWEzYi00YzVkNmU3ZjhhOWIvbWFya3VwLmJjZlBLAQIUABQAAAgIAAAA",
  "IQCdKBmYIAEAABgCAAAzAAAAAAAAAAAAAAAAAPUJAABlNmY3YThiOS0wYzFkLTRlMmYtOWEzYi00YzVkNmU3ZjhhOWIvdmlld3Bv",
  "aW50LmJjZnZQSwECFAAUAAAICAAAACEAyiWQ8hgAAAAWAAAADQAAAAAAAAAAAAAAAABmCwAALi4vcmVhZG1lLnR4dFBLBQYAAAAA",
  "CAAIAKoCAACpCwAAAAA=",
].join("");

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Bring the coordination tool's BCF topics in as questions and replies." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const plan = documents.previewBcfImport(ctx, SAMPLE_BCF, { projectId: "showcase" });
    ctx.report("BCF file", { version: plan.version, project: plan.projectMatch, topics: plan.counts.topics, problems: plan.problems });
    ctx.report("BCF topics", plan.topics.map((t) => ({
      topic: t.title,
      question: t.question ? `${t.question.number} (by ${t.question.by})` : "new",
      action: t.action,
      why: t.why,
      newComments: t.comments.filter((c) => !c.inModel && !c.repeat).length,
      subjects: t.elements.map((e) => e.elementId),
      unmatchedGlobalIds: t.unmatchedGlobalIds,
      differences: t.differences,
    })));
    if (plan.counts.create === 0 && plan.counts.newComments === 0) {
      ctx.report("BCF import", "Nothing in this file is new for this model.");
      return;
    }
    const applied = documents.applyBcfImport(ctx, SAMPLE_BCF, { projectId: "showcase" });
    ctx.label(`BCF import: ${applied.created.length} new question${applied.created.length === 1 ? "" : "s"}, ${applied.replies} repl${applied.replies === 1 ? "y" : "ies"}`);
    ctx.report("BCF import", { created: applied.created, replies: applied.replies, left: applied.left });
  },
});
