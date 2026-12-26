import type { ConnectorProvider, ConnectorTool } from "@rakazo/adapter-kit";
import { cardDraft, EmailContextOutline } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { ApprovalCardOptions } from "../../approvals/approval-ask.js";
import { buildApprovalAskBlock } from "../../approvals/approval-ask.js";
import {
  composioMcpToolFields,
  composioOutgoingDraft,
  composioSessionToolBatch,
} from "../../providers/integration/composio/composio-batch.js";
import { composioEmailContext } from "../../providers/integration/composio/composio-email-context.js";
import { composioFileInputs } from "../../providers/integration/composio/composio-file-inputs.js";
import type { RunContext } from "../assembly/run-context.js";
import { readCallFiles } from "../files/approved-files.js";
import { fillCard } from "./run-tool-drafts.js";
import type { ToolCall } from "./run-tool-gate.js";

const BATCH = "COMPOSIO_MULTI_EXECUTE_TOOL";
const email = { recipient_email: "sam@example.test", subject: "Report", body: "Hi" };
const outlookEmail = { to_email: "sam@example.test", subject: "Report", body: "Hi" };
const gmail = composioOutgoingDraft("GMAIL_SEND_EMAIL")!;
const google: ConnectorTool["outgoingDraft"] = {
  kind: "email",
  source: "Gmail",
  keys: { to: "to", subject: "subject", body: "body" },
  extras: {
    cc: "cc",
    bcc: "bcc",
    files: { key: "attachments", from: "arguments" },
    signature: "includeSignature",
  },
};
const signatureSchema = (stated: object) => ({
  properties: { include_signature: { type: "boolean", ...stated } },
});
const googleSchema = { properties: { includeSignature: { type: "boolean" } } };
const file = { type: "object", file_uploadable: true };

/** An offline Composio: the real walk over file inputs and the real reading of a mailbox. */
function composio(tool: string, schema: { properties?: object } | undefined) {
  const fileInputs = composioFileInputs(
    async () =>
      ({
        files: {},
        tools: {
          getRawComposioToolBySlug: async () => ({
            toolkit: { slug: "gmail" },
            inputParameters: {
              type: "object",
              properties: {
                ...schema?.properties,
                attachment: { anyOf: [file, { type: "array", items: file }] },
              },
            },
          }),
        },
      }) as never,
  );
  const read = vi.fn(async (_tool: string, _args: object): Promise<unknown> => {
    throw new Error("no mailbox");
  });
  const lookup = vi.fn(async (): Promise<Record<string, unknown> | undefined> => schema);
  const connector = {
    computerFiles: async (call, { signal }) => ({
      files: await fileInputs.list(call.tool, call.args, signal),
    }),
    emailContext: async (call, { signal }, allows) => {
      const [item] = call.tool === BATCH ? (call.args.tools as [Item]) : [];
      return composioEmailContext(item?.tool_slug ?? call.tool, item?.arguments ?? call.args, {
        signal,
        inputSchema: lookup,
        read: async (name, input) => (allows(name) ? read(name, input) : undefined),
      });
    },
  } as Partial<ConnectorProvider>;
  return { connector, lookup, read, tool };
}
type Item = { tool_slug: string; arguments: Record<string, unknown> };

const toolOf = (draft: ConnectorTool["outgoingDraft"]) =>
  draft?.source === "Outlook" ? "OUTLOOK_SEND_EMAIL" : "GMAIL_SEND_EMAIL";

async function card(
  args: Record<string, unknown>,
  {
    draft: outgoingDraft = gmail,
    schema = signatureSchema({ default: false }),
    connectorId = "composio",
    content = new Uint8Array([1, 2, 3]),
    tool = toolOf(outgoingDraft),
    mailbox = composio(tool, schema),
    options: extra = {},
    fileArguments,
    rules = [],
  }: {
    draft?: ConnectorTool["outgoingDraft"];
    schema?: { properties?: object };
    connectorId?: string;
    content?: Uint8Array<ArrayBuffer>;
    tool?: string;
    mailbox?: ReturnType<typeof composio>;
    options?: Partial<ApprovalCardOptions>;
    fileArguments?: string[];
    rules?: object[];
  } = {},
) {
  const readFile = vi.fn(async (_computer: unknown, path: string) => {
    if (path.includes("missing")) throw new Error("not found");
    return content;
  });
  const ctx = {
    secrets: [],
    bot: { id: "bot" },
    context: { signal: new AbortController().signal },
    computer: { available: true, mode: "dedicated", get: async () => ({}) },
    trust: { loadApprovalRules: async () => rules },
    tools: { connectedPlugins: [] },
    deps: {
      prisma: { spacePolicy: { findUnique: async () => null } },
      sandbox: { readFile },
      connector: connectorId === "composio" ? mailbox.connector : {},
    },
  } as unknown as RunContext;
  const call = {
    name: "send",
    args,
    connectorCall: { tool, args, route: { connectorId, toolName: tool }, fileArguments },
  } as unknown as ToolCall;
  const options: ApprovalCardOptions = {
    outgoingDraft,
    allowOutgoingDraft: true,
    connectorCall: call.connectorCall,
    ...extra,
  };
  const files = await readCallFiles(ctx, call);
  const filled = await fillCard(ctx, call, options, files, { inputSchema: schema } as never);
  if ("error" in filled) throw new Error(filled.error);
  const { emailContext: email } = filled;
  const emailContext = email && EmailContextOutline.parse(email);
  const block = buildApprovalAskBlock("effect", "send", args, [], { ...filled, emailContext });
  if (block.kind !== "ask") throw new Error("not a card");
  return { block, email, draft: cardDraft(block).draft, filled, readFile, mailbox };
}

