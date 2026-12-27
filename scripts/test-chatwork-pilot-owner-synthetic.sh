#!/usr/bin/env bash
set -euo pipefail
# Separate future owner-auth/HTTP acceptance. Existing fixed PG runner remains untouched.
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "${GITHUB_REF:-}" == refs/heads/dot/pilot-owner-integration-20261228 ]]
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]]
[[ -z "${DATABASE_URL:-}" && -z "${SHADOW_DATABASE_URL:-}" ]]
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
base=00f61b7574f1e7ad80bb6dfe924c81ed9aeb1894
head=$(git -C "$root" rev-parse HEAD)
[[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ && "$head" == "$GITHUB_SHA" ]]
[[ "$(git -C "$root" rev-parse --show-object-format)" == sha1 ]]
[[ -z "$(git -C "$root" status --porcelain --untracked-files=no)" ]]
git -C "$root" merge-base --is-ancestor "$base" "$head"
count=$(git -C "$root" rev-list --count "$base..$head")
[[ "$count" =~ ^[0-9]+$ && "$count" -ge 1 && "$count" -le 30 ]]
history=$(git -C "$root" rev-list --reverse "$base..$head")
mapfile -t commits <<< "$history"
[[ "${#commits[@]}" -eq "$count" ]]
expected=$'A\t.github/workflows/chatwork-pilot-owner-integration.yml\nA\tpackages/backend/scripts/pilot/pilot-auth-role.sql\nA\tpackages/backend/scripts/pilot/pilot-http-policy.mjs\nA\tpackages/backend/scripts/pilot/pilot-lifecycle-planner.mjs\nA\tpackages/backend/scripts/pilot/pilot-one-origin-probe.mjs\nA\tpackages/backend/scripts/pilot/pilot-owner-http.mjs\nA\tpackages/backend/scripts/pilot/pilot-owner-launcher.mjs\nA\tpackages/backend/scripts/pilot/pilot-owner-lifecycle.test.mjs\nA\tpackages/backend/scripts/pilot/pilot-owner-policy.test.mjs\nA\tpackages/backend/scripts/pilot/pilot-owner-probe.test.mjs\nA\tpackages/backend/scripts/pilot/pilot-owner-synthetic-integration.mjs\nA\tpackages/backend/scripts/pilot/pilot-owner-ui.mjs\nA\tpackages/backend/scripts/pilot/pilot-owner-ui.test.mjs\nA\tscripts/test-chatwork-pilot-owner-synthetic.sh'
[[ "$(git -C "$root" diff --name-status --no-renames "$base" "$head" | LC_ALL=C sort)" == "$expected" ]]
# Permit bounded, ordinary review commits without allowing any commit to touch
# another path, even if that change is later reverted.
allowed=$(printf '%s\n' "$expected" | cut -f2)
# Scope guard only; independent reviewer compares actual branch tree with a separately
# retained fixed manifest, including this workflow and runner. No self-trust claim.
verify_blob() {
 local commit=$1 file=$2 record meta mode kind blob extra path_out
 record=$(git -C "$root" ls-tree "$commit" -- "$file")
 IFS=$'\t' read -r meta path_out <<< "$record"
 read -r mode kind blob extra <<< "$meta"
 [[ "$mode" == 100644 && "$kind" == blob && "$blob" =~ ^[a-f0-9]{40}$ && -z "$extra" && "$path_out" == "$file" ]]
 [[ "$(git -C "$root" cat-file -t "$blob")" == blob ]]
 if [[ "$commit" == "$head" ]]; then
   [[ -f "$root/$file" && ! -L "$root/$file" ]]
   [[ "$(git -C "$root" hash-object --no-filters -- "$file")" == "$blob" ]]
 fi
}
while IFS= read -r file; do verify_blob "$head" "$file"; done <<< "$allowed"

previous=$base
for commit in "${commits[@]}"; do
  parents=$(git -C "$root" rev-list --parents -n 1 "$commit")
  [[ "$parents" == "$commit $previous" ]]
  changed=$(git -C "$root" diff --name-only --no-renames "$previous" "$commit")
  [[ -n "$changed" ]]
  while IFS= read -r file; do
    grep -Fqx -- "$file" <<< "$allowed"
    verify_blob "$commit" "$file"
  done <<< "$changed"
  previous=$commit
