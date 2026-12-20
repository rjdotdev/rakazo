import type { ConnectorTool } from "@rakazo/adapter-kit";

export const RESOLVE_PENDING_APPROVAL_TOOL = "resolve_pending_approval";

export const resolvePendingApprovalTool: ConnectorTool = {
  name: RESOLVE_PENDING_APPROVAL_TOOL,
  description:
    "Approve once or deny the single pending approval card shown in the turn context. Call this only when the user's current message clearly approves or denies that pending action; otherwise reply normally and leave the card pending.",
  inputSchema: {
    type: "object",
    properties: {
      message_id: {
        type: "string",
        description: "Exact message_id of the pending approval card.",
      },
      approval_effect_id: {
        type: "string",
        description: "Exact approval_effect_id of the pending approval card.",
      },
      decision: {
        type: "string",
        enum: ["allow", "deny"],
        description: "Use allow only for clear approval, or deny only for clear rejection.",
      },
    },
    required: ["message_id", "approval_effect_id", "decision"],
    additionalProperties: false,
  },
};
