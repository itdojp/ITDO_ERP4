#!/usr/bin/env bash
set -euo pipefail
# New branch-specific runner. The already-merged #2108 runner is deliberately unchanged.
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "${GITHUB_REF:-}" == refs/heads/dot/isolated-acl-pg-20261227 ]]
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]]
[[ -z "${DATABASE_URL:-}" && -z "${SHADOW_DATABASE_URL:-}" ]]
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
base=0df81dfeb0dcb22d00516a075f6f99eb34b440f5
head=$(git -C "$root" rev-parse HEAD)
git -C "$root" merge-base --is-ancestor "$base" "$head"
count=$(git -C "$root" rev-list --count "$base..$head")
[[ "$count" =~ ^[0-9]+$ && "$count" -ge 1 && "$count" -le 30 ]]
history=$(git -C "$root" rev-list --reverse "$base..$head")
mapfile -t commits <<< "$history"
[[ "${#commits[@]}" -eq "$count" ]]
expected=$'A\t.github/workflows/chatwork-pilot-acl-postgresql.yml\nA\tpackages/backend/scripts/pilot/pilot-acl-isolated.sql\nA\tpackages/backend/scripts/pilot/pilot-acl-refresh.mjs\nA\tpackages/backend/scripts/pilot/pilot-acl-refresh.test.mjs\nA\tpackages/backend/scripts/pilot/pilot-pg-lock-adapter.mjs\nA\tpackages/backend/scripts/pilot/pilot-pg-lock-privileges.sql\nA\tpackages/backend/scripts/pilot/pilot-postgresql-acceptance.mjs\nA\tpackages/backend/scripts/pilot/pilot-prisma-bind.mjs\nA\tpackages/backend/scripts/pilot/pilot-read-server.mjs\nA\tpackages/backend/scripts/pilot/pilot-read.sql\nA\tpackages/backend/scripts/pilot/pilot-read.test.mjs\nA\tscripts/test-chatwork-pilot-acl-postgresql.sh'
[[ "$(git -C "$root" diff --name-status --no-renames "$base" "$head" | LC_ALL=C sort)" == "$expected" ]]
# Permit bounded, ordinary review commits without allowing any commit to touch
# another path, even if that change is later reverted.
allowed=$(printf '%s\n' "$expected" | cut -f2)
previous=$base
for commit in "${commits[@]}"; do
  parents=$(git -C "$root" rev-list --parents -n 1 "$commit")
  [[ "$parents" == "$commit $previous" ]]
  changed=$(git -C "$root" diff --name-only --no-renames "$previous" "$commit")
  [[ -n "$changed" ]]
  while IFS= read -r file; do
    grep -Fqx -- "$file" <<< "$allowed"
  done <<< "$changed"
  previous=$commit
