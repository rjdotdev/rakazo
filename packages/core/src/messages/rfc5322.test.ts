import { describe, expect, it } from "vitest";
import { sanitizeEmlFilename, serializeRfc5322Message } from "./rfc5322.js";

const CRLF = "\r\n";

function splitHeadersAndBody(eml: string): { headers: string; body: string } {
  const index = eml.indexOf(CRLF + CRLF);
  expect(index).toBeGreaterThan(0);
  return { headers: eml.slice(0, index), body: eml.slice(index + 4) };
}

function unfoldHeaders(rawHeaders: string): string[] {
  return rawHeaders.replaceAll(CRLF + " ", " ").split(CRLF);
}

function decodeEncodedWords(value: string): string {
  return value.replaceAll(/=\?UTF-8\?B\?([^?]+)\?=\s*(?==\?UTF-8\?B\?|$)/g, (_, b64: string) =>
    Buffer.from(b64, "base64").toString("utf8"),
  );
}

function headerValue(headers: string[], name: string): string | undefined {
  const prefix = `${name}: `;
  const line = headers.find((entry) => entry.startsWith(prefix));
  return line?.slice(prefix.length);
}

function extractBoundary(contentType: string): string {
  const match = /boundary="([^"]+)"/.exec(contentType);
  expect(match).not.toBeNull();
  return match![1]!;
}

