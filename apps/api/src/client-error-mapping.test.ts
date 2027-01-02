import { ORPCError, onError, os } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { WorkspacePathError } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import {
  BotSectionNameConflictError,
  CannotDeleteDefaultSpaceError,
  CannotDeleteLastOrganizationError,
  CannotDeleteLastSpaceError,
  CannotDeleteSpaceAsNonOwnerError,
  CannotRemoveSpaceOwnerError,
  CannotRenameSpaceAsNonOwnerError,
  ComputerLimitError,
  InstructionConflictError,
  InvalidSpaceNameError,
  NameTakenError,
  OrganizationLimitError,
  SharedOrganizationError,
  SpaceDeletionInProgressError,
  SpaceInviteLimitError,
  SpaceInviteNotFoundError,
  SpaceLimitError,
  SpaceMemberNotFoundError,
  SpaceNotFoundError,
  SpaceOwnerCannotLeaveError,
  SpaceOwnerRequiredError,
} from "@rakazo/db";
import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
import { afterEach, describe, expect, it } from "vitest";
import { ArtifactListCursorError } from "./content/artifacts.js";
import { PageListCursorError, PageShareConflictError } from "./content/pages.js";
import { handleRpcError } from "./rpc-errors.js";

/** Each domain refusal with the answer its routes wrote by hand before the central mapping. */
const REFUSALS: Array<[error: Error, code: string, status: number]> = [
  [new SpaceLimitError(), "BAD_REQUEST", 400],
  [new InvalidSpaceNameError(), "BAD_REQUEST", 400],
  [new SpaceNotFoundError(), "NOT_FOUND", 404],
  [new CannotDeleteDefaultSpaceError(), "BAD_REQUEST", 400],
  [new CannotDeleteLastSpaceError(), "BAD_REQUEST", 400],
  [new CannotDeleteSpaceAsNonOwnerError(), "FORBIDDEN", 403],
  [new CannotRenameSpaceAsNonOwnerError(), "FORBIDDEN", 403],
  [new SpaceDeletionInProgressError(), "CONFLICT", 409],
  [new OrganizationLimitError(), "BAD_REQUEST", 400],
  [new CannotDeleteLastOrganizationError(), "BAD_REQUEST", 400],
  [new SharedOrganizationError(), "BAD_REQUEST", 400],
  [new SpaceInviteLimitError(), "BAD_REQUEST", 400],
  [new SpaceOwnerRequiredError(), "FORBIDDEN", 403],
  [new SpaceInviteNotFoundError(), "NOT_FOUND", 404],
  [new SpaceMemberNotFoundError(), "NOT_FOUND", 404],
  [new CannotRemoveSpaceOwnerError(), "BAD_REQUEST", 400],
  [new SpaceOwnerCannotLeaveError(), "BAD_REQUEST", 400],
  [new ComputerLimitError(3), "BAD_REQUEST", 400],
  [
    new InstructionConflictError("Review the current instructions before restoring."),
    "CONFLICT",
    409,
  ],
  [new BotSectionNameConflictError(), "CONFLICT", 409],
  [new PageListCursorError(), "BAD_REQUEST", 400],
  [new PageShareConflictError(), "CONFLICT", 409],
  [new ArtifactListCursorError(), "BAD_REQUEST", 400],
  [new NameTakenError("skill"), "CONFLICT", 409],
  [new NameTakenError("mcpServer"), "CONFLICT", 409],
];

/** What a client receives when a procedure throws `error`, through the app's error path. */
async function answer(error: unknown) {
  const router = {
    fail: os.handler(() => {
      throw error;
    }),
  };
  const rpc = new RPCHandler(router, {
    clientInterceptors: [onError((thrown, { path }) => handleRpcError(thrown, path))],
  });
  const { response } = await rpc.handle(
    new Request("https://api.example.test/rpc/fail", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
    { prefix: "/rpc" },
  );
  return { status: response?.status, body: await response?.json() };
}

describe("domain refusals answered by the central mapping", () => {
  afterEach(() => {
    installLogger(createLogger({ service: "rakazo-api", level: "off", sinks: [] }));
  });

  it.each(REFUSALS.map(([error, ...expected]) => [error.name, error, ...expected] as const))(
    "answers %s exactly as its routes did by hand",
    async (_name, error, code, status) => {
      const { message } = error;
      const sink = createTestSink();
      installLogger(createLogger({ service: "rakazo-api", sinks: [sink] }));

      const mapped = await answer(error);

      expect(mapped).toEqual(await answer(new ORPCError(code, { message })));
      expect(mapped).toMatchObject({ status, body: { json: { code, status, message } } });
      expect(sink.events).toEqual([]);
    },
  );

  it("keeps the kind's status for a refusal with its own code", async () => {
    const refusal = new ClientError("BAD_REQUEST", "Pick another name", "NAME_TAKEN");

    await expect(answer(refusal)).resolves.toMatchObject({
      status: 400,
      body: { json: { code: "NAME_TAKEN", status: 400, message: "Pick another name" } },
    });
  });

  it("answers an ended session exactly as a bare unauthorized answer", async () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink] }));

    const mapped = await answer(new ClientError("UNAUTHORIZED", "Unauthorized"));

    expect(mapped).toEqual(await answer(new ORPCError("UNAUTHORIZED")));
    expect(mapped).toMatchObject({
      status: 401,
      body: { json: { code: "UNAUTHORIZED", status: 401, message: "Unauthorized" } },
    });
    expect(sink.events).toEqual([]);
  });

  it("answers a known outage as unavailable and still reports it with its cause", async () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink] }));
    const outage = new ClientError("SERVICE_UNAVAILABLE", "Service Unavailable", undefined, {
      cause: new Error("key service unreachable"),
    });

    const mapped = await answer(outage);

    expect(mapped).toMatchObject({
      status: 503,
      body: { json: { code: "SERVICE_UNAVAILABLE", status: 503, message: "Service Unavailable" } },
    });
    expect(sink.events).toMatchObject([
      {
        level: "error",
        message: "rpc fail failed",
        error: { cause: { cause: { message: "key service unreachable" } } },
      },
    ]);
    sink.events.length = 0;
    expect(mapped).toEqual(await answer(new ORPCError("SERVICE_UNAVAILABLE")));
  });

  it("reports a path that leaves the workspace as a server failure unless a route answers it", async () => {
    // The path may be one a computer provider listed, not one the caller typed.
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink] }));

    await expect(
      answer(new WorkspacePathError("Path escapes the computer workspace")),
    ).resolves.toMatchObject({ status: 500 });
    expect(sink.events).toMatchObject([{ level: "error", message: "rpc fail failed" }]);
  });

  it("still reports an error that carries no client answer as a server failure", async () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink] }));

    await expect(answer(new Error("connection reset"))).resolves.toMatchObject({ status: 500 });
    expect(sink.events).toMatchObject([{ level: "error", message: "rpc fail failed" }]);
  });
});
