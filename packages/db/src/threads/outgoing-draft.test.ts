import type { OutgoingDraft, OutgoingDraftValues } from "@rakazo/contracts";
import { CATALOG_APPROVAL_TOOL, outgoingDraftSubmission } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { editOutgoingDraft } from "./outgoing-draft.js";

const outgoingDraftAnswer = (values: OutgoingDraftValues) =>
  JSON.stringify({ outgoingDraft: values });

const draft = {
  source: "Mail",
  keys: { to: "recipient", subject: "subject", body: "body" },
  values: { kind: "email", to: "first@example.test", subject: "Review", body: "First draft" },
} satisfies OutgoingDraft;
const args = { recipient: "first@example.test", subject: "Review", body: "First draft" };
const values = {
  kind: "email",
  to: "second@example.test",
  subject: "Revised",
  body: "Edited text",
} as const;
const edited = { recipient: values.to, subject: values.subject, body: values.body };
const route = { connectionId: "original-account", toolName: "send_email" };

describe("editOutgoingDraft", () => {
  it.each([
    { request: args, expected: edited },
    {
      request: [CATALOG_APPROVAL_TOOL, "direct", { route, args }],
      expected: [CATALOG_APPROVAL_TOOL, "direct", { route, args: edited }],
    },
    {
      request: [
        CATALOG_APPROVAL_TOOL,
        "app_execute_tool",
        { id: "original", arguments: args },
        route,
      ],
      expected: [
        CATALOG_APPROVAL_TOOL,
        "app_execute_tool",
        { id: "original", arguments: edited },
        route,
      ],
    },
  ])("changes the editable arguments and preserves the approved route", ({ request, expected }) => {
    expect(
      editOutgoingDraft({ id: "effect", request }, draft, outgoingDraftAnswer(values)),
    ).toEqual({
      values,
      request: expected,
    });
  });

  it("edits a single action and refuses a batch with a different operation or more actions", () => {
    const batch = { items: "tools", action: "action", arguments: "arguments", operation: "send" };
    const item = { action: "send", arguments: args };
    const answer = outgoingDraftAnswer(values);
    const batchDraft = { ...draft, batch };
    expect(
      editOutgoingDraft({ id: "effect", request: { tools: [item] } }, batchDraft, answer),
    ).toEqual({
      values,
      request: { tools: [{ ...item, arguments: edited }] },
    });
    expect(
      editOutgoingDraft({ id: "effect", request: { tools: [item, item] } }, batchDraft, answer),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(
        { id: "effect", request: { tools: [{ ...item, action: "another" }] } },
        batchDraft,
        answer,
      ),
    ).toBeUndefined();
  });

  it("keeps an omitted email body absent unless the owner writes one", () => {
    const original = { to: draft.values.to, subject: "Review" };
    const subjectOnly = {
      ...draft,
      keys: { ...draft.keys, to: "to" },
      values: { ...values, to: original.to, body: "" },
    };
    const effect = { id: "effect", request: { ...original, subject: values.subject } };
    expect(
      editOutgoingDraft(effect, subjectOnly, outgoingDraftAnswer(subjectOnly.values))?.request,
    ).toEqual(effect.request);
    expect(editOutgoingDraft(effect, subjectOnly, outgoingDraftAnswer(values))?.request).toEqual({
      to: values.to,
      subject: values.subject,
      body: values.body,
    });
  });

  it("preserves single-element array recipients and reply metadata", () => {
    const arrayDraft = {
      source: "Gmail",
      keys: { to: "to", subject: "subject", body: "body" },
      values: {
        kind: "email",
        to: "first@example.test",
        subject: "Re: Intro",
        body: "First draft",
      },
    } satisfies OutgoingDraft;
    const effect = {
      id: "effect",
      request: {
        to: ["first@example.test"],
        subject: "Re: Intro",
        body: "First draft",
        replyThreadId: "thread-1",
      },
    };
    expect(editOutgoingDraft(effect, arrayDraft, outgoingDraftAnswer(values))?.request).toEqual({
      to: [values.to],
      subject: values.subject,
      body: values.body,
      replyThreadId: "thread-1",
    });
  });

  it("can edit a conversation from a channel ID to a named channel", () => {
    const message = { kind: "message", to: "C12345", body: "Note" } as const;
    const update = { ...message, to: "#general" };
    const card = { source: "Team chat", keys: { to: "channel", body: "text" }, values: message };
    const effect = { id: "effect", request: { channel: message.to, text: message.body } };
    expect(editOutgoingDraft(effect, card, outgoingDraftAnswer(update))?.request).toEqual({
      channel: "#general",
      text: message.body,
    });
  });

  it("edits a post's words but never which post it answers", () => {
    const reply = { kind: "post", replyTo: "190", body: "Thanks" } as const;
    const card = {
      source: "X",
      keys: { body: "text", replyTo: "reply_to" },
      values: reply,
    };
    const effect = { id: "effect", request: { text: "Thanks", reply_to: "190" } };
    expect(
      editOutgoingDraft(effect, card, outgoingDraftAnswer({ ...reply, body: "Thank you" })),
    ).toEqual({
      values: { ...reply, body: "Thank you" },
      request: { text: "Thank you", reply_to: "190" },
    });
    expect(
      editOutgoingDraft(effect, card, outgoingDraftAnswer({ ...reply, replyTo: "191" })),
    ).toEqual({ values: reply, request: { text: "Thanks", reply_to: "190" } });
    const fresh = {
      source: "X",
      keys: { body: "text" },
      values: { kind: "post", body: "Hi" },
    } as const;
    expect(
      editOutgoingDraft(
        { id: "effect", request: { text: "Hi" } },
        fresh,
        outgoingDraftAnswer({ ...fresh.values, replyTo: "190" }),
      ),
    ).toEqual({ values: fresh.values, request: { text: "Hi" } });
  });

  it("rejects an unreviewed request, invalid destination or extra arguments", () => {
    const effect = { id: "effect", request: args };
    expect(editOutgoingDraft(effect, draft, "allow")).toBeUndefined();
    expect(
      editOutgoingDraft(effect, draft, outgoingDraftAnswer({ ...values, subject: "", body: "" })),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(effect, draft, outgoingDraftAnswer({ ...values, to: "invalid" })),
    ).toBeUndefined();
    expect(
      editOutgoingDraft(
        effect,
        draft,
        JSON.stringify({ outgoingDraft: { ...values, bcc: ["hidden@example.test"] } }),
      ),
    ).toBeUndefined();
    expect(
      editOutgoingDraft({ ...effect, request: edited }, draft, outgoingDraftAnswer(values)),
    ).toBeUndefined();
  });

  describe("with a Cc, Bcc, files and a signature", () => {
    const hash = "a".repeat(64);
    const full = {
      ...draft,
      keys: { ...draft.keys, cc: "cc", bcc: "bcc", signature: "include_signature" },
      cc: ["boss@example.test"],
      bcc: ["books@example.test"],
      files: [{ name: "q4.pdf", size: 3, hash }],
      signature: true,
    } satisfies OutgoingDraft;
    const effect = {
      id: "effect",
      request: {
        ...args,
        cc: ["boss@example.test"],
        bcc: ["books@example.test"],
        attachment: "q4.pdf",
      },
    };
    const send = (extras: { cc?: string; bcc: string; signature: boolean }) =>
      outgoingDraftSubmission(full, values, { cc: "boss@example.test", ...extras });
    const edit = (answer: string, card: OutgoingDraft = full) =>
      editOutgoingDraft(effect, card, answer);

    it("stores the edited or emptied Bcc and a kept signature", () => {
      expect(edit(send({ bcc: "a@example.test; b@example.test", signature: true })!)).toEqual({
        values,
        cc: ["boss@example.test"],
        bcc: ["a@example.test", "b@example.test"],
        signature: true,
        request: {
          ...edited,
          cc: ["boss@example.test"],
          bcc: ["a@example.test", "b@example.test"],
          attachment: "q4.pdf",
          include_signature: true,
        },
      });
      expect(edit(send({ bcc: " ", signature: true })!)?.request).toMatchObject({ bcc: [] });
      expect(send({ bcc: "not-an-address", signature: true })).toBeUndefined();
      const cc = edit(send({ cc: "kim@example.test", bcc: "", signature: true })!);
      expect(cc).toMatchObject({ cc: ["kim@example.test"], request: { cc: ["kim@example.test"] } });
      expect(send({ cc: "nobody", bcc: "", signature: true })).toBeUndefined();
    });

    it("stores false only when the signature was shown and removed", () => {
      const answer = send({ bcc: "books@example.test", signature: false })!;
      expect(edit(answer)).toMatchObject({
        signature: undefined,
        request: { include_signature: false },
      });
      expect(edit(answer, { ...full, signature: undefined })).toBeUndefined();
    });

    it("refuses an answer that leaves out or changes what the card showed", () => {
      const answer = JSON.parse(send({ bcc: "books@example.test", signature: true })!);
      const { cc: _cc, ...noCc } = answer;
      const { bcc: _bcc, ...noBcc } = answer;
      const { files: _files, ...noFiles } = answer;
      for (const hidden of [
        noCc,
        noBcc,
        noFiles,
        { ...answer, files: ["b".repeat(64)] },
        { ...answer, files: [hash, hash] },
        { ...answer, bcc: ["not-an-address"] },
      ])
        expect(edit(JSON.stringify(hidden))).toBeUndefined();
      expect(edit(JSON.stringify(answer), draft)).toBeUndefined();
      expect(
        edit(JSON.stringify(answer), { ...full, bcc: ["other@example.test"] }),
      ).toBeUndefined();
    });

    it("sends a draft with only a signature from an app that predates it", () => {
      const signed = { ...draft, keys: full.keys, signature: true } satisfies OutgoingDraft;
      expect(
        editOutgoingDraft({ id: "effect", request: args }, signed, outgoingDraftAnswer(values)),
      ).toEqual({ values, signature: true, request: { ...edited, include_signature: true } });
    });

    it("adds no signature when the card said the mailbox has none", () => {
      const keys = { ...draft.keys, signature: "include_signature" };
      const unsigned = { ...draft, keys } satisfies OutgoingDraft;
      const request = { ...args, include_signature: true };
      expect(
        editOutgoingDraft({ id: "effect", request }, unsigned, outgoingDraftAnswer(values)),
      ).toEqual({ values, request: { ...edited, include_signature: false } });
    });

    it("refuses a subject the email has no field for", () => {
      const { subject: _subject, ...reply } = args;
      const { subject: _key, ...keys } = draft.keys;
      const card = { ...draft, keys, values: { ...draft.values, subject: "" } } as OutgoingDraft;
      const answered = (subject: string) =>
        editOutgoingDraft(
          { id: "effect", request: reply },
          card,
          outgoingDraftAnswer({ ...values, subject }),
        );
      expect(answered("Typed in an older app")).toBeUndefined();
      expect(answered("")?.request).not.toHaveProperty("subject");
    });
  });
});
