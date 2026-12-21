import PostalMime from "postal-mime";
import { describe, expect, it } from "vitest";
import { composeRfc5322Message } from "./eml-composer.js";

const CRLF = "\r\n";

function splitHeadersAndBody(eml: string): { headers: string; body: string } {
  const index = eml.indexOf(CRLF + CRLF);
  expect(index).toBeGreaterThan(0);
  return { headers: eml.slice(0, index), body: eml.slice(index + 4) };
}

function toBytes(content: string | ArrayBuffer | Uint8Array): Uint8Array {
  if (typeof content === "string") return new TextEncoder().encode(content);
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}

function headerNames(rawHeaders: string): string[] {
  return rawHeaders
    .split(CRLF)
    .filter((line) => !line.startsWith(" ") && !line.startsWith("\t"))
    .map((line) => line.slice(0, line.indexOf(":")).toLowerCase());
}

describe("composeRfc5322Message", () => {
  it("serializes plain text with CRLF line endings and round-trips through postal-mime", async () => {
    const eml = await composeRfc5322Message({
      messageId: "msg-1@bots.example.test",
      inReplyTo: "<parent@example.test>",
      references: ["<root@example.test>", "<parent@example.test>"],
      fromAddress: "bot@bots.example.test",
      fromName: "Scout Bot",
      to: ["alice@example.test"],
      cc: ["bob@example.test"],
      subject: "Weekly digest",
      date: new Date("2026-12-20T12:34:56.000Z"),
      text: "Line one\nLine two\r\nLine three",
    });

    expect(/(?<!\r)\n/.test(eml)).toBe(false);
    const parsed = await PostalMime.parse(eml);
    expect(parsed.date).toBe("2026-12-20T12:34:56.000Z");
    expect(parsed.from).toEqual({ name: "Scout Bot", address: "bot@bots.example.test" });
    expect(parsed.to).toEqual([{ name: "", address: "alice@example.test" }]);
    expect(parsed.cc).toEqual([{ name: "", address: "bob@example.test" }]);
    expect(parsed.subject).toBe("Weekly digest");
    expect(parsed.messageId).toBe("<msg-1@bots.example.test>");
    expect(parsed.inReplyTo).toBe("<parent@example.test>");
    expect(parsed.references).toBe("<root@example.test> <parent@example.test>");
    expect(parsed.text).toBe("Line one\nLine two\nLine three\n");
  });

  it("serializes plain text and HTML as multipart/alternative", async () => {
    const eml = await composeRfc5322Message({
      fromAddress: "bot@bots.example.test",
      to: ["alice@example.test"],
      subject: "HTML update",
      date: "2026-12-20T12:34:56.000Z",
      text: "Plain body",
      html: "<p>HTML body</p>",
    });

    expect(eml).toContain("multipart/alternative;");
    const parsed = await PostalMime.parse(eml);
    expect(parsed.text).toBe("Plain body");
    expect(parsed.html).toBe("<p>HTML body</p>");
  });

  it("omits fabricated Message-ID and Date headers when missing or invalid", async () => {
    const eml = await composeRfc5322Message({
      fromAddress: "bot@bots.example.test",
      to: ["alice@example.test"],
      subject: "No ID or valid date",
      date: "not-a-date",
      text: "Hello",
    });

    const names = headerNames(splitHeadersAndBody(eml).headers);
    expect(names).not.toContain("message-id");
    expect(names).not.toContain("date");
  });

  it("preserves attachment names, extensions, punctuation, Unicode, and bytes on round-trip", async () => {
    const binary = new Uint8Array(200);
    for (let i = 0; i < binary.length; i += 1) binary[i] = i;
    const longAscii = `${"a".repeat(82)}.pdf`;
    const maxAscii = `${"x".repeat(251)}.pdf`;
    const longCjk = `${"請".repeat(120)}.pdf`;
    const punctuated = 'Report (1); "final".pdf';

    const eml = await composeRfc5322Message({
      fromAddress: "bot@bots.example.test",
      to: ["alice@example.test"],
      subject: "With attachments",
      date: "2026-12-20T12:34:56.000Z",
      text: "See attached.",
      html: "<p>See attached.</p>",
      attachments: [
        { filename: punctuated, mimeType: "application/pdf", content: binary },
        { filename: longAscii, mimeType: "application/pdf", content: new Uint8Array([1, 2, 3]) },
        { filename: maxAscii, mimeType: "application/pdf", content: new Uint8Array([4, 5, 6]) },
        { filename: longCjk, mimeType: "application/pdf", content: new Uint8Array([7, 8, 9]) },
        {
          filename: "dir/sub\\file.txt",
          mimeType: "text/plain",
          content: new TextEncoder().encode("ok"),
        },
      ],
    });

    expect(/(?<!\r)\n/.test(eml)).toBe(false);
    for (const line of eml.split(CRLF)) {
      expect(line.length).toBeLessThanOrEqual(998);
    }

    const parsed = await PostalMime.parse(eml);
    expect(parsed.attachments.map((item) => item.filename)).toEqual([
      punctuated,
      longAscii,
      maxAscii,
      longCjk,
      "dir_sub_file.txt",
    ]);
    expect(toBytes(parsed.attachments[0]!.content)).toEqual(binary);
    expect(parsed.attachments[0]!.mimeType).toBe("application/pdf");
    expect(toBytes(parsed.attachments[1]!.content)).toEqual(new Uint8Array([1, 2, 3]));
    expect(toBytes(parsed.attachments[2]!.content)).toEqual(new Uint8Array([4, 5, 6]));
    expect(toBytes(parsed.attachments[3]!.content)).toEqual(new Uint8Array([7, 8, 9]));
  });

  it("strips CR/LF header injection across headers, recipients, and attachment metadata", async () => {
    const eml = await composeRfc5322Message({
      messageId: "<ok@example.test>\r\nBcc: evil@attacker.test",
      fromAddress: "bot@example.test\r\nBcc: evil@attacker.test",
      fromName: "Bot\r\nX-Injected: yes",
      to: ["alice@example.test\r\nBcc: evil@attacker.test"],
      cc: ["bob@example.test\nX-Cc: injected"],
      subject: "Hello\r\nBcc: evil@attacker.test\r\n\r\nSpoofed body",
      date: "2026-12-20T12:34:56.000Z",
      text: "Real body",
      attachments: [
        {
          filename: 'file.txt"\r\nX-File: bad',
          mimeType: "text/plain; charset=utf-8\r\nX-Mime: bad",
          content: new TextEncoder().encode("ok"),
        },
      ],
    });

    const { headers, body } = splitHeadersAndBody(eml);
    const names = headerNames(headers);
    expect(names).not.toContain("bcc");
    expect(names).not.toContain("x-injected");
    expect(names).not.toContain("x-cc");
    expect(body).not.toContain("\r\nX-File:");
    expect(body).not.toContain("\r\nX-Mime:");
    expect(body).toContain("Content-Type: application/octet-stream;");

    const parsed = await PostalMime.parse(eml);
    expect(parsed.subject).toBe("Hello Bcc: evil@attacker.test Spoofed body");
    expect(parsed.text).toBe("Real body");
  });

  it("MIME-encodes non-ASCII subjects, sender names, and bodies without quoting encoded-words", async () => {
    const subject = "Résumé日本語テスト 🚀 quarterly update with extra unicode words";
    const fromName = "Zoë Müller";
    const bodyText = "こんにちは世界 🌍";
    const eml = await composeRfc5322Message({
      fromAddress: "bot@example.test",
      fromName,
      to: ["alice@example.test"],
      subject,
      date: "2026-12-20T12:34:56.000Z",
      text: bodyText,
    });

    const { headers } = splitHeadersAndBody(eml);
    const fromHeader = headers.split(CRLF).find((line) => line.startsWith("From: "))!;
    expect(fromHeader).toMatch(/^From: =\?UTF-8\?B\?.+\?= <bot@example\.test>$/);
    expect(fromHeader).not.toContain('"=?');

    const parsed = await PostalMime.parse(eml);
    expect(parsed.from).toEqual({ name: fromName, address: "bot@example.test" });
    expect(parsed.subject).toBe(subject);
    expect(parsed.text).toBe(bodyText);
  });

  it("preserves valid quoted local parts, repeated spaces, and angle brackets in addresses", async () => {
    const eml = await composeRfc5322Message({
      fromAddress: '"first  last"@example.test',
      fromName: "Sender",
      to: ['"Doe, Jane" <"team  alpha"@example.test>', '"a<b"@example.test', '"c>d"@example.test'],
      cc: ['"ops\r\ngroup"@example.test', '"two  spaces"@example.test'],
      subject: "Quoted locals",
      date: "2026-12-20T12:34:56.000Z",
      text: "Hello",
    });

    const parsed = await PostalMime.parse(eml);
    expect(parsed.from).toEqual({ name: "Sender", address: '"first  last"@example.test' });
    expect(parsed.to).toEqual([
      { name: "Doe, Jane", address: '"team  alpha"@example.test' },
      { name: "", address: '"a<b"@example.test' },
      { name: "", address: '"c>d"@example.test' },
    ]);
    expect(parsed.cc).toEqual([
      { name: "", address: '"ops group"@example.test' },
      { name: "", address: '"two  spaces"@example.test' },
    ]);
  });

  it("handles angle brackets inside display names without triggering quoted-local overrides", async () => {
    const eml = await composeRfc5322Message({
      fromAddress: "bot@example.test",
      to: ['"Alice <VIP>" <alice@example.test>'],
      subject: "Display brackets",
      date: "2026-12-20T12:34:56.000Z",
      text: "Hello",
    });

    const parsed = await PostalMime.parse(eml);
    expect(parsed.to).toEqual([{ name: "Alice <VIP>", address: "alice@example.test" }]);
  });

  it("folds long ASCII headers and wraps overlong body lines within RFC 5322 limits", async () => {
    const longSubject =
      "Quarterly operational summary for engineering product design and customer support teams across regions";
    const longLine = "a".repeat(1100);
    const eml = await composeRfc5322Message({
      fromAddress: "bot@example.test",
      to: ["alice@example.test"],
      subject: longSubject,
      date: "2026-12-20T12:34:56.000Z",
      text: longLine,
    });

    for (const line of eml.split(CRLF)) {
      expect(line.length).toBeLessThanOrEqual(78);
    }
    const parsed = await PostalMime.parse(eml);
    expect(parsed.subject).toBe(longSubject);
    expect(parsed.text).toBe(longLine);
  });
});
