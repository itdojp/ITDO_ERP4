-- Apply ONLY to the separately approved, isolated pilot PostgreSQL.
-- Existing imported room/message and author tables are unchanged.
CREATE TABLE "ChatworkPilotAclState" (
  "sourceRoomId" TEXT PRIMARY KEY REFERENCES "ChatworkRoomImport"("sourceRoomId") ON DELETE RESTRICT,
  "aclEpoch" BIGINT NOT NULL CHECK ("aclEpoch">0),
  status TEXT NOT NULL CHECK (status IN ('pending','ready')),
  "observedCursor" TEXT,
  "observedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "proofHash" TEXT,
  CHECK ((status='pending' AND "observedCursor" IS NULL AND "observedAt" IS NULL AND "expiresAt" IS NULL AND "proofHash" IS NULL)
    OR (status='ready' AND "observedCursor" IS NOT NULL AND "observedAt" IS NOT NULL
       AND "expiresAt" IS NOT NULL AND "proofHash" IS NOT NULL AND "proofHash" ~ '^[a-f0-9]{64}$'
       AND "expiresAt">"observedAt" AND "expiresAt"<="observedAt"+INTERVAL '15 minutes'))
);
CREATE TABLE "ChatworkPilotAclMember" (
  "sourceRoomId" TEXT NOT NULL REFERENCES "ChatworkRoomImport"("sourceRoomId") ON DELETE RESTRICT,
  "aclEpoch" BIGINT NOT NULL CHECK ("aclEpoch">0),
  "sourceAccountId" TEXT NOT NULL,
  "userAccountId" TEXT NOT NULL REFERENCES "UserAccount"(id) ON DELETE RESTRICT,
  PRIMARY KEY ("sourceRoomId","aclEpoch","sourceAccountId"),
  UNIQUE ("sourceRoomId","aclEpoch","userAccountId")
);
-- Guard only a pilot-enrolled source room: current cursor can move only while closed.
-- The existing importer locks binding FOR UPDATE and changes cursor in its transaction.
CREATE FUNCTION "pilot_cursor_requires_pending"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cursor IS DISTINCT FROM OLD.cursor AND EXISTS (
    SELECT 1 FROM "ChatworkPilotAclState" a WHERE a."sourceRoomId"=OLD."sourceRoomId"
    AND (a.status<>'pending' OR a."aclEpoch"<>OLD."aclEpoch")
  ) THEN RAISE EXCEPTION 'PILOT_REFRESH_NOT_PENDING'; END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "pilot_cursor_requires_pending" BEFORE UPDATE OF cursor ON "ChatworkRoomImport"
FOR EACH ROW EXECUTE FUNCTION "pilot_cursor_requires_pending"();
