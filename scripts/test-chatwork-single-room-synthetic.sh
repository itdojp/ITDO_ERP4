#!/usr/bin/env bash
set -euo pipefail

# This runner is for the named GitHub-hosted pilot only, not a local/production recipe.
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "${GITHUB_REF:-}" == refs/heads/dot/synthetic-one-room-20261218 ]]
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]]
[[ -z "${DATABASE_URL:-}" && -z "${SHADOW_DATABASE_URL:-}" ]]
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# One narrow follow-up to the completed native synthetic-room pilot.
read -r head_commit parent_commit extra_parent <<< "$(git -C "$root" rev-list --parents -n 1 HEAD)"
[[ "$parent_commit" == 4f9590547f38c5aab0469c5df2280ce4d49bee6a && -z "$extra_parent" ]]
expected_followup_diff=$'A\tpackages/backend/test/chatReadBoundaryEligibilityRoutes.test.js\nA\tpackages/frontend/src/sections/room-chat/readBoundaryEligibilityTestFixture.ts\nM\tdocs/api/openapi.json\nM\tpackages/backend/scripts/chatwork-native-import-synthetic.mjs\nM\tpackages/backend/src/adapters/chat/prismaChatThreadAdapter.ts\nM\tpackages/backend/src/application/chat/chatThreadPorts.ts\nM\tpackages/backend/src/routes/chatRooms.ts\nM\tpackages/backend/src/routes/chatThreadResponses.ts\nM\tpackages/backend/src/routes/chatThreadSchemas.ts\nM\tpackages/backend/test/chatThreadResponses.test.js\nM\tpackages/backend/test/prismaChatThreadAdapter.test.js\nM\tpackages/frontend/src/sections/RoomChat.test.tsx\nM\tpackages/frontend/src/sections/room-chat/ChatThreadPanel.test.tsx\nM\tpackages/frontend/src/sections/room-chat/roomChatApi.test.ts\nM\tpackages/frontend/src/sections/room-chat/roomChatApi.ts\nM\tpackages/frontend/src/sections/room-chat/roomChatModel.test.ts\nM\tpackages/frontend/src/sections/room-chat/roomChatModel.ts\nM\tpackages/frontend/src/sections/room-chat/useRoomChatMessages.test.tsx\nM\tpackages/frontend/src/sections/room-chat/useRoomChatMessages.ts\nM\tpackages/frontend/src/sections/room-chat/useRoomChatThread.ts\nM\tscripts/test-chatwork-single-room-synthetic.sh'
[[ "$(git -C "$root" diff --name-status --no-renames "$parent_commit" "$head_commit" | LC_ALL=C sort)" == "$expected_followup_diff" ]]
tmp=$(mktemp -d "${RUNNER_TEMP:?}/erp4-synthetic-room.XXXXXXXX")
cid=''
primary_cid=''
cleanup() {
  if [[ "$cid" =~ ^[a-f0-9]{64}$ ]]; then docker stop --time 5 "$cid" >/dev/null || true; fi
}
trap cleanup EXIT

db_user=erp4_synthetic_room
primary=erp4_synthetic_room_primary
restore=erp4_synthetic_room_restore
password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
printf '::add-mask::%s\n' "$password"
cid=$(docker run --rm --detach \
  --name "erp4-synthetic-room-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}" \
  --tmpfs /var/lib/postgresql/data:rw,size=1g \
  --publish 127.0.0.1::5432 \
  -e "POSTGRES_USER=$db_user" -e "POSTGRES_PASSWORD=$password" \
  -e "POSTGRES_DB=$primary" \
  docker.io/library/postgres:15@sha256:6ab12ad4395ee49ab49fe19530f7e183c5a9c97fc47cf687b3e281bec5f91ee4)
[[ "$cid" =~ ^[a-f0-9]{64}$ ]]
binding=$(docker port "$cid" 5432/tcp)
[[ "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
port=${BASH_REMATCH[1]}
for _ in $(seq 1 60); do
  if docker exec "$cid" pg_isready -h 127.0.0.1 -U "$db_user" -d "$primary" >/dev/null; then break; fi
  sleep 1
done
docker exec "$cid" pg_isready -h 127.0.0.1 -U "$db_user" -d "$primary" >/dev/null
db_url() { printf 'postgresql://%s:%s@127.0.0.1:%s/%s?schema=public' "$db_user" "$password" "$port" "$1"; }
export DATABASE_URL="$(db_url "$primary")"
export NODE_ENV=test AUTH_MODE=header MAIL_TRANSPORT=stub CHAT_ATTACHMENT_PROVIDER=local
export KNOWLEDGE_CURSOR_SIGNING_SECRET=synthetic-room-test-only-not-a-credential
export CHATWORK_SYNTHETIC_ROOM_CONFIRM=1 CHATWORK_SYNTHETIC_ROOM_ROOT="$tmp"
export CHAT_ATTACHMENT_LOCAL_DIR="$tmp/primary-store"
mkdir "$CHAT_ATTACHMENT_LOCAL_DIR" "$tmp/restore-store"

cd "$root/packages/backend"
./node_modules/.bin/prisma generate --config ./prisma.config.ts >/dev/null
./node_modules/.bin/prisma migrate deploy --config ./prisma.config.ts >/dev/null
npm run build >/dev/null
node scripts/chatwork-single-room-synthetic.mjs primary

# Stop the primary container before starting the independent restore target.
docker exec "$cid" pg_dump -U "$db_user" -d "$primary" --format=custom --no-owner > "$tmp/synthetic.dump"
[[ -s "$tmp/synthetic.dump" ]]
sha256sum "$tmp/synthetic.dump" > "$tmp/synthetic.dump.sha256"
cp -a "$tmp/primary-store/." "$tmp/restore-store/"
primary_cid="$cid"
docker stop --time 5 "$primary_cid" >/dev/null
running_primary=$(docker ps -q --filter "id=$primary_cid")
[[ -z "$running_primary" ]]
cid=''
unset DATABASE_URL

password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
printf '::add-mask::%s\n' "$password"
cid=$(docker run --rm --detach \
  --name "erp4-synthetic-room-restore-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}" \
  --tmpfs /var/lib/postgresql/data:rw,size=1g \
  --publish 127.0.0.1::5432 \
  -e "POSTGRES_USER=$db_user" -e "POSTGRES_PASSWORD=$password" \
  -e "POSTGRES_DB=$restore" \
  docker.io/library/postgres:15@sha256:6ab12ad4395ee49ab49fe19530f7e183c5a9c97fc47cf687b3e281bec5f91ee4)
[[ "$cid" =~ ^[a-f0-9]{64}$ && "$cid" != "$primary_cid" ]]
binding=$(docker port "$cid" 5432/tcp)
[[ "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
port=${BASH_REMATCH[1]}
for _ in $(seq 1 60); do
  if docker exec "$cid" pg_isready -h 127.0.0.1 -U "$db_user" -d "$restore" >/dev/null; then break; fi
  sleep 1
done
docker exec "$cid" pg_isready -h 127.0.0.1 -U "$db_user" -d "$restore" >/dev/null
sha256sum -c --status "$tmp/synthetic.dump.sha256"
docker exec -i "$cid" pg_restore -U "$db_user" -d "$restore" --no-owner --exit-on-error < "$tmp/synthetic.dump"
export DATABASE_URL="$(db_url "$restore")" CHAT_ATTACHMENT_LOCAL_DIR="$tmp/restore-store"
node scripts/chatwork-single-room-synthetic.mjs restore
