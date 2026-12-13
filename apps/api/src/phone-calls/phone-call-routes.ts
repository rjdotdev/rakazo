import type { PhoneCallService } from "@rakazo/adapters";
import {
  addDoNotCall,
  listDoNotCall,
  PHONE_CALL_ROUTES,
  PHONE_LINE_INBOUND_MESSAGE,
  removeDoNotCall,
} from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import type { Hono } from "hono";
import { readBoundedBody } from "../http/http-body.js";
import type { RouterContext } from "../routes/context.js";

export function phoneCallRoutes({ authed, deps }: RouterContext) {
  function requirePhoneCalls() {
    if (!deps.phoneCalls) throw new ClientError("NOT_FOUND", "Phone calls are unavailable.");
    return deps.phoneCalls;
  }
  const actorOf = ({ actor }: { actor: { userId: string; spaceId: string } }) => ({
    userId: actor.userId,
    spaceId: actor.spaceId,
  });
  return {
    phoneCalls: {
      transcript: authed.phoneCalls.transcript.handler(({ input, context }) =>
        requirePhoneCalls().transcript(actorOf(context), input.callId),
      ),
      end: authed.phoneCalls.end.handler(({ input, context }) =>
        requirePhoneCalls().end(actorOf(context), input.callId),
      ),
      say: authed.phoneCalls.say.handler(({ input, context }) =>
        requirePhoneCalls().say(actorOf(context), input.callId, input.text),
      ),
      doNotCallList: authed.phoneCalls.doNotCallList.handler(({ context }) =>
        listDoNotCall(deps.prisma, context.actor.userId),
      ),
      doNotCallAdd: authed.phoneCalls.doNotCallAdd.handler(({ input, context }) =>
        addDoNotCall(
          deps.prisma,
          {
            userId: context.actor.userId,
            number: input.number,
            label: input.label,
            reason: input.reason,
            source: "manual",
          },
          deps.events,
        ),
      ),
      doNotCallRemove: authed.phoneCalls.doNotCallRemove.handler(({ input, context }) =>
        removeDoNotCall(deps.prisma, context.actor.userId, input.number, deps.events),
      ),
    },
  };
}

/** The provider's callbacks: call status, and calls to the deployment's numbers. */
export function mountPhoneCallWebhooks(app: Hono, service: PhoneCallService) {
  app.post(PHONE_CALL_ROUTES.status, async (c) => {
    const raw = await readBoundedBody(c.req.raw, 64 * 1024);
    if (raw === null) return c.body(null, 413);
    // The provider signs the URL it was given, not the one a proxy forwards.
    const event = service.telephony.verifyWebhook(service.statusUrl(), raw, c.req.raw.headers);
    if (event === "invalid") return c.body(null, 401);
    if (event !== "ignored") await service.observe(event);
    return c.body(null, 204);
  });
  app.post(PHONE_CALL_ROUTES.inbound, async (c) => {
    const raw = await readBoundedBody(c.req.raw, 64 * 1024);
    if (raw === null) return c.body(null, 413);
    if (
      service.telephony.verifyWebhook(service.inboundUrl(), raw, c.req.raw.headers) === "invalid"
    ) {
      return c.body(null, 401);
    }
    const answer = service.telephony.inboundResponse(PHONE_LINE_INBOUND_MESSAGE);
    return c.body(answer.body, 200, { "content-type": answer.contentType });
  });
}
