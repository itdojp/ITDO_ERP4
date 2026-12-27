-- CANDIDATE ONLY: separate synthetic acceptance database.
-- Prereq: disposable erp4_pilot_acl database, four fixed roles already created.
-- Never apply to normal ERP4. All objects in public explicitly qualified.
BEGIN;
REVOKE ALL ON DATABASE erp4_pilot_acl FROM PUBLIC;
GRANT CONNECT ON DATABASE erp4_pilot_acl TO erp4_pilot_acl_read,erp4_pilot_acl_refresh,erp4_pilot_acl_import;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO erp4_pilot_acl_read,erp4_pilot_acl_refresh,erp4_pilot_acl_import,erp4_pilot_acl_lock_owner;
-- Immutable operating scope. Admin creates one row before testing; no runtime role may alter it.
CREATE TABLE public."ChatworkPilotLockScope" (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  "sourceRoomId" text NOT NULL UNIQUE REFERENCES public."ChatworkRoomImport"("sourceRoomId") ON DELETE RESTRICT
);
GRANT SELECT ON public."ChatworkPilotLockScope" TO erp4_pilot_acl_lock_owner;

-- Lock-only definer owner is NOLOGIN, not a member of any runtime role; runtime roles
-- cannot SET ROLE to it. PostgreSQL requires UPDATE on at least one column to lock rows.
GRANT SELECT ("sourceRoomId","roomId",mode,"aclEpoch",cursor,"initialWatermark"),UPDATE("aclEpoch") ON public."ChatworkRoomImport" TO erp4_pilot_acl_lock_owner;
GRANT SELECT (id,"deletedAt","allowExternalUsers","allowExternalIntegrations"),UPDATE(id) ON public."ChatRoom" TO erp4_pilot_acl_lock_owner;
GRANT SELECT (id,active,"deletedAt"),UPDATE(id) ON public."UserAccount" TO erp4_pilot_acl_lock_owner;
GRANT SELECT ("sourceRoomId","sourceAuthorId","userId"),UPDATE("sourceAuthorId") ON public."ChatworkAuthorImport" TO erp4_pilot_acl_lock_owner;
CREATE FUNCTION public.erp4_pilot_lock_room(p_source text)
RETURNS TABLE("sourceRoomId" text,"roomId" text,mode text,"aclEpoch" bigint,cursor text,"initialWatermark" bigint,"deletedAt" timestamp(3),deleted_room timestamp(3),"allowExternalUsers" boolean,"allowExternalIntegrations" boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
 SELECT b."sourceRoomId",b."roomId",b.mode,b."aclEpoch",b.cursor,b."initialWatermark",r."deletedAt",r."deletedAt",r."allowExternalUsers",r."allowExternalIntegrations"
 FROM public."ChatworkRoomImport" b
 JOIN public."ChatRoom" r ON r.id=b."roomId"
 WHERE b."sourceRoomId"=p_source
 AND EXISTS (SELECT 1 FROM public."ChatworkPilotLockScope" s WHERE s.singleton AND s."sourceRoomId"=p_source)
 FOR UPDATE OF b,r;
$fn$;
CREATE FUNCTION public.erp4_pilot_lock_canonical(p_source text,p_account text)
RETURNS TABLE(id text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
 SELECT u.id FROM public."UserAccount" u
 WHERE u.id=p_account AND u.active=TRUE AND u."deletedAt" IS NULL
 AND EXISTS (SELECT 1 FROM public."ChatworkPilotLockScope" s WHERE s.singleton AND s."sourceRoomId"=p_source)
 AND EXISTS (SELECT 1 FROM public."ChatworkRoomImport" b WHERE b."sourceRoomId"=p_source AND b.mode='mirror')
 FOR SHARE OF u;
$fn$;
CREATE FUNCTION public.erp4_pilot_lock_author(p_source text,p_author text)
RETURNS TABLE("userId" text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
 SELECT a."userId" FROM public."ChatworkAuthorImport" a
 WHERE a."sourceRoomId"=p_source AND a."sourceAuthorId"=p_author
 AND EXISTS (SELECT 1 FROM public."ChatworkPilotLockScope" s WHERE s.singleton AND s."sourceRoomId"=p_source)
 FOR SHARE OF a;
$fn$;
-- No ambient execution. Definer is a dedicated NOLOGIN role, not superuser/admin.
REVOKE ALL ON FUNCTION public.erp4_pilot_lock_room(text),public.erp4_pilot_lock_canonical(text,text),public.erp4_pilot_lock_author(text,text) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO erp4_pilot_acl_lock_owner;
ALTER FUNCTION public.erp4_pilot_lock_room(text) OWNER TO erp4_pilot_acl_lock_owner;
ALTER FUNCTION public.erp4_pilot_lock_canonical(text,text) OWNER TO erp4_pilot_acl_lock_owner;
ALTER FUNCTION public.erp4_pilot_lock_author(text,text) OWNER TO erp4_pilot_acl_lock_owner;
REVOKE CREATE ON SCHEMA public FROM erp4_pilot_acl_lock_owner;
GRANT EXECUTE ON FUNCTION public.erp4_pilot_lock_room(text) TO erp4_pilot_acl_refresh,erp4_pilot_acl_import;
GRANT EXECUTE ON FUNCTION public.erp4_pilot_lock_canonical(text,text) TO erp4_pilot_acl_refresh;
GRANT EXECUTE ON FUNCTION public.erp4_pilot_lock_author(text,text) TO erp4_pilot_acl_import;

-- Read credential can access only columns used by the fixed SELECT.
GRANT SELECT ("sourceRoomId","roomId",mode,"aclEpoch",cursor) ON public."ChatworkRoomImport" TO erp4_pilot_acl_read;
GRANT SELECT(id,"deletedAt","allowExternalUsers","allowExternalIntegrations") ON public."ChatRoom" TO erp4_pilot_acl_read;
GRANT SELECT ("sourceRoomId","aclEpoch",status,"observedCursor","observedAt","expiresAt") ON public."ChatworkPilotAclState" TO erp4_pilot_acl_read;
GRANT SELECT ("sessionTokenHash","revokedAt","expiresAt","idleExpiresAt","providerType","userAccountId","userIdentityId",issuer,"providerSubject") ON public."AuthSession" TO erp4_pilot_acl_read;
GRANT SELECT (id,active,"deletedAt") ON public."UserAccount" TO erp4_pilot_acl_read;
GRANT SELECT (id,"userAccountId","providerType",issuer,"providerSubject",status,"effectiveUntil") ON public."UserIdentity" TO erp4_pilot_acl_read;
GRANT SELECT ("sourceRoomId","aclEpoch","userAccountId") ON public."ChatworkPilotAclMember" TO erp4_pilot_acl_read;
GRANT SELECT ("roomId","userId","deletedAt") ON public."ChatRoomMember" TO erp4_pilot_acl_read;
GRANT SELECT ("sourceMessageId","sourceAuthorId","sentSeconds","parentSourceMessageId","sourceRoomId","roomId","messageId",deleted,"historicalImport") ON public."ChatworkPostImport" TO erp4_pilot_acl_read;
GRANT SELECT (id,"roomId","userId",body,"deletedAt","messageType","historicalImport") ON public."ChatMessage" TO erp4_pilot_acl_read;
GRANT SELECT ("sourceRoomId","sourceAuthorId","userId") ON public."ChatworkAuthorImport" TO erp4_pilot_acl_read;
GRANT SELECT ("messageId") ON public."ChatAttachment" TO erp4_pilot_acl_read;
-- Refresh can write only ACL evidence/epoch, never source body or identity/membership.
GRANT SELECT ("sourceRoomId","roomId",mode,"aclEpoch",cursor,"initialWatermark"),UPDATE("aclEpoch") ON public."ChatworkRoomImport" TO erp4_pilot_acl_refresh;
GRANT SELECT (id,"deletedAt","allowExternalUsers","allowExternalIntegrations") ON public."ChatRoom" TO erp4_pilot_acl_refresh;
GRANT SELECT(id,active,"deletedAt") ON public."UserAccount" TO erp4_pilot_acl_refresh;
GRANT SELECT,INSERT,UPDATE ON public."ChatworkPilotAclState" TO erp4_pilot_acl_refresh;
GRANT SELECT,INSERT ON public."ChatworkPilotAclMember" TO erp4_pilot_acl_refresh;
-- Importer can write only existing native history and cursor/evidence; cannot open ACL.
GRANT SELECT,UPDATE(cursor) ON public."ChatworkRoomImport" TO erp4_pilot_acl_import;
GRANT SELECT(id,"deletedAt") ON public."ChatRoom" TO erp4_pilot_acl_import;
GRANT SELECT ("sourceRoomId","aclEpoch",status) ON public."ChatworkPilotAclState" TO erp4_pilot_acl_import;
GRANT SELECT ("sourceRoomId","sourceAuthorId","userId") ON public."ChatworkAuthorImport" TO erp4_pilot_acl_import;
GRANT SELECT,INSERT,UPDATE("version","versionHash","rawHash",deleted) ON public."ChatworkPostImport" TO erp4_pilot_acl_import;
GRANT SELECT,INSERT(id,"roomId","parentMessageId","threadRootId","userId",body,"createdAt","updatedAt","historicalImport"),UPDATE(body,"updatedAt","deletedAt","deletedReason") ON public."ChatMessage" TO erp4_pilot_acl_import;
GRANT SELECT,INSERT ON public."ChatworkImportBatch" TO erp4_pilot_acl_import;
GRANT SELECT,INSERT ON public."ChatworkImportEvidence" TO erp4_pilot_acl_import;
DO $do$
DECLARE seq pg_catalog.regclass := pg_catalog.pg_get_serial_sequence('public."ChatMessage"','activitySequence')::pg_catalog.regclass;
BEGIN
 IF seq IS NULL THEN RAISE EXCEPTION 'expected synthetic ChatMessage sequence missing'; END IF;
 EXECUTE 'GRANT USAGE ON SEQUENCE ' || seq::text || ' TO erp4_pilot_acl_import';
END;
$do$;
COMMIT;
