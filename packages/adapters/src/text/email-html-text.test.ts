import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import { mailText } from "../integrations/email-context.js";
import { emailHtmlText } from "./email-html-text.js";

const KB = 1024;
const fill = (part: string, size: number) => part.repeat(Math.ceil(size / part.length));

describe("emailHtmlText", () => {
  it.each([
    ["<p>Hi Sam,</p><p>See you <b>Friday</b>.</p>", "Hi Sam,\nSee you Friday."],
    ["one<br>two<br/>three", "one\ntwo\nthree"],
    ["<p>first<p>second", "first\nsecond"],
    ["<div><div>nested</div></div>after", "nested\n\nafter"],
    ["<title>T</title><style>p{}</style><script>if (a<b) x()</script>Text", "Text"],
    ["<head><meta charset=utf-8><title>T</title></head><body>Body</body>", "Body"],
    ["a<!-- <p>no</p> -->b", "ab"],
    ['<p style="color:red;display:none">secret <b>x</b></p>shown', "shown"],
    ["<span hidden>secret</span>shown", "shown"],
    ['<span style="font-size:0px">secret</span>shown', "shown"],
    ['<span style="font-size:0.9em">shown</span>', "shown"],
    ["Tom &amp; Ana &lt;ana@example.test&gt;", "Tom & Ana <ana@example.test>"],
    ["1 < 2 and 3 > 2", "1 < 2 and 3 > 2"],
    ['<img alt="a > b" src="x">after', "after"],
    ["</p></div>stray</b>", "stray"],
    ["cut <b", "cut"],
  ])("reads %j as a person would", (html, text) => {
    expect(emailHtmlText(html, 1_000)).toBe(text);
  });

  it("names where a link leads unless its text already does", () => {
    const link = (text: string) => `<a href="https://a.example.test/x">${text}</a>`;
    expect(emailHtmlText(link("My bank"), 1_000)).toBe("My bank (https://a.example.test/x)");
    expect(emailHtmlText(link("https://a.example.test/x"), 1_000)).toBe("https://a.example.test/x");
    expect(emailHtmlText('<a href="javascript:x()">Go</a>', 1_000)).toBe("Go");
  });
});

describe("mailText", () => {
  it("goes by what the mail service says, and looks at the text only without it", () => {
    expect(mailText("<p>Hi</p>")).toBe("Hi");
    expect(mailText("<p>Hi</p>", false)).toBe("<p>Hi</p>");
    expect(mailText("Tom <tom@example.test> wrote")).toBe("Tom <tom@example.test> wrote");
    expect(mailText("Hi <i>Sam</i>", true)).toBe("Hi Sam");
  });

  // Nothing can stop a parser once it runs, so no email may keep it busy for long.
  it.each([
    ["nested tags", '<div style="font-size:1px">', 50 * KB],
    ["nested tags", '<div style="font-size:1px">', KB * KB],
    ["nested bold", "<b>", KB * KB],
    ["paragraphs that close each other", "<p><table>", KB * KB],
    ["closing tags without an opening one", "<b></i>", KB * KB],
    ["broken link tags", "<a ", KB * KB],
    ["broken links in links", '<a href="https://x.example.test/">', KB * KB],
    ["unfinished comments", "<!-", KB * KB],
    ["unfinished quotes", "<a b='", KB * KB],
    ["one very long attribute", "x", 5 * KB * KB],
    ["spaces", " ", 5 * KB * KB],
    ["line ends", " \n", 5 * KB * KB],
    ["plain text", "word ", 5 * KB * KB],
  ])("reads %s (%j, %i characters) quickly", (name, part, size) => {
    const filled = fill(part, size);
    const email = name.includes("attribute") ? `<p title="${filled}">Hi</p>` : filled;
    for (const isHtml of [undefined, true, false]) {
      let text = "";
      expectLinearTime(() => {
        text = mailText(email, isHtml);
      });
      expect(text.length).toBeLessThanOrEqual(8_000);
    }
  });
});
