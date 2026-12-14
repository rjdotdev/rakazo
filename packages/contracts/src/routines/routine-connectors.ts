import * as z from "zod";
import { Id } from "../ids.js";
import { ROUTINE_NAME_MAX_LENGTH } from "./routine.js";
import { RoutineWatchSchema } from "./routine-watch.js";

const RoutineConnectorStatusSchema = z.enum([
  "connected",
  "missing",
  "needs_reconnect",
  "pending",
  "unavailable",
]);

const RoutineConnectorKindSchema = z.enum([
  "app",
  "mcp_preset",
  "mcp_server",
  "messaging",
  "install",
]);

const RoutineConnectorSourceSchema = z.enum(["trigger", "instruction"]);

const RoutineConnectorTargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("catalog"),
    connectorId: z.string().min(1),
    provider: z.string().min(1),
    reconnectConnectionId: Id.optional(),
  }),
  z.object({
    kind: z.literal("mcp_preset"),
    presetId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("mcp_server"),
    serverId: Id,
    needsAssignment: z.boolean().optional(),
    needsOAuth: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("messaging"),
    provider: z.string().min(1),
  }),
  z.object({
    kind: z.literal("integrations"),
  }),
]);

const RoutineConnectorRequirementSchema = z.object({
  /** Stable key for deduplication; UI renders `name`, never `key`. */
  key: z.string().min(1),
  name: z.string().min(1),
  logo: z.string().nullable(),
  kind: RoutineConnectorKindSchema,
  status: RoutineConnectorStatusSchema,
  source: RoutineConnectorSourceSchema,
  connectTarget: RoutineConnectorTargetSchema.nullable(),
});
export type RoutineConnectorRequirement = z.infer<typeof RoutineConnectorRequirementSchema>;

export const CheckRoutineConnectorsInput = z.object({
  botId: Id,
  name: z.string().max(ROUTINE_NAME_MAX_LENGTH).default(""),
  prompt: z.string().default(""),
  messageProvider: z
    .string()
    .min(1)
    .max(50)
    .regex(/^[a-z0-9._-]+$/i)
    .nullable()
    .default(null),
  watch: RoutineWatchSchema.nullable().default(null),
});
export type CheckRoutineConnectorsInput = z.infer<typeof CheckRoutineConnectorsInput>;

export const RoutineConnectorCheckResultSchema = z.object({
  ready: z.boolean(),
  connectors: z.array(RoutineConnectorRequirementSchema),
});
export type RoutineConnectorCheckResult = z.infer<typeof RoutineConnectorCheckResultSchema>;
