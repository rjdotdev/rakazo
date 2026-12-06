-- A message in a Slack DM thread used to store that thread as the DM, so everything sent later
-- went there. The DM itself is the conversation now; point stored DMs back at it.
UPDATE "messaging_identities"
SET "dmThreadId" = substring("dmThreadId" FROM '^(slack(?:~[^:]*)?:D[^:]*:)')
WHERE "dmThreadId" ~ '^slack(~[^:]*)?:D[^:]*:[^:]+$';
