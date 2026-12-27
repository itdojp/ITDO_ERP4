#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -z "${TMPDIR:-}" || "${TMPDIR}" == "/tmp" || "${TMPDIR}" == /tmp/* ]]; then
  TMPDIR="$ROOT_DIR/.codex-local/tmp"
fi
export TMPDIR
mkdir -p "$TMPDIR"
SMOKE_DIR="$(mktemp -d "$TMPDIR/ops-quality.XXXXXX")"
cleanup() {
  rm -rf "$SMOKE_DIR"
}
trap cleanup EXIT

mapfile -t OPS_SHELL_FILES < <(find scripts/ops -type f -name '*.sh' | sort)
mapfile -t OPS_ENTRYPOINTS < <(find scripts/ops -maxdepth 1 -type f -name '*.sh' | sort)
BACKUP_SHELL_FILES=(
  scripts/backup-prod.sh
  scripts/backup-s3-retention.sh
  scripts/check-backup-s3-readiness.sh
  scripts/record-backup-s3-readiness.sh
  scripts/record-backup-s3-restore.sh
  scripts/record-storage-readiness.sh
  scripts/storage-readiness.sh
)
BACKUP_NODE_FILES=(
  scripts/backup-s3-manifest.mjs
  scripts/backup-s3-retention.mjs
  scripts/backup-s3-profile.test.mjs
  scripts/storage-readiness-record.mjs
  scripts/storage-readiness-record.test.mjs
)
E2E_RUNTIME_SHELL_FILES=(
  scripts/e2e-frontend.sh
)
TRIAL_EVIDENCE_SHELL_FILES=(
  scripts/quadlet/collect-trial-evidence.sh
  scripts/record-sakura-vps-trial.sh
)

printf '==> Checking ops shell script syntax\n'
for file in "${OPS_SHELL_FILES[@]}"; do
  bash -n "$file"
  printf 'syntax ok: %s\n' "$file"
done

for file in "${BACKUP_SHELL_FILES[@]}"; do
  bash -n "$file"
  printf 'syntax ok: %s\n' "$file"
done
for file in "${E2E_RUNTIME_SHELL_FILES[@]}"; do
  bash -n "$file"
  printf 'syntax ok: %s\n' "$file"
done
for file in "${TRIAL_EVIDENCE_SHELL_FILES[@]}"; do
  bash -n "$file"
  printf 'syntax ok: %s\n' "$file"
done
for file in "${BACKUP_NODE_FILES[@]}"; do
  node --check "$file"
  printf 'syntax ok: %s\n' "$file"
done

printf '==> Running shellcheck when available\n'
if command -v shellcheck >/dev/null 2>&1; then
  shellcheck -S warning "${OPS_SHELL_FILES[@]}"
else
  printf 'shellcheck not found; skipped optional shellcheck gate. bash -n remains blocking.\n'
fi

printf '==> Checking ops script help output\n'
for script in "${OPS_ENTRYPOINTS[@]}"; do
  "$script" --help >/dev/null
  printf 'help ok: %s\n' "$script"
done

printf '==> Checking destructive or secret-exposing command guard\n'
if grep -RInE '(rm[[:space:]].*(-r|-f|-rf|-fr)|git[[:space:]]+reset[[:space:]].*--hard|git[[:space:]]+clean[[:space:]].*(-f|-d)|podman[[:space:]]+volume[[:space:]]+rm|gcloud[[:space:]]+secrets[[:space:]]+versions[[:space:]]+access|gcloud[[:space:]]+secrets[[:space:]]+delete|gcloud[[:space:]]+projects[[:space:]]+delete|sudo[[:space:]]+(rm|shutdown|reboot))' scripts/ops; then
  printf 'Potentially destructive or secret-exposing command found in scripts/ops. Add an explicit reviewed guard before allowing it.\n' >&2
  exit 1
fi
printf 'destructive or secret-exposing command guard ok\n'

