import type { MessageBlock } from "@rakazo/contracts";
import { SLIDE_SAMPLE_MIME_TYPE } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { attachmentGroups } from "./attachment-groups";

const image = (name: string, mimeType = "image/png"): MessageBlock => ({
  kind: "image",
  artifactId: `id-${name}`,
  name,
  mimeType,
});
const file: MessageBlock = {
  kind: "file",
  artifactId: "id-notes",
  mimeType: "text/plain",
  name: "notes.txt",
  size: 12,
};

const shape = (blocks: MessageBlock[]) =>
  attachmentGroups(blocks).map((group) =>
    group.kind === "single" ? group.attachment.name : group.pictures.map((picture) => picture.name),
  );

it("stacks every run of inline pictures and keeps a lone picture single", () => {
  expect(
    shape([
      image("logo.svg", "image/svg+xml"),
      image("a.png"),
      image("b.png"),
      file,
      image("c.png"),
      { kind: "text", text: "and" },
      image("d.png"),
      image("e.svg", "image/svg+xml"),
      image("f.png"),
      image("g.png"),
    ]),
  ).toEqual([
    "logo.svg",
    ["a.png", "b.png"],
    "notes.txt",
    "c.png",
    "d.png",
    "e.svg",
    ["f.png", "g.png"],
  ]);
});

it("sets slide samples apart from other pictures", () => {
  const samples = ["Clean.png", "Bold.png"].map((name) => image(name, SLIDE_SAMPLE_MIME_TYPE));
  expect(attachmentGroups(samples).map((group) => group.kind)).toEqual(["samples"]);
  expect(attachmentGroups([...samples, image("a.png")])[0]?.kind).toBe("pictures");
});
