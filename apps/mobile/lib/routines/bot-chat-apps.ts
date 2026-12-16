import { rpcQuery } from "../query/query";
import { useScreenQuery } from "../query/screen-query";

const NONE: string[] = [];

/** The chat apps connected to the bot, one each; empty until the read answers. */
export function useBotChatApps(botId: string): string[] {
  const status = useScreenQuery(rpcQuery("messaging/status")).data;
  return status?.botChatApps?.[botId] ?? NONE;
}
