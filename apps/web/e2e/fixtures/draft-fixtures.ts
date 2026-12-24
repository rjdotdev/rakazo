import type { MessageBlock, ThreadMessage } from "@rakazo/contracts";

type DraftAsk = Extract<MessageBlock, { kind: "ask" }>;

export const emailDraftAsk: DraftAsk = {
  kind: "ask",
  text: "Gmail",
  approvalEffectId: "draft-effect",
  status: "pending",
  actions: [
    { id: "allow", label: "Send" },
    { id: "deny", label: "Discard" },
  ],
  outgoingDraft: {
    source: "Gmail",
    keys: { to: "recipient_email", subject: "subject", body: "body" },
    values: {
      kind: "email",
      to: "sam@example.test",
      subject: "Friday handoff",
      body: "Hi Sam,\n\nThe report is ready for review. Could you take a look before Friday?\n\nThanks!",
    },
  },
};

const emailDraft = emailDraftAsk.outgoingDraft!;

const fullEmailDraftAsk: DraftAsk = {
  ...emailDraftAsk,
  approvalEffectId: "full-draft-effect",
  outgoingDraft: {
    ...emailDraft,
    keys: { ...emailDraft.keys, bcc: "bcc", signature: "include_signature" },
    bcc: ["archive@example.test"],
    files: [
      { name: "friday-report.pdf", size: 248_320, hash: "a".repeat(64) },
      { name: "open-questions.docx", size: 18_944, hash: "b".repeat(64) },
    ],
    signature: true,
  },
};

// What replaces it when a file changed after Send: the edits stay, the signature stays removed.
const changedFileDraftAsk: DraftAsk = {
  ...fullEmailDraftAsk,
  approvalEffectId: "changed-draft-effect",
  detail:
    "An attached file changed, so this email was not sent. Check the new file and send again.",
  outgoingDraft: {
    ...fullEmailDraftAsk.outgoingDraft!,
    files: [
      { name: "friday-report.pdf", size: 251_904, hash: "c".repeat(64) },
      { name: "open-questions.docx", size: 18_944, hash: "b".repeat(64) },
    ],
    signature: undefined,
  },
};

// A public reply: the card edits its words, never which post it answers.
const postDraftAsk: MessageBlock = {
  kind: "ask",
  text: "X",
  approvalEffectId: "post-effect",
  status: "pending",
  actions: [
    { id: "allow", label: "Post" },
    { id: "deny", label: "Discard" },
  ],
  outgoingDraft: {
    source: "X",
    keys: { body: "text", replyTo: "reply_in_reply_to_tweet_id" },
    replyLink: "https://x.com/i/web/status/1900000000000000000",
    values: {
      kind: "post",
      replyTo: "1900000000000000000",
      body: "Thanks for trying the beta! The fix for exports ships on Friday.",
    },
  },
};

export const draftScenarios = (
  bot: (blocks: MessageBlock[], extra: { runId: string }) => ThreadMessage,
) => [
  {
    id: "post-draft",
    label: "Post draft",
    messages: [bot([postDraftAsk], { runId: "post-run" })],
  },
  {
    id: "email-drafts",
    label: "Email drafts",
    messages: [
      bot([fullEmailDraftAsk], { runId: "full-draft-run" }),
      bot([{ ...fullEmailDraftAsk, status: "answered", answer: "allow", expired: true }], {
        runId: "old-draft-run",
      }),
      bot([changedFileDraftAsk], { runId: "changed-draft-run" }),
    ],
  },
];