printf '==> Checking E2E external LLM isolation\n'
grep -Fq 'CHAT_EXTERNAL_LLM_PROVIDER=stub' scripts/e2e-frontend.sh || {
  printf 'E2E must force the Chat external LLM provider to the in-process stub.\n' >&2
  exit 1
}
grep -Fq 'KNOWLEDGE_EXTERNAL_LLM_PROVIDER="$E2E_KNOWLEDGE_LLM_PROVIDER"' scripts/e2e-frontend.sh || {
  printf 'E2E must bind the Knowledge provider to E2E_KNOWLEDGE_LLM_MODE.\n' >&2
  exit 1
}
for key in \
  CHAT_EXTERNAL_LLM_OPENAI_API_KEY \
  CHAT_EXTERNAL_LLM_OPENAI_BASE_URL \
  CHAT_EXTERNAL_LLM_ALLOWED_HOSTS \
  CHAT_EXTERNAL_LLM_ALLOW_HTTP \
  CHAT_EXTERNAL_LLM_ALLOW_PRIVATE_IP \
  KNOWLEDGE_EXTERNAL_LLM_OPENAI_API_KEY \
  KNOWLEDGE_EXTERNAL_LLM_OPENAI_BASE_URL \
  KNOWLEDGE_EXTERNAL_LLM_ALLOWED_HOSTS \
  KNOWLEDGE_EXTERNAL_LLM_ALLOW_HTTP \
  KNOWLEDGE_EXTERNAL_LLM_ALLOW_PRIVATE_IP; do
  grep -Fq -- "-u $key" scripts/e2e-frontend.sh || {
    printf 'E2E backend launch must remove inherited external LLM setting: %s\n' "$key" >&2
    exit 1
  }
done
printf 'E2E external LLM isolation ok\n'

require_env_key() {
  local file="$1"
  local key="$2"
  if ! grep -Eq "^${key}=" "$file"; then
    printf 'missing required sample env key: %s in %s\n' "$key" "$file" >&2
    return 1
  fi
  local value
  value="$(awk -F= -v key="$key" '$1 == key {print substr($0, index($0, "=") + 1); exit}' "$file")"
  if [[ -z "${value// }" ]]; then
    printf 'empty required sample env key: %s in %s\n' "$key" "$file" >&2
    return 1
  fi
}

require_env_key_declared() {
  local file="$1"
  local key="$2"
  if ! grep -Eq "^${key}=" "$file"; then
    printf 'missing declared sample env key: %s in %s\n' "$key" "$file" >&2
    return 1
  fi
}

storage_readiness_env="deploy/quadlet/env/erp4-storage-readiness.env.example"
for key in \
  ENVIRONMENT \
  BACKUP_DIR \
  BACKUP_PREFIX \
  STORAGE_READINESS_DRIVE_WARNING_PERCENT \
  STORAGE_READINESS_DRIVE_CRITICAL_PERCENT \
  STORAGE_READINESS_LOCAL_MAX_AGE_HOURS \
  STORAGE_READINESS_SAKURA_MAX_AGE_HOURS \
  STORAGE_READINESS_S3_TIMEOUT_MS \
  STORAGE_READINESS_GDRIVE_MAX_AGE_HOURS \
  STORAGE_READINESS_RESTORE_MAX_AGE_DAYS \
  STORAGE_READINESS_MIN_HOURLY \
  STORAGE_READINESS_MIN_DAILY \
  STORAGE_READINESS_MIN_WEEKLY \
  STORAGE_READINESS_MIN_MONTHLY \
  STORAGE_READINESS_RESTORE_EVIDENCE_FILE \
  STORAGE_READINESS_RESTORE_EXPECTED_BACKUP_ID; do
  require_env_key_declared "$storage_readiness_env" "$key"
done
grep -Fq 'status --porcelain --untracked-files=normal' scripts/record-storage-readiness.sh || {
  printf 'record-storage-readiness.sh must bind evidence to a clean repository\n' >&2
  exit 1
}

printf '==> Checking sample env keys and secret-like values\n'
gcp_env="docs/ops/examples/gcp-preflight.env.example"
vps_env="docs/ops/examples/vps-ops.env.example"
for key in \
  GCP_PROJECT_ID \
  GCP_WIF_POOL \
  GCP_WIF_PROVIDER \
  GCP_WIF_LOCATION \
  GCP_WIF_SERVICE_ACCOUNT \
  GCP_SECRET_GOOGLE_OIDC_CLIENT_SECRET \
  GCP_SECRET_CHAT_GDRIVE_CLIENT_SECRET \
  GCP_SECRET_CHAT_GDRIVE_REFRESH_TOKEN; do
  require_env_key "$gcp_env" "$key"