describe("draft card facts", () => {
  it("lists each file on the bot's computer with the Bcc", async () => {
    const { draft } = await card({
      ...email,
      cc: ["boss@example.test"],
      bcc: ["books@example.test"],
      attachment: ["reports/a.pdf", "b.pdf"],
    });
    expect(draft).toMatchObject({
      cc: ["boss@example.test"],
      bcc: ["books@example.test"],
      files: [
        { name: "a.pdf", size: 3 },
        { name: "b.pdf", size: 3 },
      ],
    });
  });

  it.each([
    { attachment: { name: "a.pdf", mimetype: "application/pdf", s3key: "uploads/a.pdf" } },
    { bcc: ["Books <books@example.test>"] },
    { cc: ["Boss <boss@example.test>"] },
  ])("keeps the full approval card, reading nothing, for %j", async (extra) => {
    const { draft, readFile } = await card({ ...email, ...extra });
    expect(draft).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
  });

  it.each([{ is_html: true }, { include_signature: "yes" }])(
    "keeps the full approval card, but remembers the file, for %j",
    async (extra) => {
      const args = { ...email, attachment: "a.pdf", ...extra };
      const { block, draft, filled } = await card(args);
      expect(draft).toBeUndefined();
      expect(filled.files).toMatchObject([
        { path: "a.pdf", hash: expect.stringMatching(/^[a-f0-9]{64}$/) },
      ]);
      expect(block.detail).toContain("a.pdf");
    },
  );

  it("refuses a draft whose file cannot be read, a web address included", async () => {
    for (const attachment of ["missing.pdf", ["a.pdf", "https://files.example.test/missing.pdf"]])
      await expect(card({ ...email, attachment })).rejects.toThrow("could not be read");
    // An email that needs the full card keeps it, and the card names the file.
    const { block } = await card({ ...email, is_html: true, attachment: "missing.pdf" });
    expect(block.detail).toContain("missing.pdf");
  });

  it("shows a signature the bot asked for or the schema turns on, never an unstated default", async () => {
    const signed = async (args: object, schema?: object) => {
      const mailbox = composio("GMAIL_SEND_EMAIL", schema);
      return (await card({ ...email, ...args }, { mailbox })).draft?.signature;
    };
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

  it("looks up a batched action's default once", async () => {
    const mailbox = composio(BATCH, signatureSchema({ default: false }));
    const batched = async (args: object) => {
      const tools = [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { ...email, ...args } }];
      const options = { outgoingDraft: undefined, batch: composioSessionToolBatch(BATCH) };
      return (await card({ tools }, { mailbox, tool: BATCH, options })).draft?.signature;
    };
    expect(await batched({})).toBeUndefined();
    expect(mailbox.lookup).toHaveBeenCalledExactlyOnceWith("GMAIL_SEND_EMAIL");
    expect(await batched({ include_signature: true })).toBe(true);
    expect(mailbox.lookup).toHaveBeenCalledOnce();
    mailbox.lookup.mockRejectedValue(new Error("503 service unavailable"));
    expect(await batched({})).toBe(true);
  });

  it("shows the signature and sender, and offers none when the mailbox has none", async () => {
    const mailbox = composio("GMAIL_SEND_EMAIL", signatureSchema({ default: true }));
    const sender = { isPrimary: true, sendAsEmail: "me@example.test" };
    const show = async (signature: string) => {
      mailbox.read.mockResolvedValue({ sendAs: [{ ...sender, signature }] });
      return card(email, { mailbox });
    };
    const signed = await show("<div>Kim<br>Example Ltd</div>");
    expect(signed.draft).toMatchObject({ signature: true });
    expect(signed.email).toMatchObject({
      from: "me@example.test",
      signature: { text: "Kim\nExample Ltd" },
    });
    const none = await show("");
    expect(none.draft?.signature).toBeUndefined();
    // The answer then says so too, whatever the tool's default is.
    expect(none.draft?.keys.signature).toBe("include_signature");
    expect(none.email?.signature).toBeUndefined();
  });

  it("reads no mailbox in a shared chat, or when the person's rules ask first", async () => {
    const reply = { recipient_email: "sam@example.test", message_body: "Yes", thread_id: "t1" };
    const tool = "GMAIL_REPLY_TO_THREAD";
    const draft = composioOutgoingDraft(tool);
    const mailbox = composio(tool, signatureSchema({ default: true }));
    const shared = await card(reply, {
      ...{ draft, tool, mailbox },
      options: { allowOutgoingDraft: false },
    });
    expect(shared.block.emailContext).toBeUndefined();
    const matchValue = "GMAIL_FETCH_MESSAGE_BY_THREAD_ID";
    const rules = [
      { effect: "require_approval", matchKind: "tool", matchValue },
      { effect: "deny", matchKind: "tool", matchValue: "GMAIL_LIST_SEND_AS" },
    ];
    const shown = await card(reply, { draft, tool, mailbox, rules });
    expect(mailbox.read).not.toHaveBeenCalled();
    expect(shown.draft?.values).toMatchObject({ subject: "", body: "Yes" });
    expect(shown.block.emailContext).toEqual({ signature: {}, answered: {} });
  });

  it.each(["body", "attachments"])(
    "names the file a mail server takes in %s, never its path as the email's own text",
    async (field) => {
      const path = "reports/a.pdf";
      const mailbox = composio("send_message", {});
      mailbox.connector.computerFiles = async () => ({ files: [{ path, field }] });
      const args = { to: "sam@example.test", subject: "Report", body: "Hi", [field]: path };
      const { block, draft } = await card(args, {
        ...{ draft: google, tool: "send_message", mailbox },
        fileArguments: [field],
      });
      expect(draft).toBeUndefined();
      expect(block.text).toContain("a.pdf");
      expect(block.detail).toMatch(/File: .*reports\/a\.pdf \(PDF, 3 B/);
      expect(block.detail).not.toContain(`${field}: reports/a.pdf`);
    },
  );

  it("lists files already inside a Gmail call, but not an inline image or a broken one", async () => {
    const args = { to: ["sam@example.test"], subject: "Report", body: "Hi" };
    const attached = { filename: "a.txt", mimeType: "text/plain", content: "aGVsbG8=" };
    const draft = async (...attachments: object[]) => {
      const call = { draft: google, schema: googleSchema, connectorId: "mcp" };
      return (await card({ ...args, attachments }, call)).draft;
    };
    expect(await draft(attached)).toMatchObject({ files: [{ name: "a.txt", size: 5 }] });
    expect((await draft(attached))?.signature).toBeUndefined();
    for (const other of [
      { inline: true },
      { content: "not base64!" },
      { content: "aGVsb" },
      { content: undefined },
      { url: "https://files.example.test/a.txt" },
    ])
      expect(await draft(attached, { ...attached, ...other })).toBeUndefined();
  });

  it("refuses files that are too large together", async () => {
    const content = new Uint8Array(26 * 1024 * 1024);
    const send = (attachment: string[]) => card({ ...email, attachment }, { content });
    expect((await send(["a.pdf"])).draft).toBeDefined();
    await expect(send(["a.pdf", "b.pdf"])).rejects.toThrow("too large to send together");
  });

  it("uses Outlook's own argument names and offers no signature", async () => {
    const call = {
      draft: composioOutgoingDraft("OUTLOOK_SEND_EMAIL"),
      schema: signatureSchema({ default: true }),
    };
    const empty = { ...outlookEmail, cc_emails: [], bcc_emails: [], attachment: [] };
    expect((await card(empty, call)).draft).toMatchObject({ source: "Outlook" });
    const lists = { cc_emails: ["boss@example.test"], bcc_emails: ["books@example.test"] };
    const { draft } = await card({ ...outlookEmail, ...lists, attachment: "a.pdf" }, call);
    expect(draft).toMatchObject({
      cc: ["boss@example.test"],
      bcc: ["books@example.test"],
      files: [{ name: "a.pdf" }],
    });
    expect(draft?.signature).toBeUndefined();
  });

  it.each(["mcp", "installed"])("keeps the full card for a file over %s", async (connectorId) => {
    const { outgoingDraft } = composioMcpToolFields(
      "GMAIL_SEND_EMAIL",
      "https://connect.composio.dev/mcp",
    );
    const draft = async (args: object) =>
      (await card({ ...email, ...args }, { draft: outgoingDraft, connectorId })).draft;
    expect(await draft({})).toBeDefined();
    expect(await draft({ attachment: "a.pdf" })).toBeUndefined();
  });
});
