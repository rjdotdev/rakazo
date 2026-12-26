import { describe, expect, it, vi } from "vitest";
import { shownEmailContext, statedMailboxFacts } from "../../../integrations/email-context.js";
import { composioOutgoingDraft } from "./composio-batch.js";
import { composioEmailContext } from "./composio-email-context.js";

const primary = (signature: string) => ({
  sendAs: [
    { sendAsEmail: "other@example.test", signature: "Other" },
    { isPrimary: true, sendAsEmail: "me@example.test", signature },
  ],
});
const thread = (extra: object = {}) => ({
  messages: [
    { ...said("2026-12-24T10:00:00Z", "Newest"), sender: "Ana <ana@example.test>" },
    said("2026-12-23T10:00:00Z", "Older"),
    { ...said("2026-12-25T10:00:00Z", "Unsent"), labelIds: ["DRAFT"] },
  ],
  ...extra,
});
const said = (messageTimestamp: string, messageText: string) => ({
  messageTimestamp,
  messageText,
  subject: "Q4 numbers",
});

async function context(
  results: Record<string, unknown>,
  { tool = "GMAIL_REPLY_TO_THREAD", args = { thread_id: "t1" } as Record<string, unknown> } = {},
  signal = new AbortController().signal,
) {
  const read = vi.fn(async (name: string, _args: object) => {
    const result = results[name];
    if (result instanceof Error) throw result;
    return result;
  });
  const inputSchema = async () => ({ properties: { include_signature: { default: true } } });
  return { facts: await composioEmailContext(tool, args, { signal, read, inputSchema }), read };
}

