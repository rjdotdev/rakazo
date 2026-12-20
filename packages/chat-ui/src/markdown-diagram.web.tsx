import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, DownloadIcon, ImageIcon } from "./icons";
import { useMarkdownCopy } from "./markdown-copy";
import { mermaidSvgImage } from "./mermaid";
import { canCopyPngImage, copyMermaidPng, downloadMermaidPng, useMermaidSvg } from "./mermaid.web";

const DIAGRAM_COPIED_FEEDBACK_MS = 2_000;

export function MermaidDiagram({
  source,
  fallback,
  sourceAction,
}: {
  source: string;
  fallback: ReactNode;
  sourceAction: ReactNode;
}) {
  const copy = useMarkdownCopy();
  const svg = useMermaidSvg(source);
  const [copiedImage, setCopiedImage] = useState(false);
  const [copyingImage, setCopyingImage] = useState(false);
  const [downloadingPng, setDownloadingPng] = useState(false);
  const mountedRef = useRef(true);
  const copiedTimerRef = useRef<number | null>(null);
  const copyAttemptRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copyAttemptRef.current += 1;
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const handleCopyImage = useCallback(async () => {
    if (!svg) return;
    const attempt = ++copyAttemptRef.current;
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    setCopiedImage(false);
    setCopyingImage(true);
    const ok = await copyMermaidPng(svg);
    if (!mountedRef.current || attempt !== copyAttemptRef.current) return;
    setCopyingImage(false);
    if (ok) {
      setCopiedImage(true);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        if (attempt === copyAttemptRef.current) setCopiedImage(false);
      }, DIAGRAM_COPIED_FEEDBACK_MS);
    }
  }, [svg]);

  const handleDownloadPng = useCallback(async () => {
    if (!svg) return;
    setDownloadingPng(true);
    await downloadMermaidPng(svg);
    if (mountedRef.current) setDownloadingPng(false);
  }, [svg]);

  const image = svg ? mermaidSvgImage(svg) : undefined;
  // Rendering, or source Mermaid cannot draw: the code block keeps the content readable.
  if (!svg || !image) return fallback;
  const copyImageLabel = copiedImage ? copy.copied : copy.copyDiagramImage;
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
        {sourceAction}
      </div>
    </div>
  );
}
