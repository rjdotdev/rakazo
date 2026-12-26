import { useTimeout } from "@rakazo/chat-ui/hooks";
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
  onScroll,
  onTakeOver,
}: {
  document: string;
  background: string;
  message?: object;
  onMessage: (data: string, answer: (message: object) => void) => void;
  /** Takes where the version on screen is scrolled to; false for any other message. */
  onScroll: (message: unknown) => boolean;
  /** What a new version is told, to take over where the one before it was. */
  onTakeOver: () => object;
}) {
  const [shown, setShown] = useState({ document, key: 0 });
  const [previous, setPrevious] = useState<typeof shown | null>(null);
  const [arriving, setArriving] = useState(false);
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
            const posted = pageMessage(data) as { type?: unknown } | null;
            if (previous) {
              if (posted?.type === "rakazo-page:height" && told.current !== shown.key) {
                told.current = shown.key;
                answer(onTakeOver());
                setArriving(true);
              }
              // It is not on screen yet, so where it is scrolled to says nothing.
              if (posted?.type === "rakazo-page:scroll") return;
            } else if (onScroll(posted)) return;
            // What it reads while it draws is answered now: it does not ask again.
            onMessage(data, answer);
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
