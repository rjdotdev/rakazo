// @vitest-environment jsdom
import type { MessageBlock } from "@rakazo/contracts";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useOutgoingDraft } from "./use-outgoing-draft";

type Ask = Extract<MessageBlock, { kind: "ask" }>;

const block: Ask = {
  kind: "ask",
  text: "Gmail",
  status: "pending",
  outgoingDraft: {
    source: "Gmail",
    keys: { to: "to", subject: "subject", body: "body", bcc: "bcc", signature: "sign" },
    values: { kind: "email", to: "sam@example.test", subject: "Q4", body: "Attached." },
    bcc: ["books@example.test"],
    signature: true,
  },
  emailContext: { signature: {} },
};

it("sends what the card shows after each edit, and stays with what went out", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let card!: ReturnType<typeof useOutgoingDraft>;
  function Card({ shown }: { shown: Ask }) {
    card = useOutgoingDraft(
      shown,
      true,
      { pending: false, error: null },
      { signature: { text: "Kim" } },
    );
    return null;
  }
  const show = (shown: Ask) => act(() => root.render(createElement(Card, { shown })));
  const bcc = () => card.copies.find(({ key }) => key === "bcc")!;
  try {
    show(block);
    expect(card.showsSignature).toBe(true);
    act(() => card.removeSignature());
    expect(card.showsSignature).toBe(false);

    act(() => bcc().onChange("books"));
    expect(bcc().invalid).toBe(true);
    expect(card.submission).toBeUndefined();
    // Emptied, the row stays, so another address can be filled in.
    act(() => bcc().onChange(""));
    expect(bcc()).toMatchObject({ value: "", invalid: false });
    act(() => bcc().onChange("legal@example.test"));
    expect(JSON.parse(card.submission!)).toEqual({
      outgoingDraft: block.outgoingDraft!.values,
      bcc: ["legal@example.test"],
      signature: false,
    });

    // Another device answered, so the card shows the stored email, not these edits.
    show({ ...block, status: "answered", answer: "allow" });
    expect(card).toMatchObject({ open: false, status: "approved", showsSignature: true });
    expect(bcc().value).toBe("books@example.test");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
