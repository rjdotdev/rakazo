import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse } from "@babel/parser";

const directive =
  /^(?:@(?:ts-(?:expect-error|ignore|check|nocheck)|vitest-environment|jsx\w*|preserve|license)\b|biome-ignore(?:-all|-start|-end)?\s|\/\s*<reference\s|[#@]__PURE__|compat-shim\(after v)/;
const license = /^(?:!\s*)?(?:Copyright\b|SPDX-License-Identifier:|@license\b|Licensed under\b)/i;
const external = /^External \([^\n()]+\): \S/;

export function commentsToRemove(file, text, ranges) {
  const { comments, program } = parse(text, {
    sourceType: "unambiguous",
    attachComment: false,
    plugins: [
      "decorators-legacy",
      ...(file.endsWith("x") ? ["jsx"] : []),
      ...(/\.[cm]?tsx?$/.test(file) ? [["typescript", { dts: file.endsWith(".d.ts") }]] : []),
    ],
  });
  return comments.flatMap(({ loc, value, start }) => {
    if (!ranges.some(([from, to]) => from <= loc.end.line && loc.start.line <= to)) return [];
    const body = value.replace(/^\s*\*?\s*/, "");
    if (directive.test(body) || external.test(body)) return [];
    if (
      license.test(body) &&
      start < (program.directives[0]?.start ?? program.body[0]?.start ?? text.length)
    )
      return [];
    return [`${file}:${loc.start.line}`];
  });
}

if (import.meta.main) {
  const { BASE_SHA, GITHUB_EVENT_NAME } = process.env;
  const base = BASE_SHA || (GITHUB_EVENT_NAME === "pull_request" ? "HEAD^1" : "HEAD");
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "core.quotePath=false", ...args, "--", "*.[jt]s", "*.[jt]sx", "*.[cm][jt]s"],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
  const diff = git("diff", "--no-color", "--unified=0", "--diff-filter=AMR", base);
  const failures = [];
  for (const file of git("ls-files", "--others", "--exclude-standard", "-z").split("\0")) {
    if (file) failures.push(...commentsToRemove(file, readFileSync(file, "utf8"), [[1, Infinity]]));
  }
  for (const patch of diff.split(/^diff --git /m)) {
    const file = patch.match(/^\+\+\+ b\/(.+)$/m)?.[1]?.trimEnd();
    if (!file) continue;
    const ranges = [];
    for (const [, line, count = "1"] of patch.matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm)) {
      if (Number(count)) ranges.push([Number(line), Number(line) + Number(count) - 1]);
    }
    if (ranges.length) failures.push(...commentsToRemove(file, readFileSync(file, "utf8"), ranges));
  }
  if (failures.length) {
    console.error(
      "Remove narration. Express the rule in names, types or checks. For an external constraint use 'External (system): reason'.",
    );
    console.error(failures.join("\n"));
    process.exitCode = 1;
  }
}
