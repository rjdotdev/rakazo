import type { OutgoingDraft, OutgoingDraftValues } from "@rakazo/contracts";
import { CATALOG_APPROVAL_TOOL, draftBatchEntry, OutgoingDraftAnswer } from "@rakazo/contracts";
import { z } from "zod";
import { JsonObject, readJsonColumn } from "../database/json-column.js";

const CatalogRequest = z
  .tuple(
    [
      z.literal(CATALOG_APPROVAL_TOOL),
      z.string().endsWith("_execute_tool"),
      z.looseObject({ arguments: JsonObject }),
    ],
    z.json(),
  )
  .refine((request) => request.length <= 4);
const BoundRequest = z.tuple([
  z.literal(CATALOG_APPROVAL_TOOL),
  z.literal("direct"),
  z.looseObject({ route: JsonObject, args: JsonObject }),
]);

function fieldValues(draft: OutgoingDraft, values: OutgoingDraftValues) {
  const { keys } = draft;
  return {
    ...(keys.to && values.kind !== "post" ? { [keys.to]: values.to } : {}),
    [keys.body]: values.body,
    ...(keys.subject && values.kind === "email" ? { [keys.subject]: values.subject } : {}),
    ...(keys.replyTo && values.kind === "post" ? { [keys.replyTo]: values.replyTo } : {}),
  };
}

const sameList = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** The Bcc and signature the person chose, or undefined when the answer hid something shown. */
function answeredExtras(draft: OutgoingDraft, answer: z.infer<typeof OutgoingDraftAnswer>) {
  if (
    Boolean(draft.bcc) !== Boolean(answer.bcc) ||
    !sameList(
      draft.files?.map(({ hash }) => hash),
      answer.files,
    ) ||
    (answer.signature === false && !draft.signature)
  )
    return undefined;
  return {
    ...(answer.bcc ? { bcc: answer.bcc } : {}),
    ...(answer.signature === false ? { signature: false } : {}),
  };
}

export function editOutgoingDraft(
  effect: { id: string; request: unknown },
  draft: OutgoingDraft,
  answer: string,
) {
  let decoded: unknown;
  try {
    decoded = JSON.parse(answer);
  } catch {
    return undefined;
  }
  const submitted = OutgoingDraftAnswer.safeParse(decoded).data;
  const answered = submitted?.outgoingDraft;
  if (!answered || answered.kind !== draft.values.kind) return undefined;
  const extras = answeredExtras(draft, submitted);
  if (!extras) return undefined;
  // The card edits a post's words, never which post it answers.
  const values = answered.kind === "post" ? { ...draft.values, body: answered.body } : answered;
  const shown = { values, ...(Object.keys(extras).length ? { extras } : {}) };
  const fields = fieldValues(draft, draft.values);
  const edited = fieldValues(draft, values);
  const edit = (args: Record<string, unknown>): Record<string, unknown> | undefined => {
    const batch = draft.batch;
    const entry = batch ? draftBatchEntry(args, batch) : undefined;
    if (batch && !entry) return undefined;
    const original = entry?.args ?? args;
    const toKey = draft.keys.to;
    const toWasArray =
      values.kind === "email" &&
      Boolean(toKey) &&
      Array.isArray(original[toKey!]) &&
      (original[toKey!] as unknown[]).length === 1 &&
      typeof (original[toKey!] as unknown[])[0] === "string";
    const bodyWasOmitted = values.kind === "email" && !Object.hasOwn(original, draft.keys.body);
    if (
      !Object.entries(fields).every(([key, value]) => {
        if (key === toKey && toWasArray) return (original[key] as string[])[0] === value;
        if (key === draft.keys.body && bodyWasOmitted) return value === "";
        return original[key] === value;
      })
    )
      return undefined;
    const { bcc, signature } = draft.keys;
    if (bcc && draft.bcc && !sameList(original[bcc], draft.bcc)) return undefined;
    const updated: Record<string, unknown> = {
      ...original,
      ...edited,
      ...(bcc && extras.bcc ? { [bcc]: extras.bcc } : {}),
      ...(signature && extras.signature === false ? { [signature]: false } : {}),
    };
    if (toKey && toWasArray) updated[toKey] = [edited[toKey]];
    if (bodyWasOmitted && values.body === "") delete updated[draft.keys.body];
    return batch && entry
      ? { ...args, [batch.items]: [{ ...entry.item, [batch.arguments]: updated }] }
      : updated;
  };
  const column = { table: "external_effects", column: "request", id: effect.id };
  if (!Array.isArray(effect.request)) {
    const args = readJsonColumn(JsonObject, effect.request, column, "reject");
    const request = edit(args);
    return request ? { ...shown, request } : undefined;
  }
  const bound = BoundRequest.safeParse(effect.request);
  if (bound.success) {
    const [marker, tag, payload] = bound.data;
    const args = edit(payload.args);
    return args ? { ...shown, request: [marker, tag, { ...payload, args }] } : undefined;
  }
  const [marker, tool, wrapper, ...route] = readJsonColumn(
    CatalogRequest,
    effect.request,
    column,
    "reject",
  );
  const args = edit(wrapper.arguments);
  return args
    ? { ...shown, request: [marker, tool, { ...wrapper, arguments: args }, ...route] }
    : undefined;
}
