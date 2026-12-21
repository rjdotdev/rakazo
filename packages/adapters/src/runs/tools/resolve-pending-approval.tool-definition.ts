import type { ConnectorTool } from "@rakazo/adapter-kit";

export const RESOLVE_PENDING_APPROVAL_TOOL = "resolve_pending_approval";

export const resolvePendingApprovalTool: ConnectorTool = {
  name: RESOLVE_PENDING_APPROVAL_TOOL,
  description:
    "Decide only if the user's full reply unconditionally approves or denies the exact pending action shown in turn context. Otherwise leave it pending.",
  inputSchema: {
    type: "object",
    properties: {
      decision: {
        type: "string",
        enum: ["allow", "deny"],
      },
    },
    required: ["decision"],
    additionalProperties: false,
  },
};
