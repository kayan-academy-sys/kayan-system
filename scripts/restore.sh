#!/usr/bin/env bash
# استعادة نسخة احتياطية إلى قاعدة فارغة: ./scripts/restore.sh backups/kayan-XXXX.dump
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL required}"
FILE="${1:?usage: restore.sh <backup-file>}"
: "${CONFIRM_ISOLATED_EMPTY_DATABASE:?set CONFIRM_ISOLATED_EMPTY_DATABASE=yes to proceed}"
[ "$CONFIRM_ISOLATED_EMPTY_DATABASE" = "yes" ] || { echo "refused"; exit 1; }
# ارفض أي قاعدة فيها جداول
COUNT=$(psql "$DATABASE_URL" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")
[ "$COUNT" = "0" ] || { echo "refused: target database is not empty ($COUNT tables)"; exit 1; }
pg_restore "$DATABASE_URL" --clean --if-exists --no-owner "$FILE"
echo "restored from $FILE"
