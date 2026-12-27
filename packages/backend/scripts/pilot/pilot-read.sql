-- Parameters: pinned sourceRoomId, session token SHA256, operation,
-- detail sourceMessageId or text query, after sent seconds, after ID, limit.
-- One statement snapshot for eligibility and returned rows; no generic readers.
WITH gate_candidates AS (
 SELECT b."sourceRoomId",b."roomId"
 FROM "ChatworkRoomImport" b
 JOIN "ChatRoom" r ON r.id=b."roomId" AND r."deletedAt" IS NULL AND r."allowExternalUsers"=FALSE AND r."allowExternalIntegrations"=FALSE
 JOIN "ChatworkPilotAclState" a ON a."sourceRoomId"=b."sourceRoomId"
   AND a."aclEpoch"=b."aclEpoch" AND a.status='ready' AND a."observedCursor"=b.cursor
   AND a."observedAt"<=timezone('UTC',statement_timestamp())
   AND a."expiresAt">timezone('UTC',statement_timestamp())
 JOIN "AuthSession" s ON s."sessionTokenHash"=$2 AND s."revokedAt" IS NULL
   AND s."expiresAt">timezone('UTC',statement_timestamp())
   AND s."idleExpiresAt">timezone('UTC',statement_timestamp())
   AND s."providerType"='google_oidc'
 JOIN "UserAccount" u ON u.id=s."userAccountId" AND u.active=TRUE AND u."deletedAt" IS NULL
 JOIN "UserIdentity" i ON i.id=s."userIdentityId" AND i."userAccountId"=u.id
   AND i."providerType"=s."providerType" AND i.issuer=s.issuer AND i."providerSubject"=s."providerSubject"
   AND i.status='active' AND (i."effectiveUntil" IS NULL OR i."effectiveUntil">timezone('UTC',statement_timestamp()))
 JOIN "ChatworkPilotAclMember" am ON am."sourceRoomId"=b."sourceRoomId"
   AND am."aclEpoch"=b."aclEpoch" AND am."userAccountId"=u.id
 JOIN "ChatRoomMember" dm ON dm."roomId"=b."roomId" AND dm."userId"=u.id AND dm."deletedAt" IS NULL
 WHERE b."sourceRoomId"=$1 AND b.mode='mirror'
), gate AS (
 SELECT * FROM gate_candidates WHERE (SELECT COUNT(*) FROM gate_candidates)=1
), visible AS (
 SELECT p."sourceMessageId",p."sourceAuthorId",p."sentSeconds",p."parentSourceMessageId",m.body
 FROM gate g
 JOIN "ChatworkPostImport" p ON p."sourceRoomId"=g."sourceRoomId" AND p."roomId"=g."roomId"
 JOIN "ChatMessage" m ON m.id=p."messageId" AND m."roomId"=p."roomId"
 JOIN "ChatworkAuthorImport" au ON au."sourceRoomId"=p."sourceRoomId"
   AND au."sourceAuthorId"=p."sourceAuthorId" AND au."userId"=m."userId"
 WHERE p.deleted=FALSE AND m."deletedAt" IS NULL AND m."messageType"='text'
   AND NOT EXISTS (SELECT 1 FROM "ChatAttachment" at WHERE at."messageId"=m.id) AND m."historicalImport"=TRUE AND p."historicalImport"=TRUE
   AND (($3='detail' AND p."sourceMessageId"=$4) OR
        ($3='list') OR ($3='search' AND strpos(lower(m.body),lower($4))>0))
   AND (CAST($5 AS BIGINT) IS NULL OR p."sentSeconds">CAST($5 AS BIGINT) OR
        (p."sentSeconds"=CAST($5 AS BIGINT) AND p."sourceMessageId">$6))
 ORDER BY p."sentSeconds",p."sourceMessageId"
 LIMIT $7
)
SELECT g."sourceRoomId",v."sourceMessageId",v."sourceAuthorId",
 CAST(v."sentSeconds" AS TEXT) AS "sentSeconds",v."parentSourceMessageId",v.body
FROM gate g LEFT JOIN visible v ON TRUE
ORDER BY v."sentSeconds",v."sourceMessageId";