done
for key in \
  ERP4_DEPLOY_USER \
  ERP4_REPO_PARENT \
  ERP4_REPO_DIR \
  ERP4_GIT_REMOTE \
  ERP4_GIT_BRANCH \
  QUADLET_TARGET_DIR \
  FRONTEND_BUILD_ENV_FILE \
  BACKEND_HEALTH_URL \
  BACKEND_READY_URL \
  FRONTEND_URL; do
  require_env_key "$vps_env" "$key"
done

backup_env="docs/requirements/backup-restore.env.example"
for key in \
  ENVIRONMENT \
  COMMIT_SHA \
  DB_VERSION \
  SCHEMA_VERSION \
  APP_VERSION \
  BACKUP_RETENTION_CLASS \
  GPG_RECIPIENT \
  GPG_REMOVE_PLAINTEXT \
  S3_PROVIDER \
  S3_ENDPOINT_URL \
  S3_BUCKET \
  S3_PREFIX \
  S3_REGION \
  S3_VERIFY_DOWNLOAD \
  BACKUP_SECONDARY_PROVIDER \
  BACKUP_GDRIVE_CLIENT_ID \
  BACKUP_GDRIVE_CLIENT_SECRET \
  BACKUP_GDRIVE_REFRESH_TOKEN \
  BACKUP_GDRIVE_SHARED_DRIVE_ID \
  BACKUP_GDRIVE_FOLDER_ID \
  BACKUP_GDRIVE_UPLOAD_TIMEOUT_SEC \
  BACKUP_GDRIVE_RETRY_MAX \
  BACKUP_GDRIVE_VERIFY_DOWNLOAD \
  BACKUP_GDRIVE_STATE_DIR \
  BACKUP_GDRIVE_TRASH_CONFIRM \
  BACKUP_GDRIVE_PRUNE_CONFIRM \
  S3_EXECUTION_MODE \
  S3_REAL_RUN_CONFIRM \
  CHECK_WRITE \
  S3_OPERATOR_EVIDENCE_FILE \
  RETENTION_MIN_HOURLY \
  RETENTION_MIN_DAILY \
  RETENTION_MIN_WEEKLY \
  RETENTION_MIN_MONTHLY \
  PRUNE_CONFIRM \
  RETENTION_EXCLUSIVE_LOCK_CONFIRM \
  RETENTION_PLAN_SHA256; do
  require_env_key_declared "$backup_env" "$key"
done

