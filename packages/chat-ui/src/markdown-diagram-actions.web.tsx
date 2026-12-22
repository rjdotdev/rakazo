import { bestEffort } from "@rakazo/logging/best-effort";
import type { ReactNode, RefObject } from "react";
import { useState } from "react";
import { useTimeout } from "./hooks";
import { CheckIcon, ImageIcon } from "./icons";
import { useMarkdownCopy } from "./markdown-copy";
import { DownloadIcon, downloadBlob } from "./markdown-table";
import { mermaidPng } from "./mermaid.web";

/** A diagram's toolbar: copy or download it as a PNG, beside the buttons passed in. */
export function DiagramActions({
  imageRef,
  children,
}: {
  imageRef: RefObject<HTMLImageElement | null>;
  children: ReactNode;
}) {
  const copy = useMarkdownCopy();
  const [status, setStatus] = useState<"busy" | "copied" | "failed">();
  useTimeout(() => setStatus(undefined), status === "copied" ? 2_000 : null);
  const copyLabel = status === "copied" ? copy.copied : copy.copyDiagramImage;

  async function exportPng(toClipboard: boolean) {
    const image = imageRef.current;
    if (!image) return;
    setStatus("busy");
    try {
      const png = mermaidPng(image);
      if (toClipboard) {
        void bestEffort("render diagram PNG", png);
        // ClipboardItem takes the pending PNG, so the write starts inside the click.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      } else {
        downloadBlob("diagram.png", await png);
      }
      setStatus(toClipboard ? "copied" : undefined);
    } catch {
      setStatus("failed");
    }
  }

  return (
    <>
      <div className="rk-chat-markdown-actions">
        {typeof ClipboardItem === "function" ? (
          <button
            type="button"
            className="rk-chat-markdown-copy"
            onClick={() => void exportPng(true)}
            disabled={status === "busy"}
            aria-label={copyLabel}
            title={copyLabel}
          >
            {status === "copied" ? <CheckIcon /> : <ImageIcon />}
          </button>
        ) : null}
        <button
          type="button"
          className="rk-chat-markdown-copy"
          onClick={() => void exportPng(false)}
          disabled={status === "busy"}
          aria-label={copy.downloadDiagramPng}
          title={copy.downloadDiagramPng}
        >
          <DownloadIcon />
        </button>
        {children}
      </div>
      {status === "failed" ? <p role="alert">{copy.diagramPngFailed}</p> : null}
    </>
  );
}
