import { CopyTextFallback, useCopyText } from "@rakazo/ui-web";
import type { ComponentPropsWithoutRef } from "react";
import { useCallback, useRef, useState } from "react";
import { CheckIcon, CopyIcon, WrapLinesIcon } from "./icons";
import { useMarkdownCopy } from "./markdown-copy";

export function CopyButton({ read, label }: { read: () => string; label: string }) {
  const copy = useMarkdownCopy();
  const [copied, copyText, copyFailed, resetCopy, failedText] = useCopyText();

  return (
    <>
      <button
        type="button"
        className="rk-chat-markdown-copy"
        onClick={() => copyText(read())}
        aria-label={copied ? copy.copied : label}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
      <CopyTextFallback
        open={copyFailed}
        onOpenChange={resetCopy}
        text={failedText}
        label={label}
      />
    </>
  );
}

export function CodeBlock({
  copyable,
  prose,
  ...props
}: ComponentPropsWithoutRef<"pre"> & { copyable: boolean; prose: boolean }) {
  const copy = useMarkdownCopy();
  const [wrapped, setWrapped] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  // The parser ends a fence's code with a newline the author didn't write.
  const readCode = useCallback(() => (preRef.current?.textContent ?? "").replace(/\n$/, ""), []);

  return (
    <div className="rk-chat-markdown-pre-wrap">
      <pre
        {...props}
        className={
          prose
            ? "rk-chat-markdown-pre-prose"
            : wrapped
              ? "rk-chat-markdown-pre-wrapped"
              : undefined
        }
        ref={preRef}
      />
      {copyable ? (
        <div className="rk-chat-markdown-actions">
          {prose ? null : (
            <button
              type="button"
              className="rk-chat-markdown-copy"
              onClick={() => setWrapped(!wrapped)}
              aria-label={copy.wrapLines}
              aria-pressed={wrapped}
              title={copy.wrapLines}
            >
              <WrapLinesIcon />
            </button>
          )}
          <CopyButton read={readCode} label={copy.copyCode} />
        </div>
      ) : null}
    </div>
  );
}
