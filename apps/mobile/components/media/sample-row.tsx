import { useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { ImageAttachmentDeck } from "./image-attachment-deck";
import { DeckCard } from "./image-attachment-deck";

const GAP = 8;
/** Wide enough to read the slides, without filling a tablet's screen. */
const CARD_MAX_WIDTH = 320;

/**
 * The styles a person picks a deck's look from: each large enough to read, with the next one
 * peeking in, one per swipe. Tapping one opens it in the viewer.
 */
export function SampleRow({
  threadTarget,
  images,
  onOpen,
  actionProps,
  maxWidth = Number.POSITIVE_INFINITY,
}: ComponentProps<typeof ImageAttachmentDeck>) {
  const { t } = useLingui();
  const tokens = mobileTokens();
  const rowWidth = Math.min(maxWidth, useWindowDimensions().width);
  const width = Math.min(Math.round(rowWidth * 0.86), CARD_MAX_WIDTH);
  return (
    <ScrollView
      horizontal
      nestedScrollEnabled
      showsHorizontalScrollIndicator={false}
      snapToInterval={width + GAP}
      snapToAlignment="start"
      decelerationRate="fast"
      disableIntervalMomentum
      style={{ width: rowWidth }}
      contentContainerStyle={{ gap: GAP }}
    >
      {images.map((image, index) => (
        <Pressable
          key={image.artifactId}
          accessibilityRole="imagebutton"
          accessibilityLabel={t`Open photo ${index + 1} of ${images.length}`}
          onPress={() => onOpen(image, images)}
          {...actionProps}
          style={[
            styles.card,
            {
              width,
              height: Math.round(width * 1.5),
              backgroundColor: tokens.muted,
              borderColor: tokens.border,
            },
          ]}
        >
          <DeckCard
            target={threadTarget}
            image={image}
            labelColor={tokens.mutedForeground}
            resizeMode="contain"
          />
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 22, overflow: "hidden", borderWidth: 1 },
});
