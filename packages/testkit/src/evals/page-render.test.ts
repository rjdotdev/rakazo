import { describe, expect, it } from "vitest";
import { renderPage } from "./page-render.js";

const working = `export default function Tally() {
  const [count, setCount] = useState(0);
  return (
    <Page title="Tally" width="wide">
      <Statement figure={String(count)}>presses so far</Statement>
      <Button label="Press" onClick={() => setCount(count + 1)} />
      <Button label="Dead" onClick={() => {}} />
    </Page>
  );
}`;

describe("renderPage", () => {
  it("draws the page at both widths and tells working buttons from dead ones", async () => {
    const { images, facts } = await renderPage(working);
    expect(images.map((image) => image.name)).toEqual(["desktop.jpg", "mobile.jpg"]);
    expect(Buffer.from(images[0]!.base64, "base64").subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xd8]),
    );
    expect(facts.error).toBeUndefined();
    expect(facts.overflowsMobile).toBe(false);
    expect(facts.controls).toEqual([
      { label: "Press", changed: true },
      { label: "Dead", changed: false },
    ]);
  }, 60_000);

  it("reports a page that cannot draw, and one that scrolls sideways on a phone", async () => {
    const broken = await renderPage(
      `export default function Broken() { throw new Error("boom"); }`,
    );
    expect(broken.facts.error).toContain("boom");
    const wide = await renderPage(
      `export default function Wide() { return <Page title="Wide"><div style={{ width: 900, height: 10 }} /></Page>; }`,
    );
    expect(wide.facts.overflowsMobile).toBe(true);
  }, 60_000);
});
