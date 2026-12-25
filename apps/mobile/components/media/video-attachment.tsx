import { useLingui } from "@lingui/react/macro";
import { playbackTime } from "@rakazo/core";
import { pageKitPalette } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import type { PressableProps, ViewInstance } from "react-native";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { withAlpha } from "../../lib/appearance/ripple";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { openMobileArtifact, playableArtifactUri } from "../../lib/artifacts/artifact-open";
import { useMobileTokens } from "../../lib/native/native";
import { ThreadMediaViewportContext } from "../../lib/thread/scroll/thread-media-viewport";
import { GlassIconButton } from "../native/glass-icon-button";
import { VideoPreview, videoPlayerAvailable } from "./video-preview";

/** Dark enough for white marks on a frame of any colour. */
const OVER_FRAME = String(withAlpha(pageKitPalette.shared.mask, 0.6));

type VideoAttachmentProps = {
  target: MobileArtifactTarget;
  artifactId: string;
  mimeType: string;
  name: string;
  pressableProps?: Omit<PressableProps, "onPress" | "children">;
};

export default function VideoAttachment({
  fallback,
  ...props
}: VideoAttachmentProps & { fallback: ReactNode }) {
  return videoPlayerAvailable ? <InlineVideo {...props} /> : fallback;
}

function InlineVideo({ target, artifactId, mimeType, name, pressableProps }: VideoAttachmentProps) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const [state, setState] = useState<
    { status: "idle" | "loading" | "error" } | { status: "ready"; uri: string }
  >({ status: "idle" });
  const [duration, setDuration] = useState(0);
  const [playRequested, setPlayRequested] = useState(false);
  const loading = useRef(false);
  const frame = useRef<ViewInstance>(null);
  const viewport = useContext(ThreadMediaViewportContext);
  const { accessibilityActions, onAccessibilityAction, ...touchProps } = pressableProps ?? {};
  async function loadVideo() {
    if (loading.current) return;
    loading.current = true;
    setState({ status: "loading" });
    try {
      const uri = await playableArtifactUri(target, artifactId, mimeType);
      setState({ status: "ready", uri });
    } catch {
      setState({ status: "error" });
    } finally {
      loading.current = false;
    }
  }
  const preload = useEffectEvent(() => {
    if (state.status === "idle") void loadVideo();
  });
  useEffect(() => {
    if (frame.current) return viewport?.observe(frame.current, () => preload());
  }, [viewport]);
  const playing = playRequested && state.status === "ready";

  function play() {
    setPlayRequested(true);
    if (state.status !== "ready") void loadVideo();
  }

  return (
    <View
      ref={frame}
      collapsable={false}
      onLayout={viewport?.requestRefresh}
      style={styles.attachment}
    >
      <Pressable
        {...touchProps}
        accessible={false}
        style={[styles.frame, { backgroundColor: tokens.secondary, borderColor: tokens.border }]}
      >
        {state.status === "ready" ? (
          <View
            pointerEvents={playing ? "auto" : "none"}
            accessibilityElementsHidden={!playing}
            importantForAccessibility={playing ? "auto" : "no-hide-descendants"}
            style={StyleSheet.absoluteFill}
          >
            <VideoPreview
              uri={state.uri}
              name={name}
              autoPlay={playing}
              preview={!playing}
              onError={() => setState({ status: "error" })}
              onDuration={setDuration}
            />
          </View>
        ) : null}
        {playing ? null : (
          <View pointerEvents="box-none" style={styles.placeholder}>
            {playRequested && state.status === "loading" ? (
              <ActivityIndicator accessibilityLabel={t`Loading preview…`} />
            ) : (
              <GlassIconButton
                accessibilityLabel={t`Play ${name}`}
                ios="play.fill"
                android="play"
                color={pageKitPalette.shared.onColor}
                tint={OVER_FRAME}
                fallbackStyle={{ backgroundColor: OVER_FRAME }}
                onPress={play}
              />
            )}
          </View>
        )}
        {state.status === "ready" && !playing && Number.isFinite(duration) && duration > 0 ? (
          <Text style={styles.duration}>{playbackTime(duration)}</Text>
        ) : null}
        <View style={styles.share}>
          <GlassIconButton
            accessibilityActions={accessibilityActions}
            accessibilityLabel={t`Share ${name}`}
            onAccessibilityAction={onAccessibilityAction}
            ios="square.and.arrow.up"
            android="share-social-outline"
            fallbackStyle={{
              borderWidth: 1,
              borderColor: tokens.glassStroke,
              backgroundColor: tokens.glassFill,
            }}
            onPress={() =>
              void openMobileArtifact(target, artifactId, name, mimeType).catch((error) =>
                Alert.alert(t`Could not share file`, errorText(error, t`Try again.`)),
              )
            }
          />
        </View>
      </Pressable>
      {playRequested && state.status === "error" ? (
        <Text accessibilityRole="alert" style={{ color: tokens.destructive }}>
          {t`Could not play that clip.`}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  attachment: { width: 320, maxWidth: "100%", gap: 4 },
  frame: { aspectRatio: 16 / 9, overflow: "hidden", borderRadius: 16, borderWidth: 1 },
  placeholder: { flex: 1, alignItems: "center", justifyContent: "center" },
  duration: {
    position: "absolute",
    bottom: 8,
    end: 8,
    overflow: "hidden",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: OVER_FRAME,
    color: pageKitPalette.shared.onColor,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  share: { position: "absolute", top: 4, end: 4 },
});
