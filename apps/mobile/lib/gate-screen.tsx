import { StatusBar, View } from "react-native";
import { SandboxedHtmlPreview } from "../components/media/sandboxed-html-preview";
import gate from "./gate-document.json";

function address(file: string) {
  const [, kind, name = "", ...rest] = file.split("/").map(decodeURIComponent);
  if (kind === "tile" && name === "ne2_shaded")
    return `https://tiles.openfreemap.org/natural_earth/ne2sr/${rest.join("/")}.png`;
  if (kind === "tile")
    return gate.tiles
      .replace("{z}", rest[0]!)
      .replace("{x}", rest[1]!)
      .replace("{y}", rest[2]!);
  if (kind === "font")
    return `https://tiles.openfreemap.org/fonts/${encodeURIComponent(name)}/${rest[0]}.pbf`;
  return `https://tiles.openfreemap.org/sprites/ofm_f384/ofm${name.replace("default", "")}`;
}

async function read(file: string): Promise<string | undefined> {
  const kept = (gate.files as Record<string, string>)[file];
  if (kept) return kept;
  const response = await fetch(address(file));
  const blob = await response.blob();
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(blob);
  });
}

export function GateScreen() {
  return (
    <View style={{ flex: 1, paddingTop: 60, backgroundColor: "white" }}>
      <StatusBar />
      <SandboxedHtmlPreview
        html={gate.html}
        onMessage={(data, answer) => {
          const message = JSON.parse(data);
          if (message?.type !== "rakazo-page:map") return;
          const reply = (body: object) =>
            answer({ type: "rakazo-page:map-answer", id: message.id, ...body });
          read(message.file).then(
            (body) => reply(body === undefined ? { off: false } : { body }),
            () => reply({ off: false }),
          );
        }}
      />
    </View>
  );
}