describe("composioEmailContext", () => {
  it("reads the primary signature and the newest sent email of the thread", async () => {
    const { facts, read } = await context({
      GMAIL_LIST_SEND_AS: primary("<p>Kim</p>"),
      GMAIL_FETCH_MESSAGE_BY_THREAD_ID: { response_data: thread() },
    });
    expect(facts).toEqual({
      from: "me@example.test",
      signature: { text: "Kim" },
      answered: {
        subject: "Q4 numbers",
        from: "Ana <ana@example.test>",
        date: "2026-12-24T10:00:00Z",
        text: "Newest",
        link: "https://mail.google.com/mail/?authuser=me%40example.test#all/t1",
      },
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shows a signature as text that runs and loads nothing, and names a hidden link", async () => {
    const html =
      '<script>steal()</script><a href="https://evil.example.test/x">Kim</a><img src="https://t.example.test/p.png">';
    const { facts } = await context({ GMAIL_LIST_SEND_AS: primary(html) });
    expect(facts?.signature?.text).toContain("Kim");
    expect(facts?.signature?.text).toContain("https://evil.example.test/x");
    expect(facts?.signature?.text).not.toMatch(/steal|<|p\.png/);
  });

  it.each([
    { signature: "", expected: null },
    { signature: '<img src="https://t.example.test/logo.png">', expected: { text: undefined } },
  ])("tells no signature from one without text: $signature", async ({ signature, expected }) => {
    const { facts } = await context({ GMAIL_LIST_SEND_AS: primary(signature) });
    expect(facts?.signature).toEqual(expected);
  });

  it.each([
    { result: new Error("403 insufficient scope") },
    { result: { unexpected: true } },
    { result: thread({ nextPageToken: "more" }) },
    { result: { messages: [{ subject: "No date", messageText: "Hi" }] } },
  ])("counts a thread it cannot place as unread: $result", async ({ result }) => {
    const { facts, read } = await context({
      GMAIL_LIST_SEND_AS: primary("Kim"),
      GMAIL_FETCH_MESSAGE_BY_THREAD_ID: result,
    });
    expect(facts).toMatchObject({ signature: { text: "Kim" }, answered: {} });
    expect(facts?.answered).toEqual({});
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("returns what it has at the limit when the other read never ends", async () => {
    const limit = new AbortController();
    const pending = context(
      {
        GMAIL_LIST_SEND_AS: primary("Kim"),
        GMAIL_FETCH_MESSAGE_BY_THREAD_ID: new Promise(() => undefined),
      },
      undefined,
      limit.signal,
    );
    setTimeout(() => limit.abort(), 20);
    const { facts } = await pending;
    expect(facts).toMatchObject({ signature: { text: "Kim" }, answered: {} });
  });

  it("reads the message an Outlook reply answers and where the answer goes", async () => {
    const { facts, read } = await context(
      {
        OUTLOOK_GET_MESSAGE: {
          subject: "Invoice",
          from: { emailAddress: { name: "Ana", address: "ana@example.test" } },
          replyTo: [{ emailAddress: { address: "billing@example.test" } }],
          receivedDateTime: "2026-12-24T10:00:00Z",
          body: { contentType: "html", content: "<p>See attached</p>" },
          webLink: "https://outlook.example.test/m1",
        },
      },
      { tool: "OUTLOOK_REPLY_EMAIL", args: { message_id: "m1", comment: "Thanks" } },
    );
    expect(read).toHaveBeenCalledExactlyOnceWith(
      "OUTLOOK_GET_MESSAGE",
      expect.objectContaining({ message_id: "m1" }),
    );
    expect(facts).toEqual({
      answered: {
        subject: "Invoice",
        from: "Ana <ana@example.test>",
        replyTo: ["billing@example.test"],
        date: "2026-12-24T10:00:00Z",
        text: "See attached",
        link: "https://outlook.example.test/m1",
      },
    });
  });
});

describe("a reply to everyone", () => {
  const at = (address: string) => ({ emailAddress: { address } });
  const message = {
    subject: "Invoice",
    from: at("ana@example.test"),
    replyTo: [],
    toRecipients: [at("me@example.test"), at("Kim@example.test")],
    ccRecipients: [at("review@example.test"), at("kim@example.test")],
  };
  const replyAll = async (extra: object, tool = "OUTLOOK_REPLY_ALL") => {
    const { facts, read } = await context(
      { OUTLOOK_GET_MESSAGE: { ...message, ...extra } },
      { tool, args: { message_id: "m1", comment: "Thanks" } },
    );
    expect(read).toHaveBeenCalledTimes(1);
    return facts!.answered!;
  };

  it("names everyone the answered email reached, each once", async () => {
    const others = ["me@example.test", "kim@example.test", "review@example.test"];
    expect((await replyAll({})).replyTo).toEqual(["ana@example.test", ...others]);
    const answered = await replyAll({ replyTo: [at("billing@example.test")] });
    expect(answered.replyTo).toEqual(["billing@example.test", ...others]);
    expect((await replyAll({}, "OUTLOOK_REPLY_EMAIL")).replyTo).toBeUndefined();
  });

  it.each([
    { missing: "an entry without an address", extra: { ccRecipients: [{}] } },
    { missing: "no Cc list", extra: { ccRecipients: undefined } },
    { missing: "no sender", extra: { from: undefined } },
  ])("names nobody rather than leaving someone out: $missing", async ({ extra }) => {
    const { replyTo, subject } = await replyAll(extra);
    expect(replyTo).toBeUndefined();
    expect(subject).toBe("Invoice");
  });

  it("still says that it goes to everyone when they are too many to list or unread", () => {
    const stated = statedMailboxFacts(composioOutgoingDraft("OUTLOOK_REPLY_ALL")!, {}, undefined);
    expect(stated).toEqual({ answered: { toAll: true } });
    const list = (length: number) =>
      Array.from({ length }, (_, index) => `person-${index}@example.test`);
    const shown = (replyTo: string[]) =>
      shownEmailContext({ answered: { ...stated.answered, replyTo } }, []).answered;
    expect(shown(list(500))).toMatchObject({ toAll: true, replyTo: list(500) });
    expect(shown(list(501))).toMatchObject({ toAll: true, replyTo: undefined });
  });
});

describe("shownEmailContext", () => {
  it("cuts long text, redacts secrets, marks hidden characters and keeps only https links", () => {
    const answered = {
      subject: "Key sk-secret-value",
      text: `a\u200bb${"x".repeat(5_000)}`,
      link: "javascript:alert(1)",
      date: "not a date",
    };
    const shown = shownEmailContext({ answered }, ["sk-secret-value"]).answered!;
    expect(shown.subject).not.toContain("sk-secret-value");
    expect(shown.text!.length).toBeLessThanOrEqual(4_000);
    expect(shown.text).not.toContain("\u200b");
    expect(shown).toMatchObject({ link: undefined, date: undefined });
  });
});
