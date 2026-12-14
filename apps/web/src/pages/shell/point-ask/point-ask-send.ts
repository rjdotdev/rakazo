import type { PointSourceInput, RakazoDesktopPointAskState } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import type { uploadArtifactFile } from "../../../lib/pages/artifact-open";
import { decodeArtifactBase64 } from "../../../lib/pages/artifact-open";

export async function pointSendInput(
  picked: RakazoDesktopPointAskState,
  botId: string,
  expectedThreadId: string,
  spaceId: string | null,
  current: () => boolean,
  artifacts: {
    upload: typeof uploadArtifactFile;
    remove: (input: { artifactId: string }) => Promise<unknown>;
  },
) {
  const sources: PointSourceInput[] = [];
  const drop = (): undefined => {
    for (const { imageArtifactId } of sources)
      if (imageArtifactId)
        void bestEffort("point.crop.remove", artifacts.remove({ artifactId: imageArtifactId }));
  };
  for (const { key, source, crop } of picked.sources) {
    if (!crop) {
      sources.push(source);
      continue;
    }
    const bytes = decodeArtifactBase64(crop.slice("data:image/png;base64,".length));
    const artifact = await artifacts
      .upload(
        { botId },
        new Blob([bytes], { type: "image/png" }),
        {
          name: "screen-region.png",
          mimeType: "image/png",
          pointSource: "1",
          expectedThreadId,
          clientNonce: `point:${expectedThreadId}:${picked.session}:${key}`,
        },
        spaceId,
      )
      .catch((error: unknown) => {
        drop();
        throw error;
      });
    sources.push({ ...source, imageArtifactId: artifact.id });
    if (!current()) return drop();
  }
  return current() ? sources : drop();
}
