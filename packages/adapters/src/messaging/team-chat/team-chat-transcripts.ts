import { promptTextForAttachments } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";
import { z } from "zod";

const VoiceTranscriptsSchema = z.array(
  z.object({
    artifactId: z.string(),
    name: z.string(),
    mimeType: z.string(),
    size: z.number(),
    /** Empty when it was not transcribed. */
    transcript: z.string(),
    transcriptionIssue: z.string().optional(),
  }),
);
type VoiceTranscripts = z.infer<typeof VoiceTranscriptsSchema>;

export type WithVoiceTranscripts = { id: string; voiceTranscripts: Prisma.JsonValue | null };

export function voiceTranscriptsOf(message: WithVoiceTranscripts): VoiceTranscripts {
  if (message.voiceTranscripts === null) return [];
  return readJsonColumn(
    VoiceTranscriptsSchema,
    message.voiceTranscripts,
    { table: "external_messages", column: "voiceTranscripts", id: message.id },
    { fallback: [] },
  );
}

/** What a message said, for the bot to read: its voice notes' words too, when it had any. */
export function said(message: WithVoiceTranscripts & { content: string }): string {
  const transcripts = voiceTranscriptsOf(message);
  return transcripts.length
    ? promptTextForAttachments(message.content, transcripts)
    : message.content;
}

/** The voice note words, or why there are none, kept from the files a message was mirrored with. */
export function voiceTranscriptsFor(files: TranscriptFiles): VoiceTranscripts {
  return files.artifacts.flatMap(
    ({ id, name, mimeType, size, transcript = "", transcriptionIssue }) =>
      transcript || transcriptionIssue
        ? [
            {
              artifactId: id,
              name,
              mimeType,
              size,
              transcript,
              ...(transcriptionIssue ? { transcriptionIssue } : {}),
            },
          ]
        : [],
  );
}

/** Files kept from a message, and the names of the ones that could not be. */
export interface TranscriptFiles {
  artifacts: Array<{
    id: string;
    name: string;
    mimeType: string;
    size: number;
    /** Words transcribed from a voice note. */
    transcript?: string;
    /** Why the provider chosen to transcribe could not. */
    transcriptionIssue?: string;
  }>;
  unavailable: string[];
}
