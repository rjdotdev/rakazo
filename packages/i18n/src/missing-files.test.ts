import { i18n } from "@lingui/core";
import { beforeAll, expect, it } from "vitest";
import { missingFilesText } from "./missing-files";

beforeAll(() => i18n.activate("en"));

it.each([
  [{ count: 1, names: ["a.webm"] }, "1 file could not be copied", "a.webm"],
  [{ count: 3, names: ["a.webm", "b.svg"] }, "3 files could not be copied", "a.webm, b.svg…"],
  [{ names: [] }, "Any files it made could not be copied", ""],
])("says which of %o are missing", (missing, label, names) => {
  expect(missingFilesText(missing)).toMatchObject({ label, names });
});
