import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTimeout } from "./hooks";
import { CheckIcon, DownloadIcon, ImageIcon } from "./icons";
import { useMarkdownCopy } from "./markdown-copy";
import { CopyButton } from "./markdown-copy-button.web";
import { mermaidSvgImage } from "./mermaid";
import { canCopyPngImage, copyMermaidPng, downloadMermaidPng, useMermaidSvg } from "./mermaid.web";

const DIAGRAM_COPIED_FEEDBACK_MS = 2_000;

export function MermaidDiagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const copy = useMarkdownCopy();
  const svg = useMermaidSvg(source);
  const [copiedAttempt, setCopiedAttempt] = useState<number | null>(null);
  const [copyingImage, setCopyingImage] = useState(false);
  const [downloadingPng, setDownloadingPng] = useState(false);
  const [actionError, setActionError] = useState<"clipboard" | "export" | null>(null);
  const mountedRef = useRef(true);
  const copyAttemptRef = useRef(0);
  const readSource = useCallback(() => source, [source]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copyAttemptRef.current += 1;
    };
  }, []);

  useTimeout(
    () => setCopiedAttempt(null),
    copiedAttempt === null ? null : DIAGRAM_COPIED_FEEDBACK_MS,
    copiedAttempt,
  );

  const handleCopyImage = useCallback(async () => {
    if (!svg) return;
    const attempt = ++copyAttemptRef.current;
    setCopiedAttempt(null);
    setActionError(null);
    setCopyingImage(true);
    try {
      const result = await copyMermaidPng(svg);
      if (!mountedRef.current || attempt !== copyAttemptRef.current) return;
      if (result === "copied") setCopiedAttempt(attempt);
      else setActionError(result === "render-failed" ? "export" : "clipboard");
    } catch {
      if (!mountedRef.current || attempt !== copyAttemptRef.current) return;
      setActionError("export");
    } finally {
      if (mountedRef.current && attempt === copyAttemptRef.current) setCopyingImage(false);
    }
  }, [svg]);

  const handleDownloadPng = useCallback(async () => {
    if (!svg) return;
    setActionError(null);
    setDownloadingPng(true);
    try {
      const ok = await downloadMermaidPng(svg);
      if (mountedRef.current && !ok) setActionError("export");
    } catch {
      if (mountedRef.current) setActionError("export");
    } finally {
      if (mountedRef.current) setDownloadingPng(false);
    }
  }, [svg]);

  const image = svg ? mermaidSvgImage(svg) : undefined;
  // Rendering, or source Mermaid cannot draw: the code block keeps the content readable.
  if (!svg || !image) return fallback;
  const copiedImage = copiedAttempt !== null;
  const copyImageLabel = copiedImage ? copy.copied : copy.copyDiagramImage;
  const errorMessage =
    actionError === "clipboard"
      ? copy.copyDiagramImageFailed
      : actionError === "export"
        ? copy.diagramPngFailed
        : null;
  return (
    <div className="rk-chat-markdown-pre-wrap">
      <figure className="rk-chat-markdown-diagram" data-testid="chat-diagram">
        {/* An image, not inline SVG: nothing in a diagram can script or style the page. */}
        <img
          src={image.src}
          width={image.width}
          height={image.height}
          alt={image.alt}
          style={{ "--rk-diagram-width": `${image.width}px` } as CSSProperties}
        />
      </figure>
      <div className="rk-chat-markdown-actions">
        {canCopyPngImage() ? (
          <button
            type="button"
            className="rk-chat-markdown-copy"
            onClick={() => void handleCopyImage()}
            disabled={copyingImage}
            aria-label={copyImageLabel}
            title={copyImageLabel}
          >
            {copiedImage ? <CheckIcon /> : <ImageIcon />}
          </button>
        ) : null}
        <button
          type="button"
          className="rk-chat-markdown-copy"
          onClick={() => void handleDownloadPng()}
          disabled={downloadingPng}
          aria-label={copy.downloadDiagramPng}
          title={copy.downloadDiagramPng}
        >
          <DownloadIcon />
        </button>
        <CopyButton read={readSource} label={copy.copyDiagramSource} />
      </div>
      {errorMessage ? (
        <p role="alert" className="rk-chat-markdown-diagram-error">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
