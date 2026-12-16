import type { AgentSkillCatalogEntry, VoiceStatus } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import type { SpaceQueries } from "../../lib/query/query";
import { queryClient } from "../../lib/query/query";

const NO_AGENT_SKILLS: AgentSkillCatalogEntry[] = [];
const NO_BOT_CHAT_APPS: Record<string, string[]> = {};

/** What the space has set up that the shell offers around the chat: skills, messaging and voice. */
export function useShellStatus(queries: SpaceQueries, signedIn: boolean) {
  const agentSkills = useQuery(queries.agentSkills.list.queryOptions()).data ?? NO_AGENT_SKILLS;
  const refreshAgentSkills = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queries.agentSkills.list.queryKey() });
  }, [queries]);
  const messagingStatus = useQuery({
    ...queries.messaging.status.queryOptions(),
    enabled: signedIn,
    // Connections change on another device; focus is the catch-up.
    refetchOnWindowFocus: "always",
  }).data;
  const voiceStatus: VoiceStatus | null =
    useQuery(queries.voice.status.queryOptions()).data ?? null;
  return {
    agentSkills,
    refreshAgentSkills,
    messagingEnabled: messagingStatus?.enabled ?? false,
    botChatApps: messagingStatus?.botChatApps ?? NO_BOT_CHAT_APPS,
    voiceStatus,
  };
}
