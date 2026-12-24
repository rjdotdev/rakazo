import type { ConnectorTool } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import { buildApprovalAskBlock } from "../../approvals/approval-ask.js";
import {
  composioMcpToolFields,
  composioOutgoingDraft,
} from "../../providers/integration/composio/composio-batch.js";
import type { RunContext } from "../assembly/run-context.js";
import { readDraftFacts } from "./run-tool-drafts.js";
import type { ToolCall } from "./run-tool-gate.js";

const email = { recipient_email: "sam@example.test", subject: "Report", body: "Hi" };
const outlookEmail = { to_email: "sam@example.test", subject: "Report", body: "Hi" };
const gmail = composioOutgoingDraft("GMAIL_SEND_EMAIL")!;
const signatureSchema = (stated: object) => ({
  properties: { include_signature: { type: "boolean", ...stated } },
});

async function card(
  args: Record<string, unknown>,
  outgoingDraft: ConnectorTool["outgoingDraft"] = gmail,
  schema: unknown = {},
  connectorId = "composio",
) {
  const readFile = vi.fn(async (_computer: unknown, _path: string) => new Uint8Array([1, 2, 3]));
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
  const tool = { inputSchema: schema } as ConnectorTool;
  const unread = await readDraftFacts(ctx, call, options, tool, true);
  if (unread) throw new Error(JSON.stringify(unread));
  const block = buildApprovalAskBlock("effect", "send", args, [], options);
  return { draft: block.kind === "ask" ? block.outgoingDraft : undefined, readFile };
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
    { cc: ["boss@example.test"] },
    { bcc: ["Books <books@example.test>"] },
  ])("keeps the full approval card, reading nothing, for %j", async (extra) => {
    const { draft, readFile } = await card({ ...email, ...extra });
    expect(draft).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
  });

  it("shows a signature the bot asked for or the schema turns on, never an unstated default", async () => {
    const signed = async (args: object, schema: unknown) =>
      (await card({ ...email, ...args }, gmail, schema)).draft?.signature;
    expect(await signed({}, signatureSchema({ default: true }))).toBe(true);
    expect(await signed({ include_signature: true }, signatureSchema({}))).toBe(true);
    expect(await signed({}, signatureSchema({ default: false }))).toBeUndefined();
    expect(await signed({}, signatureSchema({}))).toBeUndefined();
    expect(
      await signed({ include_signature: false }, signatureSchema({ default: true })),
    ).toBeUndefined();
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
