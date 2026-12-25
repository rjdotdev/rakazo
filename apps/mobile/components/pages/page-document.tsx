import { useTimeout } from "@rakazo/chat-ui/hooks";
import { pageScrollTop } from "@rakazo/core";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { pageMessage } from "../../lib/pages/pages";
import { SandboxedHtmlPreview } from "../media/sandboxed-html-preview";

/** The moment a new version gets to scroll to where the one before it was. */
const TAKE_OVER_MS = 80;
/** A new version that has not drawn by then is shown as it is. */
const DRAW_TIMEOUT_MS = 15_000;

/** A page's document. A newer one draws behind the one on screen before it takes its place. */
export function PageDocument({
  document,
  background,
  message,
  onMessage,
  onTakeOver,
}: {
  document: string;
  background: string;
  message?: object;
  onMessage: (data: string, answer: (message: object) => void) => void;
  /** What a new version is told, given where the one before it was scrolled to. */
  onTakeOver: (top: number) => object;
}) {
  const [shown, setShown] = useState({ document, key: 0 });
  const [previous, setPrevious] = useState<typeof shown | null>(null);
  const [arriving, setArriving] = useState(false);
  const top = useRef(0);
  if (shown.document !== document) {
    setPrevious(previous ?? shown);
    setArriving(false);
    setShown({ document, key: shown.key + 1 });
  }
  useTimeout(
    () => {
      setPrevious(null);
      setArriving(false);
    },
    previous ? (arriving ? TAKE_OVER_MS : DRAW_TIMEOUT_MS) : null,
    `${shown.key}:${arriving}`,
  );
  const told = useRef(0);
  return (
    <View style={styles.fill}>
      {previous ? (
        <View key={previous.key} pointerEvents="none" style={StyleSheet.absoluteFill}>
          <SandboxedHtmlPreview html={previous.document} background={background} />
        </View>
      ) : null}
      <View key={shown.key} style={[StyleSheet.absoluteFill, { opacity: previous ? 0 : 1 }]}>
        <SandboxedHtmlPreview
          html={shown.document}
          background={background}
          message={message}
          onMessage={(data, answer) => {
            const posted = pageMessage(data);
            if (previous) {
              const drawn = (posted as { type?: unknown } | null)?.type === "rakazo-page:height";
              if (!drawn || told.current === shown.key) return;
              told.current = shown.key;
              answer(onTakeOver(top.current));
              setArriving(true);
              return;
            }
            top.current = pageScrollTop(posted) ?? top.current;
            onMessage(data, answer);
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
