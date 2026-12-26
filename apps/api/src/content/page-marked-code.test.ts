import { expect, it } from "vitest";
import { markedPageCode } from "./page-marked-code.js";

const page = (text: string, blocks = 1) =>
  `export default function App() {\n  return (\n    <Page title="Plan">\n${`      <Text>${text}</Text>\n`.repeat(blocks)}    </Page>\n  );\n}\n`;

it("makes a version once, also when it is opened twice at the same time", async () => {
  const version = { id: "once", source: page("Ship") };
  const [one, two] = await Promise.all([markedPageCode(version), markedPageCode(version)]);
  expect(one?.marks.map((mark) => mark.name)).toContain("Text");
  expect(two).toBe(one);
  expect(await markedPageCode(version)).toBe(one);
  expect(await markedPageCode({ id: "other", source: page("Sail") })).not.toBe(one);
});

it("gives nothing for a page whose places take too long to find, which then opens without", async () => {
  const links = Array.from(
    { length: 800 },
    (_, i) =>
      `const C${i} = () => <Section><Text>Hi ${i}</Text>${i ? `<C${i - 1} />` : ""}</Section>;`,
  );
  const source = `${links.join("\n")}\n${page("Ship").replace("<Text>", "<C799 /><Text>")}`;
  expect(await markedPageCode({ id: "long", source })).toBeUndefined();
});

it("lets other work in between the steps of a large page", async () => {
  await markedPageCode({ id: "warm", source: page("Warm") });
  let turns = 0;
  let isDone = false;
  const other = () => {
    turns += 1;
    if (!isDone) setImmediate(other);
  };
  setImmediate(other);
  await markedPageCode({ id: "large", source: page("Ship", 200) });
  isDone = true;
  expect(turns).toBeGreaterThanOrEqual(3);
});

it("keeps only as much as fits, the versions opened last", async () => {
  const open = (id: string) => markedPageCode({ id, source: page(id.repeat(20_000), 100) });
  const first = await open("a");
  const second = await open("b");
  for (const id of ["c", "d", "e", "f", "g", "h", "i", "j", "k", "l"]) {
    await open(id);
    expect(await open("b")).toBe(second);
  }
  const again = await open("a");
  expect(again).not.toBe(first);
  expect(again).toEqual(first);
}, 60_000);