describe("serializeRfc5322Message", () => {
  it("serializes a plain text message with RFC 5322 headers and CRLF line endings", () => {
    const eml = serializeRfc5322Message({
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

    const { headers, body } = splitHeadersAndBody(eml);
    const lines = unfoldHeaders(headers);

    expect(headerValue(lines, "Date")).toBe("Sun, 20 Dec 2026 12:34:56 +0000");
    expect(headerValue(lines, "From")).toBe('"Scout Bot" <bot@bots.example.test>');
    expect(headerValue(lines, "To")).toBe("alice@example.test");
    expect(headerValue(lines, "Cc")).toBe("bob@example.test");
    expect(headerValue(lines, "Subject")).toBe("Weekly digest");
    expect(headerValue(lines, "Message-ID")).toBe("<msg-1@bots.example.test>");
    expect(headerValue(lines, "In-Reply-To")).toBe("<parent@example.test>");
    expect(headerValue(lines, "References")).toBe("<root@example.test> <parent@example.test>");
    expect(headerValue(lines, "MIME-Version")).toBe("1.0");
    expect(headerValue(lines, "Content-Type")).toBe("text/plain; charset=UTF-8");
    expect(headerValue(lines, "Content-Transfer-Encoding")).toBe("7bit");
    expect(body).toBe("Line one\r\nLine two\r\nLine three\r\n");
  });

  it("serializes plain text and HTML as multipart/alternative", () => {
    const eml = serializeRfc5322Message({
      fromAddress: "bot@bots.example.test",
      to: ["alice@example.test"],
      subject: "HTML update",
      date: "2026-12-20T12:34:56.000Z",
      text: "Plain body",
      html: "<p>HTML body</p>",
    });

    const { headers, body } = splitHeadersAndBody(eml);
    const contentType = headerValue(unfoldHeaders(headers), "Content-Type")!;
    expect(contentType).toContain("multipart/alternative;");
    const boundary = extractBoundary(contentType);

    expect(body).toContain(`--${boundary}${CRLF}Content-Type: text/plain; charset=UTF-8`);
    expect(body).toContain("Plain body");
    expect(body).toContain(`--${boundary}${CRLF}Content-Type: text/html; charset=UTF-8`);
    expect(body).toContain("<p>HTML body</p>");
    expect(body.trimEnd().endsWith(`--${boundary}--`)).toBe(true);
  });

  it("encodes attachments as base64 in multipart/mixed, wrapping lines at 76 chars", () => {
    const payload = new Uint8Array(200);
    for (let i = 0; i < payload.length; i += 1) payload[i] = i;

    const eml = serializeRfc5322Message({
      fromAddress: "bot@bots.example.test",
      to: ["alice@example.test"],
      subject: "With attachment",
      date: "2026-12-20T12:34:56.000Z",
      text: "See attached.",
      html: "<p>See attached.</p>",
      attachments: [
        {
          filename: "quarterly report.bin",
          mimeType: "application/octet-stream",
          content: payload,
        },
      ],
    });

    const { headers, body } = splitHeadersAndBody(eml);
    const contentType = headerValue(unfoldHeaders(headers), "Content-Type")!;
    expect(contentType).toContain("multipart/mixed;");
    const mixedBoundary = extractBoundary(contentType);
    const parts = body.split(`--${mixedBoundary}`);
    expect(parts.length).toBeGreaterThanOrEqual(4);

    expect(parts[1]).toContain("Content-Type: multipart/alternative;");
    expect(parts[1]).toContain("See attached.");
    expect(parts[1]).toContain("<p>See attached.</p>");

    const attachmentPart = splitHeadersAndBody(parts[2]!.slice(CRLF.length));
    expect(attachmentPart.headers).toContain(
      'Content-Type: application/octet-stream; name="quarterly-report.bin"',
    );
    expect(attachmentPart.headers).toContain(
      'Content-Disposition: attachment; filename="quarterly-report.bin"',
    );
    expect(attachmentPart.headers).toContain("Content-Transfer-Encoding: base64");

    const b64Lines = attachmentPart.body.trimEnd().split(CRLF);
    for (const line of b64Lines) {
      expect(line.length).toBeLessThanOrEqual(76);
    }
    const decoded = new Uint8Array(Buffer.from(b64Lines.join(""), "base64"));
    expect(decoded).toEqual(payload);
  });

  it("strips CR/LF header injection across headers, recipients, and attachment metadata", () => {
    const eml = serializeRfc5322Message({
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
    const lines = unfoldHeaders(headers);
    const names = lines.map((line) => line.slice(0, line.indexOf(":")).toLowerCase());

    expect(names).not.toContain("bcc");
    expect(names).not.toContain("x-injected");
    expect(names).not.toContain("x-cc");
    expect(headerValue(lines, "Subject")).not.toContain("\r");
    expect(headerValue(lines, "Subject")).not.toContain("\n");
    expect(body).not.toContain("x-file:");
    expect(body).not.toContain("x-mime:");
    expect(body).toContain("Content-Type: application/octet-stream;");
  });

  it("MIME-encodes non-ASCII subjects, sender names, bodies, and attachment filenames", () => {
    const subject = "Résumé日本語テスト 🚀 quarterly update with extra unicode words";
    const fromName = "Zoë Müller";
    const bodyText = "こんにちは世界 🌍";
    const eml = serializeRfc5322Message({
      fromAddress: "bot@example.test",
      fromName,
      to: ["alice@example.test"],
      subject,
      date: "2026-12-20T12:34:56.000Z",
      text: bodyText,
      attachments: [
        {
          filename: "請求書.pdf",
          mimeType: "application/pdf",
          content: new Uint8Array([1, 2, 3]),
        },
      ],
    });

    const { headers, body } = splitHeadersAndBody(eml);
    const lines = unfoldHeaders(headers);

    const rawSubject = headerValue(lines, "Subject")!;
    expect(rawSubject).toContain("=?UTF-8?B?");
    for (const chunk of rawSubject.split(" ")) {
      if (chunk.startsWith("=?")) expect(chunk.length).toBeLessThanOrEqual(75);
    }
    expect(decodeEncodedWords(rawSubject.replaceAll(" ", ""))).toBe(decodeEncodedWords(rawSubject));
    const decodedSubject = rawSubject
      .split(" ")
      .map((token) =>
        token.startsWith("=?UTF-8?B?") && token.endsWith("?=")
          ? Buffer.from(token.slice(10, -2), "base64").toString("utf8")
          : token,
      )
      .join("");
    expect(decodedSubject).toBe(subject);

    const fromHeader = headerValue(lines, "From")!;
    expect(fromHeader).toMatch(/^=\?UTF-8\?B\?.+\?= <bot@example\.test>$/);
    expect(fromHeader).not.toContain('"=?');

    expect(body).toContain("Content-Transfer-Encoding: base64");
    expect(body).toContain(Buffer.from(bodyText, "utf8").toString("base64"));
    const reassembled = body
      .split(CRLF)
      .filter((line) => line.startsWith(" filename*") || line.includes("filename*="))
      .map((line) => line.slice(line.indexOf("=") + 1).replace(/;$/, ""))
      .join("");
    expect(reassembled.startsWith("UTF-8''")).toBe(true);
    expect(decodeURIComponent(reassembled.slice("UTF-8''".length))).toBe("請求書.pdf");
  });

  it("preserves valid quoted local parts and repeated spaces while stripping header controls", () => {
    const eml = serializeRfc5322Message({
      fromAddress: '"first  last"@example.test',
      fromName: "Sender",
      to: ['"Doe, Jane" <"team  alpha"@example.test>', '"a<b"@example.test'],
      cc: ['"ops\r\ngroup"@example.test', '"two  spaces"@example.test'],
      subject: "Quoted locals",
      date: "2026-12-20T12:34:56.000Z",
      text: "Hello",
    });

    const { headers } = splitHeadersAndBody(eml);
    const lines = unfoldHeaders(headers);
    expect(headerValue(lines, "From")).toBe('"Sender" <"first  last"@example.test>');
    expect(headerValue(lines, "To")).toBe(
      '"Doe, Jane" <"team  alpha"@example.test>, "a<b"@example.test',
    );
    expect(headerValue(lines, "Cc")).toBe('"ops group"@example.test, "two  spaces"@example.test');
  });

  it("folds long Unicode attachment filenames into RFC 2231 continuations under 78 chars", () => {
    const longFilename = `${"請".repeat(120)}.pdf`;
    const eml = serializeRfc5322Message({
      fromAddress: "bot@example.test",
      to: ["alice@example.test"],
      subject: "Long Unicode filename",
      date: "2026-12-20T12:34:56.000Z",
      text: "See attached.",
      attachments: [
        {
          filename: longFilename,
          mimeType: "application/pdf",
          content: new Uint8Array([1, 2, 3]),
        },
      ],
    });

    const { body } = splitHeadersAndBody(eml);
    const rawLines = body.split(CRLF);
    const filenameLines = rawLines.filter(
      (line) => line.startsWith(" filename*") || line.includes("filename*="),
    );
    expect(filenameLines.length).toBeGreaterThan(1);
    for (const line of rawLines) {
      if (line.startsWith(" name*") || line.startsWith(" filename*")) {
        expect(line.length).toBeLessThanOrEqual(78);
      }
      expect(line.length).toBeLessThanOrEqual(998);
    }
    const reassembled = filenameLines
      .map((line) => line.slice(line.indexOf("=") + 1).replace(/;$/, ""))
      .join("");
    expect(reassembled.startsWith("UTF-8''")).toBe(true);
    expect(decodeURIComponent(reassembled.slice("UTF-8''".length))).toBe(longFilename);
  });

  it("folds long ASCII header lines to 78 characters and switches overlong body lines to base64", () => {
    const longSubject =
      "Quarterly operational summary for engineering product design and customer support teams across regions";
    const longLine = "a".repeat(1100);
    const eml = serializeRfc5322Message({
      fromAddress: "bot@example.test",
      to: ["alice@example.test"],
      subject: longSubject,
      date: "2026-12-20T12:34:56.000Z",
      text: longLine,
    });

    const { headers, body } = splitHeadersAndBody(eml);
    const subjectLine = headers
      .split(CRLF)
      .filter(
        (line, idx, all) =>
          line.startsWith("Subject: ") ||
          (idx > 0 && line.startsWith(" ") && all[idx - 1]!.includes("summary")),
      );
    expect(subjectLine.length).toBeGreaterThan(1);
    for (const line of headers.split(CRLF)) {
      if (line.startsWith("Subject: ") || line.startsWith(" ")) {
        expect(line.length).toBeLessThanOrEqual(78);
      }
    }
    expect(headerValue(unfoldHeaders(headers), "Subject")).toBe(longSubject);
    expect(headers).toContain("Content-Transfer-Encoding: base64");
    const decoded = Buffer.from(body.replaceAll(CRLF, ""), "base64").toString("utf8");
    expect(decoded).toBe(longLine);
  });
});

describe("sanitizeEmlFilename", () => {
  it("strips unsafe characters, path traversal, and duplicate .eml extensions", () => {
    expect(sanitizeEmlFilename("../../Q4 Report: Final?.eml")).toBe("Q4-Report-Final.eml");
    expect(sanitizeEmlFilename("Hello\r\nBcc: evil")).toBe("Hello-Bcc-evil.eml");
    expect(sanitizeEmlFilename("日本語", "message-abc")).toBe("message-abc.eml");
    expect(sanitizeEmlFilename("")).toBe("message.eml");
    expect(sanitizeEmlFilename("a".repeat(150)).length).toBeLessThanOrEqual(84);
  });
});