private_key_pattern='-----''BEGIN (RSA|EC|OPENSSH) PRIVATE KEY-----|-----''BEGIN PRIVATE KEY-----|-----''BEGIN PGP PRIVATE KEY BLOCK-----'
secret_pattern="(${private_key_pattern}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{80,}|xox[baprs]-[A-Za-z0-9-]{10,}|https://hooks\.slack\.com/services/[A-Za-z0-9/_-]{20,}|ya29\.[0-9A-Za-z._-]{20,})"
secret_matches="$SMOKE_DIR/secret-like-matches.txt"
if grep -HnE "$secret_pattern" docs/ops/examples/*.env.example "$backup_env" > "$secret_matches"; then
  printf 'Sample env file contains a value that looks like a real secret. Locations only are shown to avoid reprinting the value.\n' >&2
  awk -F: 'NF >= 2 { print $1 ":" $2 }' "$secret_matches" >&2
  printf 'Replace the value with a placeholder or secret resource name.\n' >&2
  exit 1
fi
printf 'sample env checks ok\n'

run_smoke() {
  local label="$1"
  shift
  printf 'smoke: %s\n' "$label"
  "$@"
}

run_controlled_check() {
  local label="$1"
  local expected_pattern="$2"
  shift 2
  local required_pattern=""
  if [[ "${1:-}" == "--require" ]]; then
    required_pattern="$2"
    shift 2
  fi
  local output status
  printf 'controlled check: %s\n' "$label"
  set +e
  output="$({ "$@"; } 2>&1)"
  status=$?
  set -e
  printf '%s\n' "$output"
  if [[ "$status" -eq 0 ]]; then
    return 0
  fi
  if [[ -n "$required_pattern" ]] && ! grep -Eq "$required_pattern" <<<"$output"; then
    printf 'unexpected failure in %s: required diagnostic was not found: %s\n' "$label" "$required_pattern" >&2
    return "$status"
  fi
  if grep -Eq "$expected_pattern" <<<"$output"; then
    printf 'controlled non-zero exit accepted for environment-dependent check: %s\n' "$label"
    return 0
  fi
  printf 'unexpected failure in %s (exit %s)\n' "$label" "$status" >&2
  return "$status"
}

run_expected_failure() {
  local label="$1"
  local expected_pattern="$2"
  shift 2
  local output status
  printf 'expected failure: %s\n' "$label"
  set +e
  output="$({ "$@"; } 2>&1)"
  status=$?
  set -e
  printf '%s\n' "$output"
  if [[ "$status" -eq 0 ]]; then
    printf 'expected non-zero exit in %s\n' "$label" >&2
    return 1
  fi
  if ! grep -Eq "$expected_pattern" <<<"$output"; then
    printf 'expected diagnostic was not found in %s: %s\n' "$label" "$expected_pattern" >&2
    return 1
  fi
}

gdrive_legacy_env="$SMOKE_DIR/gdrive-legacy-ci.env"
cat > "$gdrive_legacy_env" <<'ENV'
CHAT_ATTACHMENT_GDRIVE_CLIENT_ID=placeholder-client-id
CHAT_ATTACHMENT_GDRIVE_CLIENT_SECRET=placeholder-client-secret
CHAT_ATTACHMENT_GDRIVE_REFRESH_TOKEN=placeholder-refresh-token
CHAT_ATTACHMENT_GDRIVE_FOLDER_ID=placeholder-folder-id
PDF_GDRIVE_FOLDER_ID=placeholder-pdf-folder-id
ENV
chmod 600 "$gdrive_legacy_env"

gdrive_common_env="$SMOKE_DIR/gdrive-common-ci.env"
cat > "$gdrive_common_env" <<'ENV'
ERP4_GDRIVE_CLIENT_ID=placeholder-common-client-id
ERP4_GDRIVE_CLIENT_SECRET=placeholder-common-client-secret
ERP4_GDRIVE_REFRESH_TOKEN=placeholder-common-refresh-token
ERP4_GDRIVE_SHARED_DRIVE_ID=placeholder-shared-drive-id
CHAT_ATTACHMENT_GDRIVE_FOLDER_ID=placeholder-folder-id
PDF_GDRIVE_FOLDER_ID=placeholder-pdf-folder-id
ENV
chmod 600 "$gdrive_common_env"

mkdir -p "$SMOKE_DIR/quadlet"
cp deploy/quadlet/env/erp4-postgres.env.example "$SMOKE_DIR/quadlet/erp4-postgres.env"
cp deploy/quadlet/env/erp4-backend.env.example "$SMOKE_DIR/quadlet/erp4-backend.env"
cp deploy/quadlet/env/erp4-frontend-build.env.example "$SMOKE_DIR/frontend-build.env"
chmod 600 "$SMOKE_DIR/quadlet/erp4-postgres.env" "$SMOKE_DIR/quadlet/erp4-backend.env" "$SMOKE_DIR/frontend-build.env"

run_controlled_check 'gcp-preflight missing-gcloud or unauthenticated safe check' '(gcloud is not installed|Summary: failures=[1-9][0-9]*)' \
  scripts/ops/gcp-preflight.sh --check --project erp4-ci-smoke --allow-missing-gcloud --markdown-summary "$SMOKE_DIR/gcp-preflight.md"
run_smoke 'gcp-drive legacy alias dry-run with placeholder env' \
  scripts/ops/gcp-drive-check.sh --dry-run --env-file "$gdrive_legacy_env" --mode read --markdown-summary "$SMOKE_DIR/gdrive-legacy.md"
run_smoke 'gcp-drive common credential dry-run with placeholder env' \
  scripts/ops/gcp-drive-check.sh --dry-run --env-file "$gdrive_common_env" --mode read --markdown-summary "$SMOKE_DIR/gdrive-common.md"
run_smoke 'gcp-drive non-Chat target uses common credentials' \
  scripts/ops/gcp-drive-check.sh --dry-run --env-file "$gdrive_common_env" --target pdf --mode read --markdown-summary "$SMOKE_DIR/gdrive-pdf.md"
run_controlled_check 'gcp-drive non-Chat target rejects legacy-only credentials' 'non-Chat targets do not use legacy fallback' \
  scripts/ops/gcp-drive-check.sh --dry-run --env-file "$gdrive_legacy_env" --target pdf --mode read
gdrive_permissive_env="$SMOKE_DIR/gdrive-permissive-ci.env"
cp "$gdrive_common_env" "$gdrive_permissive_env"
chmod 644 "$gdrive_permissive_env"
run_controlled_check 'gcp-drive rejects permissive credential file mode' 'should not be readable' \
  scripts/ops/gcp-drive-check.sh --dry-run --env-file "$gdrive_permissive_env" --mode read
gdrive_symlink_env="$SMOKE_DIR/gdrive-symlink-ci.env"
ln -s "$gdrive_common_env" "$gdrive_symlink_env"
run_controlled_check 'gcp-drive rejects credential file symlink' 'must not be a symbolic link' \
  scripts/ops/gcp-drive-check.sh --dry-run --env-file "$gdrive_symlink_env" --mode read
run_controlled_check 'gcp-drive provision requires protected output file' 'folder-id-output-file' \
  scripts/ops/gcp-drive-check.sh --dry-run --env-file "$gdrive_common_env" --mode read --provision-folder
gdrive_reconcile_state="$SMOKE_DIR/gdrive-provision-state.env"
cat >"$gdrive_reconcile_state" <<'ENV'
ERP4_GDRIVE_PROVISION_MARKER=00000000-0000-4000-8000-000000000000
ERP4_GDRIVE_PROVISION_STATE=CREATE_STARTED
ENV
chmod 600 "$gdrive_reconcile_state"
run_smoke 'gcp-drive provision reconciliation dry-run' \
  scripts/ops/gcp-drive-check.sh --dry-run --env-file "$gdrive_common_env" --mode read --reconcile-provision --folder-id-output-file "$gdrive_reconcile_state"
run_smoke 'sakura bootstrap dry-run' \
  scripts/ops/sakura-vps-bootstrap.sh --dry-run --deploy-user deploy --repo-parent "$SMOKE_DIR/repo-parent" --repo-dir "$SMOKE_DIR/repo-parent/ITDO_ERP4" --skip-apt --skip-linger
run_smoke 'sakura deploy dry-run with all mutating phases skipped' \
  scripts/ops/sakura-vps-deploy.sh --dry-run --repo-dir "$ROOT_DIR" --target-dir "$SMOKE_DIR/quadlet" --frontend-build-env "$SMOKE_DIR/frontend-build.env" --skip-git-update --skip-npm-ci --skip-build-images --skip-start
run_smoke 'sakura private-smoke deploy dry-run propagates profile' \
  scripts/ops/sakura-vps-deploy.sh --dry-run --profile private-smoke --repo-dir "$ROOT_DIR" --target-dir "$SMOKE_DIR/quadlet" --frontend-build-env "$SMOKE_DIR/frontend-build.env" --skip-git-update --skip-npm-ci --skip-build-images --skip-start
printf 'smoke: sakura private-smoke image build propagates profile\n'
sakura_private_build_output="$(
  scripts/ops/sakura-vps-deploy.sh --dry-run --profile private-smoke --repo-dir "$ROOT_DIR" \
    --target-dir "$SMOKE_DIR/quadlet" --frontend-build-env "$SMOKE_DIR/frontend-build.env" \
    --skip-git-update --skip-npm-ci --skip-start
)"
grep -Fq -- 'scripts/quadlet/build-images.sh --profile private-smoke --frontend-build-env' <<<"$sakura_private_build_output" || \
  fail 'sakura private-smoke deploy did not pass its profile to build-images.sh'
grep -Fq -- 'scripts/quadlet/build-images.sh' <<<"$sakura_private_build_output" || \
  fail 'sakura private-smoke deploy did not invoke build-images.sh'
printf 'smoke: sakura update dry-run delegates unit install to update-stack\n'
sakura_update_output="$(
  scripts/ops/sakura-vps-deploy.sh --dry-run --update-existing --repo-dir "$ROOT_DIR" \
    --target-dir "$SMOKE_DIR/quadlet" --frontend-build-env "$SMOKE_DIR/frontend-build.env" \
    --skip-git-update --skip-npm-ci --skip-build-images
)"
grep -Fq -- 'scripts/quadlet/update-stack.sh' <<<"$sakura_update_output" || \
  fail 'sakura update dry-run did not delegate to update-stack.sh'
if grep -Fq -- 'scripts/quadlet/install-user-units.sh' <<<"$sakura_update_output"; then
  fail 'sakura update dry-run installed units before update-stack could detect profile changes'
fi
run_controlled_check 'sakura preflight check' 'Summary: failures=[1-9][0-9]*' \
  scripts/ops/sakura-vps-preflight.sh --check --repo-dir "$ROOT_DIR" --min-memory-mb 1 --min-disk-mb 1 --port 1
run_controlled_check 'sakura verify check without live stack' '(failed to connect to systemd user bus|http[[:space:]]+backend health[[:space:]]+failed|db[[:space:]]+postgres ready[[:space:]]+failed|verification failed: [1-9][0-9]* step\(s\))' --require 'OK: Quadlet env validation passed' \
  env TIMEOUT_SECONDS=1 INTERVAL_SECONDS=1 BACKEND_HEALTH_URL=http://127.0.0.1:1/healthz BACKEND_READY_URL=http://127.0.0.1:1/readyz FRONTEND_URL=http://127.0.0.1:1/ \
  scripts/ops/sakura-vps-verify.sh --check --target-dir "$SMOKE_DIR/quadlet" --frontend-build-env "$SMOKE_DIR/frontend-build.env" --markdown-summary "$SMOKE_DIR/verify.md"

trial_evidence_dir="$SMOKE_DIR/trial-evidence"
trial_report_dir="$SMOKE_DIR/trial-report"
mkdir -p "$trial_evidence_dir" "$trial_report_dir"
cat >"$trial_evidence_dir/meta.txt" <<EOF
host=synthetic-host
git_commit=$(git rev-parse HEAD)
profile=private-smoke
include_proxy=0
lines=100
collected_at=2026-08-14T00:00:00Z
status_stack_exit=0
logs_stack_exit=0
list_timers_exit=0
check_https_exit=
EOF
: >"$trial_evidence_dir/status-stack.txt"
: >"$trial_evidence_dir/logs-stack.txt"
: >"$trial_evidence_dir/list-timers.txt"
run_expected_failure 'trial recorder rejects profile provenance mismatch' 'requested PROFILE does not match the collected evidence profile' \
  env EVIDENCE_DIR="$trial_evidence_dir" OUT_DIR="$trial_report_dir" DATE_STAMP=2026-08-14 RUN_LABEL=mismatch PROFILE=production \
  scripts/record-sakura-vps-trial.sh
printf 'smoke: trial recorder accepts matching profile provenance\n'
env EVIDENCE_DIR="$trial_evidence_dir" OUT_DIR="$trial_report_dir" DATE_STAMP=2026-08-14 RUN_LABEL=match PROFILE=private-smoke \
  scripts/record-sakura-vps-trial.sh
grep -Fq -- '- profile: `private-smoke`' "$trial_report_dir/2026-08-14-sakura-vps-trial-match.md" || \
  fail 'trial recorder did not preserve the collected profile'

# Independent pilot acceptance tests are mandatory; use local TLS fixtures only.
run_smoke 'pilot HTTPS pure acceptance fixtures' node tests/prior-fixtures.test.cjs
run_smoke 'pilot HTTPS local TLS adapter' node tests/check-pilot-https.test.cjs

printf 'Ops script checks completed.\n'
