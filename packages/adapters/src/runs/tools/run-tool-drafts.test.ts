import type { ConnectorTool, ToolBatch } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import { buildApprovalAskBlock } from "../../approvals/approval-ask.js";
import {
  composioMcpToolFields,
  composioOutgoingDraft,
  composioSessionToolBatch,
} from "../../providers/integration/composio/composio-batch.js";
import type { RunContext } from "../assembly/run-context.js";
import { readDraftFacts } from "./run-tool-drafts.js";
import type { ToolCall } from "./run-tool-gate.js";

const email = { recipient_email: "sam@example.test", subject: "Report", body: "Hi" };
const outlookEmail = { to_email: "sam@example.test", subject: "Report", body: "Hi" };
const gmail = composioOutgoingDraft("GMAIL_SEND_EMAIL")!;
const google: ConnectorTool["outgoingDraft"] = {
  kind: "email",
  source: "Gmail",
  keys: { to: "to", subject: "subject", body: "body" },
  extras: {
    bcc: "bcc",
    files: { key: "attachments", from: "arguments" },
    signature: "includeSignature",
  },
};
const signatureSchema = (stated: object) => ({
  properties: { include_signature: { type: "boolean", ...stated } },
});

const googleSchema = { properties: { includeSignature: { type: "boolean" } } };

function fixture(
  args: Record<string, unknown>,
  outgoingDraft: ConnectorTool["outgoingDraft"] = gmail,
  connectorId = "composio",
  content = new Uint8Array([1, 2, 3]),
) {
  const readFile = vi.fn(async (_computer: unknown, _path: string) => content);
  const ctx = {
    secrets: [],
    bot: { id: "bot" },
    context: { signal: new AbortController().signal },
    computer: { available: true, mode: "dedicated", get: async () => ({}) },
    deps: { sandbox: { readFile } },
  } as unknown as RunContext;
  const options: ApprovalCardOptions = { outgoingDraft, allowOutgoingDraft: true };
  const call = {
    name: "send",
    args,
    applied: { effect: { status: "intended" } },
    connectorCall: { route: { connectorId } },
  } as unknown as ToolCall;
  return { call, ctx, options, readFile };
}

async function card(
  args: Record<string, unknown>,
  outgoingDraft: ConnectorTool["outgoingDraft"] = gmail,
  schema: unknown = {},
  connectorId?: string,
  content?: Uint8Array<ArrayBuffer>,
) {
  const { call, ctx, options, readFile } = fixture(args, outgoingDraft, connectorId, content);
  const tool = { inputSchema: schema } as ConnectorTool;
  const unread = await readDraftFacts(ctx, call, options, tool, true);
  if (unread) throw new Error(JSON.stringify(unread));
  const block = buildApprovalAskBlock("effect", "send", args, [], options);
  return { draft: block.kind === "ask" ? block.outgoingDraft : undefined, options, readFile };
}