done
[[ "$previous" == "$head" ]]
if [[ "${1:-}" == --preflight && "$#" == 1 ]]; then echo 'PILOT_ACL_SCOPE_PASS'; exit 0; fi
[[ "$#" == 0 ]]
[[ -x "$root/packages/backend/node_modules/.bin/prisma" ]]
[[ -z "${ERP4_PILOT_READ_URL:-}${ERP4_PILOT_REFRESH_URL:-}${ERP4_PILOT_IMPORT_URL:-}" ]]
tmp=$(mktemp -d "${RUNNER_TEMP:?}/erp4-pilot-acl.XXXXXXXX")
export ERP4_PILOT_ACL_ROOT="$tmp" ERP4_PILOT_ACL_CONFIRM=1 NODE_ENV=test
db=erp4_pilot_acl
admin=erp4_pilot_acl_admin
image=docker.io/library/postgres:15@sha256:6ab12ad4395ee49ab49fe19530f7e183c5a9c97fc47cf687b3e281bec5f91ee4
cid='' primary_cid=''
cleanup(){ if [[ "$cid" =~ ^[a-f0-9]{64}$ ]]; then docker stop --time 5 "$cid" >/dev/null || true; fi; }
trap cleanup EXIT
rand(){ node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))'; }
credential(){
 local p
 p=$(rand); [[ "$p" =~ ^[a-f0-9]{64}$ ]]; printf '%s' "$p"
}
start_phase() {
 local phase=$1 binding port
 local adminpw readpw refreshpw importpw
 adminpw=$(credential); readpw=$(credential); refreshpw=$(credential); importpw=$(credential)
 [[ "$adminpw" != "$readpw" && "$adminpw" != "$refreshpw" && "$adminpw" != "$importpw" && "$readpw" != "$refreshpw" && "$readpw" != "$importpw" && "$refreshpw" != "$importpw" ]]
 for p in "$adminpw" "$readpw" "$refreshpw" "$importpw"; do printf '::add-mask::%s\n' "$p"; done
 cid=$(docker run --rm --detach --name "erp4-pilot-acl-$phase-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}" \
   --tmpfs /var/lib/postgresql/data:rw,size=1g --publish 127.0.0.1::5432 \
   -e "POSTGRES_USER=$admin" -e "POSTGRES_PASSWORD=$adminpw" -e "POSTGRES_DB=$db" "$image" -c timezone=UTC)
 [[ "$cid" =~ ^[a-f0-9]{64}$ && "$cid" != "$primary_cid" ]]
 binding=$(docker port "$cid" 5432/tcp)
 [[ "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
 port=${BASH_REMATCH[1]}
 for _ in $(seq 1 60); do
   if docker exec "$cid" pg_isready -h 127.0.0.1 -U "$admin" -d "$db" >/dev/null; then break; fi
   sleep 1
 done
 docker exec "$cid" pg_isready -h 127.0.0.1 -U "$admin" -d "$db" >/dev/null
 # Random per-container credentials; stdin to psql, never log or persist them.
 docker exec -i "$cid" psql --no-psqlrc -q -v ON_ERROR_STOP=1 -U "$admin" -d "$db" >/dev/null <<SQL
CREATE ROLE erp4_pilot_acl_read LOGIN PASSWORD '$readpw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE erp4_pilot_acl_refresh LOGIN PASSWORD '$refreshpw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE erp4_pilot_acl_import LOGIN PASSWORD '$importpw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE erp4_pilot_acl_lock_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
SQL
 export DATABASE_URL="postgresql://$admin:$adminpw@127.0.0.1:$port/$db?schema=public"
 export ERP4_PILOT_READ_URL="postgresql://erp4_pilot_acl_read:$readpw@127.0.0.1:$port/$db?schema=public"
 export ERP4_PILOT_REFRESH_URL="postgresql://erp4_pilot_acl_refresh:$refreshpw@127.0.0.1:$port/$db?schema=public"
 export ERP4_PILOT_IMPORT_URL="postgresql://erp4_pilot_acl_import:$importpw@127.0.0.1:$port/$db?schema=public"
}
sql_file(){ docker exec -i "$cid" psql --no-psqlrc -q -v ON_ERROR_STOP=1 -U "$admin" -d "$db" < "$1" >/dev/null; }
start_phase primary
cd "$root/packages/backend"
./node_modules/.bin/prisma generate --config ./prisma.config.ts >/dev/null
./node_modules/.bin/prisma migrate deploy --config ./prisma.config.ts >/dev/null
# Keep the build check intact; the default 2 GiB V8 heap was exhausted on the hosted runner.
free -m
NODE_OPTIONS=--max-old-space-size=4096 npm run build >/dev/null
sql_file scripts/pilot/pilot-acl-isolated.sql
sql_file scripts/pilot/pilot-pg-lock-privileges.sql
node scripts/pilot/pilot-postgresql-acceptance.mjs primary
# A BRAND NEW restore target, not an in-place replay. Dump was made closed.
docker exec "$cid" pg_dump -U "$admin" -d "$db" --format=custom > "$tmp/pilot.synthetic.dump"
[[ -s "$tmp/pilot.synthetic.dump" ]]
sha256sum "$tmp/pilot.synthetic.dump" > "$tmp/pilot.synthetic.dump.sha256"
primary_cid="$cid"
docker stop --time 5 "$primary_cid" >/dev/null
[[ -z "$(docker ps -q --filter "id=$primary_cid")" ]]
cid=''
unset DATABASE_URL ERP4_PILOT_READ_URL ERP4_PILOT_REFRESH_URL ERP4_PILOT_IMPORT_URL
start_phase restore
sha256sum -c --status "$tmp/pilot.synthetic.dump.sha256"
# DO NOT use --no-owner; definer ownership and ACLs must survive.
docker exec -i "$cid" pg_restore -U "$admin" -d "$db" --exit-on-error < "$tmp/pilot.synthetic.dump" >/dev/null
# Database ACLs aren't necessarily restored without --create, so apply the fixed
# synthetic database boundary explicitly. Object owners/grants are tested from dump.
docker exec -i "$cid" psql --no-psqlrc -q -v ON_ERROR_STOP=1 -U "$admin" -d "$db" >/dev/null <<'SQL'
REVOKE ALL ON DATABASE erp4_pilot_acl FROM PUBLIC;
GRANT CONNECT ON DATABASE erp4_pilot_acl TO erp4_pilot_acl_read,erp4_pilot_acl_refresh,erp4_pilot_acl_import;
SQL
node scripts/pilot/pilot-postgresql-acceptance.mjs restore
