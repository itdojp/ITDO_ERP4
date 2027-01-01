-- Candidate: apply only after existing pilot ACL migrations in the separately approved dedicated erp4_pilot_acl database.
-- Prerequisite: admin already created login role erp4_pilot_acl_auth with independent secret, no membership; no secret in SQL.
BEGIN;
DO $$
BEGIN
 IF current_database()<>'erp4_pilot_acl' OR current_user<>'erp4_pilot_acl_admin' THEN RAISE EXCEPTION 'wrong isolated database/owner'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='erp4_pilot_acl_auth' AND rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls) THEN RAISE EXCEPTION 'wrong auth role'; END IF;
 IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON (r.oid=m.member OR r.oid=m.roleid) WHERE r.rolname='erp4_pilot_acl_auth') THEN RAISE EXCEPTION 'auth role membership forbidden'; END IF;
END $$;
GRANT CONNECT ON DATABASE erp4_pilot_acl TO erp4_pilot_acl_auth;
GRANT USAGE ON SCHEMA public TO erp4_pilot_acl_auth;
GRANT SELECT,INSERT,DELETE ON public."AuthOidcFlow" TO erp4_pilot_acl_auth;
GRANT SELECT,INSERT,UPDATE("lastSeenAt","idleExpiresAt","revokedAt","revokedReason") ON public."AuthSession" TO erp4_pilot_acl_auth;
GRANT SELECT(id,"userAccountId","providerType",issuer,"providerSubject",status,"effectiveUntil") ON public."UserIdentity" TO erp4_pilot_acl_auth;
GRANT SELECT(id,active,"deletedAt","userName","displayName") ON public."UserAccount" TO erp4_pilot_acl_auth;
COMMIT;

