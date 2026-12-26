import type { EmailContext, MessageBlock, ThreadMessage } from "@rakazo/contracts";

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

const mailbox: EmailContext = {
  from: "morgan@example.test",
  signature: { text: "Morgan Reyes\nOperations · Example Ltd" },
};

const fullEmailDraftAsk: DraftAsk = {
  ...emailDraftAsk,
  approvalEffectId: "full-draft-effect",
  outgoingDraft: undefined,
  text: "Allow Gmail send email?",
  detail: "Recipient email: sam@example.test",
  emailDraft: {
    ...emailDraft,
    keys: { ...emailDraft.keys, cc: "cc", bcc: "bcc", signature: "include_signature" },
    cc: ["priya@example.test"],
    bcc: ["archive@example.test"],
    files: [
      { name: "friday-report.pdf", size: 248_320, hash: "a".repeat(64) },
      { name: "open-questions.docx", size: 18_944, hash: "b".repeat(64) },
    ],
    signature: true,
  },
  emailContext: { id: "email", signature: {} },
};

// What replaces it when a file changed after Send: the edits stay, the signature stays removed.
const changedFileDraftAsk: DraftAsk = {
  ...fullEmailDraftAsk,
  approvalEffectId: "changed-draft-effect",
  emailDraft: {
    ...fullEmailDraftAsk.emailDraft!,
    reason:
      "The file changed after you approved this, so nothing was sent. Check it and approve again.",
    files: [
      { name: "friday-report.pdf", size: 251_904, hash: "c".repeat(64) },
      { name: "open-questions.docx", size: 18_944, hash: "b".repeat(64) },
    ],
    signature: undefined,
  },
};

const answered = {
  subject: "Q4 numbers",
  from: "Sam Lee <sam@example.test>",
  date: "2026-12-24T09:30:00.000Z",
  text: "Hi Morgan,\n\nCould you send me the Q4 numbers before the review on Friday?\nA short summary is fine. I also need the list of open questions, so we can go through them with Priya.\n\nThanks,\nSam",
  link: "https://mail.example.test/thread/1",
};

const replyDraftAsk: DraftAsk = {
  ...emailDraftAsk,
  approvalEffectId: "reply-draft-effect",
  outgoingDraft: undefined,
  emailDraft: {
    source: "Gmail",
    keys: { to: "recipient_email", body: "message_body", signature: "include_signature" },
    values: {
      kind: "email",
      to: "sam@example.test",
      subject: "",
      body: "Hi Sam,\n\nThe numbers are ready. I will send them tomorrow morning.",
    },
    signature: true,
  },
  emailContext: { id: "reply", signature: {}, answered: {} },
};

// Its tool names no recipient, so it keeps the full approval card.
const outlookReplyAsk: DraftAsk = {
  kind: "ask",
  text: "Allow Outlook reply email?",
  approvalEffectId: "outlook-reply-effect",
  status: "pending",
  detail: "Comment: The numbers are ready. I will send them tomorrow morning.",
  emailContext: { id: "outlook", answered: {} },
  actions: [
    { id: "allow", label: "Allow once" },
    { id: "always", label: "Always allow this tool" },
    { id: "deny", label: "Deny" },
  ],
};

const everyone = ["sam@example.test", "priya@example.test", "finance-review@example.test"];

const outlookReplyAllAsk: DraftAsk = {
  ...outlookReplyAsk,
  text: "Allow Outlook reply all?",
  approvalEffectId: "outlook-reply-all-effect",
  emailContext: { id: "outlook-all", answered: { toAll: true } },
};

/** What each card's mailbox said, as its owner's app reads it. */
export const EMAIL_CONTEXTS: Record<string, EmailContext> = {
  email: mailbox,
  reply: { ...mailbox, answered },
  outlook: { answered: { ...answered, replyTo: ["review@example.test"] } },
  "outlook-all": { answered: { ...answered, toAll: true, replyTo: everyone } },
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
  {
    id: "email-replies",
    label: "Email replies",
    messages: [
      bot([replyDraftAsk], { runId: "reply-draft-run" }),
      bot([outlookReplyAsk], { runId: "outlook-reply-run" }),
      bot([outlookReplyAllAsk], { runId: "outlook-reply-all-run" }),
    ],
  },
];
