import * as z from "zod";
import { Id } from "../ids.js";
import { PageVersionNumber } from "./page-collaboration.js";
import { PAGE_LIVE_ARGS_MAX_BYTES, PAGE_SOURCE_ID_MAX_LENGTH } from "./page-live.js";

/** A page declares at most this many write actions. */
const PAGE_ACTIONS_MAX = 6;
/** An action takes at most this many inputs; the page bridge and the button stop at the same count. */
export const PAGE_ACTION_INPUTS_MAX = 8;
const INPUT_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const PAGE_ACTION_TEXT_MAX = 500;

const PageActionInputSchema = z.union([
  z.strictObject({
    type: z.literal("text"),
    max: z.number().int().min(1).max(PAGE_ACTION_TEXT_MAX),
  }),
  z.strictObject({
    type: z.literal("number"),
    min: z.number().optional(),
    max: z.number().optional(),
  }),
]);

/**
 * What a page's write action may hold: the connector tool, the arguments fixed when the page is
 * saved, and named inputs the person may fill in within stated bounds. A viewer's request names
 * only the action and those inputs, never the tool or the fixed arguments.
 */
const PageActionSchema = z.strictObject({
  label: z.string().trim().min(1).max(60),
  tool: z.string().trim().min(1).max(200),
  args: z.record(z.string(), z.json()).optional(),
  inputs: z.record(z.string().regex(INPUT_NAME), PageActionInputSchema).optional(),
});
export type PageAction = z.infer<typeof PageActionSchema>;

const PageActionValuesSchema = z
  .record(z.string().regex(INPUT_NAME), z.union([z.string().max(PAGE_ACTION_TEXT_MAX), z.number()]))
  .refine((values) => Object.keys(values).length <= PAGE_ACTION_INPUTS_MAX);
export type PageActionValues = z.infer<typeof PageActionValuesSchema>;

/** What a page's frame sends to run an action: its id and the values of its inputs. */
export const PageActionFrameMessageSchema = z.object({
  type: z.literal("rakazo-page:run-action"),
  id: z.string().min(1).max(PAGE_SOURCE_ID_MAX_LENGTH),
  values: PageActionValuesSchema.nullish(),
});

const ActionRef = {
  pageId: Id,
  /** The version the person is viewing; its declaration is what they consent to and run. */
  version: PageVersionNumber,
};

/** One declared action of the version being viewed, with the inputs the person filled in. */
export const PageActionRequestSchema = z.strictObject({
  ...ActionRef,
  actionId: z.string().min(1).max(PAGE_SOURCE_ID_MAX_LENGTH),
  values: PageActionValuesSchema.optional(),
});
export type PageActionRequest = z.infer<typeof PageActionRequestSchema>;

const PageActionConfirmation = z.string().regex(/^[0-9a-f]{64}$/);

/** A run is the request plus the confirmation of the preview the person said yes to. */
export const PageActionRunInputSchema = PageActionRequestSchema.extend({
  confirmation: PageActionConfirmation,
});
export type PageActionRunInput = z.infer<typeof PageActionRunInputSchema>;

export const PageActionConsentInputSchema = z.strictObject(ActionRef);

/**
 * What the person confirms: the action's words, what it does in plain words and the arguments it
 * will run with. `confirmation` names this exact run; the server runs only what it was given for,
 * and only once.
 */
export const PageActionPreviewSchema = z.strictObject({
  label: z.string(),
  does: z.string(),
  details: z.array(z.strictObject({ name: z.string(), value: z.string() })),
  confirmation: PageActionConfirmation,
  /** Every action the page declares, when the person has not yet allowed this declaration. */
  consent: z.array(z.strictObject({ label: z.string(), does: z.string() })).nullable(),
});
export type PageActionPreview = z.infer<typeof PageActionPreviewSchema>;

const encoder = new TextEncoder();

/** The arguments an action runs with: its fixed ones, then the person's values, each in bounds. */
export function pageActionArgs(
  action: PageAction,
  values: PageActionValues = {},
): { args: Record<string, unknown> } | { error: string } {
  const args: Record<string, unknown> = { ...action.args };
  const inputs = action.inputs ?? {};
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(inputs, name)) return { error: `The action takes no "${name}".` };
  }
  for (const [name, input] of Object.entries(inputs)) {
    const value = values[name];
    if (value === undefined) return { error: `Fill in "${name}".` };
    if (input.type === "text") {
      if (typeof value !== "string" || !value.trim() || value.length > input.max) {
        return { error: `"${name}" must be 1 to ${input.max} characters.` };
      }
    } else if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (input.min !== undefined && value < input.min) ||
      (input.max !== undefined && value > input.max)
    ) {
      return { error: `"${name}" is a number${boundsText(input)}.` };
    }
    args[name] = value;
  }
  return { args };
}

function boundsText({ min, max }: { min?: number; max?: number }) {
  if (min !== undefined && max !== undefined) return ` from ${min} to ${max}`;
  if (min !== undefined) return ` of at least ${min}`;
  return max !== undefined ? ` of at most ${max}` : "";
}

/** The problem with a page's action declaration, or null. Shape, count and size, nothing else. */
export function pageActionsProblem(declared: unknown): string | null {
  if (!declared || typeof declared !== "object" || Array.isArray(declared)) {
    return "The page-actions comment must hold a JSON object of actions keyed by id.";
  }
  const entries = Object.entries(declared);
  if (entries.length > PAGE_ACTIONS_MAX) {
    return `A page declares at most ${PAGE_ACTIONS_MAX} actions.`;
  }
  for (const [id, entry] of entries) {
    if (!id || id.length > PAGE_SOURCE_ID_MAX_LENGTH) {
      return `Action ids are 1 to ${PAGE_SOURCE_ID_MAX_LENGTH} characters.`;
    }
    const parsed = PageActionSchema.safeParse(entry);
    if (!parsed.success) {
      return `Action "${id}": use {"label": string, "tool": string, "args"?: object, "inputs"?: {name: {"type": "text", "max": n} or {"type": "number", "min"?: n, "max"?: n}}}.`;
    }
    const { args, inputs } = parsed.data;
    if (args && encoder.encode(JSON.stringify(args)).length > PAGE_LIVE_ARGS_MAX_BYTES) {
      return `Action "${id}": args are over ${PAGE_LIVE_ARGS_MAX_BYTES} bytes.`;
    }
    if (Object.keys(inputs ?? {}).length > PAGE_ACTION_INPUTS_MAX) {
      return `Action "${id}": at most ${PAGE_ACTION_INPUTS_MAX} inputs.`;
    }
    const backwards = Object.entries(inputs ?? {}).find(
      ([, input]) => input.type === "number" && (input.min ?? -Infinity) > (input.max ?? Infinity),
    );
    if (backwards) return `Action "${id}": "${backwards[0]}" has a minimum above its maximum.`;
    const clash = Object.keys(inputs ?? {}).find((name) => args && Object.hasOwn(args, name));
    if (clash) return `Action "${id}": "${clash}" is both a fixed argument and an input.`;
  }
  return null;
}