describe("draft card facts", () => {
  it("lists each file on the bot's computer with the Bcc", async () => {
    const { draft } = await card({
      ...email,
      bcc: ["books@example.test"],
      attachment: ["reports/a.pdf", "b.pdf"],
    });
    expect(draft).toMatchObject({
      bcc: ["books@example.test"],
      files: [
        { name: "a.pdf", size: 3 },
        { name: "b.pdf", size: 3 },
      ],
    });
  });

  it.each([
    { attachment: "https://files.example.test/a.pdf" },
    { attachment: { name: "a.pdf", mimetype: "application/pdf", s3key: "uploads/a.pdf" } },
    { bcc: ["Books <books@example.test>"] },
  ])("keeps the full approval card, reading nothing, for %j", async (extra) => {
    const { draft, readFile } = await card({ ...email, ...extra });
    expect(draft).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
  });

  it.each([
    { attachment: "a.pdf", cc: ["boss@example.test"] },
    { attachment: "a.pdf", is_html: true },
    { attachment: "a.pdf", include_signature: "yes" },
    { attachment: ["https://files.example.test/b.pdf", "a.pdf"] },
  ])("keeps the full approval card, but remembers the file, for %j", async (extra) => {
    const { draft, options } = await card({ ...email, ...extra });
    expect(draft).toBeUndefined();
    expect(options.fileHashes).toEqual({ "a.pdf": expect.stringMatching(/^[a-f0-9]{64}$/) });
  });

  it("shows a signature the bot asked for or the schema turns on, never an unstated default", async () => {
    const signed = async (args: object, schema: unknown) =>
      (await card({ ...email, ...args }, gmail, schema)).draft?.signature;
    expect(await signed({}, signatureSchema({ default: true }))).toBe(true);
    expect(await signed({ include_signature: true }, signatureSchema({}))).toBe(true);
    expect(await signed({}, signatureSchema({ default: false }))).toBeUndefined();
    expect(await signed({}, signatureSchema({}))).toBeUndefined();
    // A schema that could not be had says nothing about the signature, so the card mentions it.
    expect(await signed({}, undefined)).toBe(true);
    expect(
      await signed({ include_signature: false }, signatureSchema({ default: true })),
    ).toBeUndefined();
  });

  it("looks up a batched action's default once, only for a draft card", async () => {
    const batched = async (args: object, inputSchema: ToolBatch["inputSchema"]) => {
      const { call, ctx, options } = fixture({
        tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { ...email, ...args } }],
      });
      options.outgoingDraft = undefined;
      options.batch = {
        ...composioSessionToolBatch("COMPOSIO_MULTI_EXECUTE_TOOL")!,
        inputSchema,
      };
      await readDraftFacts(ctx, call, options, undefined, true);
      return options.draftFacts?.signature;
    };
    const lookup = vi.fn(async () => signatureSchema({ default: false }));
    expect(await batched({}, lookup)).toBeUndefined();
    expect(lookup).toHaveBeenCalledExactlyOnceWith("GMAIL_SEND_EMAIL", expect.anything());
    await batched({ cc: ["boss@example.test"] }, lookup);
    await batched({ include_signature: true }, lookup);
    expect(lookup).toHaveBeenCalledOnce();
    const down = vi.fn().mockRejectedValue(new Error("503 service unavailable"));
    expect(await batched({}, down)).toBe(true);
    expect(await batched({}, undefined)).toBe(true);
  });

  it("lists files already inside a Gmail call, but not an inline image or a broken one", async () => {
    const args = { to: ["sam@example.test"], subject: "Report", body: "Hi" };
    const file = { filename: "a.txt", mimeType: "text/plain", content: "aGVsbG8=" };
    const draft = async (...attachments: object[]) =>
      (await card({ ...args, attachments }, google, googleSchema, "mcp")).draft;
    expect(await draft(file)).toMatchObject({ files: [{ name: "a.txt", size: 5 }] });
    expect((await draft(file))?.signature).toBeUndefined();
    for (const other of [
      { inline: true },
      { content: "not base64!" },
      { content: "aGVsb" },
      { content: undefined },
      { url: "https://files.example.test/a.txt" },
    ])
      expect(await draft(file, { ...file, ...other })).toBeUndefined();
  });

  it("refuses files that are too large together", async () => {
    const half = new Uint8Array(26 * 1024 * 1024);
    const send = (attachment: string[]) =>
      card({ ...email, attachment }, gmail, {}, "composio", half);
    expect((await send(["a.pdf"])).draft).toBeDefined();
    await expect(send(["a.pdf", "b.pdf"])).rejects.toThrow("too large to send together");
  });

  it("uses Outlook's own argument names and offers no signature", async () => {
    const outlook = composioOutgoingDraft("OUTLOOK_SEND_EMAIL");
    const empty = { ...outlookEmail, cc_emails: [], bcc_emails: [], attachment: [] };
    expect((await card(empty, outlook)).draft).toMatchObject({ source: "Outlook" });
    const { draft } = await card(
      { ...outlookEmail, bcc_emails: ["books@example.test"], attachment: "a.pdf" },
      outlook,
      signatureSchema({ default: true }),
    );
    expect(draft).toMatchObject({ bcc: ["books@example.test"], files: [{ name: "a.pdf" }] });
    expect(draft).not.toHaveProperty("signature");
  });

  it.each(["mcp", "installed"])("keeps the full card for a file over %s", async (connectorId) => {
    const { outgoingDraft } = composioMcpToolFields(
      "GMAIL_SEND_EMAIL",
      "https://connect.composio.dev/mcp",
    );
    const draft = async (args: object) =>
      (await card({ ...email, ...args }, outgoingDraft, {}, connectorId)).draft;
    expect(await draft({})).toBeDefined();
    expect(await draft({ attachment: "a.pdf" })).toBeUndefined();
  });
});
