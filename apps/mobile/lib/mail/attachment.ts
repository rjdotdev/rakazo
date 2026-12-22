import { Directory, File, Paths } from "expo-file-system";
import { artifactCacheFileName } from "../artifacts/artifact-file";
import { shareLocalFile } from "../artifacts/artifact-open";

/** Writes a mail file to the cache and offers it through the system share sheet. */
export async function shareMailAttachment(file: {
  name: string;
  mimeType: string;
  contentBase64: string;
}): Promise<void> {
  const directory = new Directory(Paths.cache, "mail-attachments");
  directory.create({ intermediates: true, idempotent: true });
  const local = new File(directory, artifactCacheFileName("mail", file.mimeType));
  local.create({ overwrite: true });
  local.writeSync(file.contentBase64, { encoding: "base64" });
  await shareLocalFile(local.uri, file.mimeType, file.name);
}