done
[[ "$previous" == "$head" ]]
if [[ "${1:-}" == --preflight && "$#" == 1 ]]; then echo 'OWNER_PILOT_SCOPE_PASS'; exit 0; fi
[[ "$#" == 0 ]]
[[ -x "$root/packages/backend/node_modules/.bin/prisma" ]]
node -e 'if(process.versions.node !== "20.19.0") process.exit(1)'
[[ -z "${ERP4_OWNER_ADMIN_URL:-}${ERP4_OWNER_READ_URL:-}${ERP4_OWNER_REFRESH_URL:-}${ERP4_OWNER_IMPORT_URL:-}${ERP4_OWNER_AUTH_URL:-}" ]]
tmp=$(mktemp -d "${RUNNER_TEMP:?}/erp4-owner-synthetic.XXXXXXXX")
export ERP4_OWNER_SYNTHETIC_ROOT="$tmp" ERP4_OWNER_SYNTHETIC_CONFIRM=1
db=erp4_pilot_acl
admin=erp4_pilot_acl_admin
image=docker.io/library/postgres:15@sha256:6ab12ad4395ee49ab49fe19530f7e183c5a9c97fc47cf687b3e281bec5f91ee4
cid=''
cleanup(){ if [[ "$cid" =~ ^[a-f0-9]{64}$ ]]; then docker stop --time 5 "$cid" >/dev/null || true; fi; }
trap cleanup EXIT
credential(){ node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))'; }
adminpw=$(credential); rpw=$(credential); fpw=$(credential); ipw=$(credential); apw=$(credential)
for p in "$adminpw" "$rpw" "$fpw" "$ipw" "$apw"; do [[ "$p" =~ ^[a-f0-9]{64}$ ]]; printf '::add-mask::%s\n' "$p"; done
[[ "$(printf '%s\n' "$adminpw" "$rpw" "$fpw" "$ipw" "$apw" | LC_ALL=C sort -u | wc -l)" -eq 5 ]]
cid=$(docker run --rm --detach --name "erp4-owner-synthetic-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}" \
 --tmpfs /var/lib/postgresql/data:rw,size=1g --publish 127.0.0.1::5432 \
 -e "POSTGRES_USER=$admin" -e "POSTGRES_PASSWORD=$adminpw" -e "POSTGRES_DB=$db" "$image" -c timezone=UTC)
[[ "$cid" =~ ^[a-f0-9]{64}$ ]]
binding=$(docker port "$cid" 5432/tcp)
[[ "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
port=${BASH_REMATCH[1]}
for _ in $(seq 1 60); do if docker exec "$cid" pg_isready -h 127.0.0.1 -U "$admin" -d "$db" >/dev/null; then break; fi; sleep 1; done
docker exec "$cid" pg_isready -h 127.0.0.1 -U "$admin" -d "$db" >/dev/null
docker exec -i "$cid" psql --no-psqlrc -q -v ON_ERROR_STOP=1 -U "$admin" -d "$db" >/dev/null <<SQL
CREATE ROLE erp4_pilot_acl_read LOGIN PASSWORD '$rpw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE erp4_pilot_acl_refresh LOGIN PASSWORD '$fpw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE erp4_pilot_acl_import LOGIN PASSWORD '$ipw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE erp4_pilot_acl_auth LOGIN PASSWORD '$apw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE erp4_pilot_acl_lock_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
SQL
export ERP4_OWNER_ADMIN_URL="postgresql://$admin:$adminpw@127.0.0.1:$port/$db?schema=public"
export ERP4_OWNER_READ_URL="postgresql://erp4_pilot_acl_read:$rpw@127.0.0.1:$port/$db?schema=public"
export ERP4_OWNER_REFRESH_URL="postgresql://erp4_pilot_acl_refresh:$fpw@127.0.0.1:$port/$db?schema=public"
export ERP4_OWNER_IMPORT_URL="postgresql://erp4_pilot_acl_import:$ipw@127.0.0.1:$port/$db?schema=public"
export ERP4_OWNER_AUTH_URL="postgresql://erp4_pilot_acl_auth:$apw@127.0.0.1:$port/$db?schema=public"
cd "$root/packages/backend"
DATABASE_URL="$ERP4_OWNER_ADMIN_URL" ./node_modules/.bin/prisma generate --config ./prisma.config.ts >/dev/null
DATABASE_URL="$ERP4_OWNER_ADMIN_URL" ./node_modules/.bin/prisma migrate deploy --config ./prisma.config.ts >/dev/null
DATABASE_URL="$ERP4_OWNER_ADMIN_URL" NODE_OPTIONS=--max-old-space-size=4096 npm run build >/dev/null
for f in pilot-acl-isolated.sql pilot-pg-lock-privileges.sql pilot-auth-role.sql; do
 docker exec -i "$cid" psql --no-psqlrc -q -v ON_ERROR_STOP=1 -U "$admin" -d "$db" < "scripts/pilot/$f" >/dev/null
done
node scripts/pilot/pilot-owner-synthetic-integration.mjs
