#!/usr/bin/env bash
set -euo pipefail

ROOT_USER="${MYSQL_ROOT_USER:-root}"
ROOT_PASSWORD="${MYSQL_ROOT_PASSWORD:-}"
HOST="${MYSQL_HOST:-127.0.0.1}"
PORT="${MYSQL_PORT:-3306}"
DB="${MYSQL_DATABASE:-project-luotai}"
DUMP_FILE="${1:-Db_project-luotai_20260112_023209.sql}"

if [[ ! -f "$DUMP_FILE" ]]; then
  echo "找不到 dump 文件：$DUMP_FILE"
  echo "用法：bash scripts/init_db.sh [dump.sql]"
  exit 1
fi

mysql_args=( -h "$HOST" -P "$PORT" -u "$ROOT_USER" )
if [[ -n "$ROOT_PASSWORD" ]]; then
  mysql_args+=( -p"$ROOT_PASSWORD" )
fi

echo "[1/3] 创建数据库（如不存在）：$DB"
mysql "${mysql_args[@]}" -e "CREATE DATABASE IF NOT EXISTS \`$DB\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"

echo "[2/3] 导入 dump：$DUMP_FILE -> $DB（可能需要较长时间）"
mysql "${mysql_args[@]}" "$DB" < "$DUMP_FILE"

echo "[3/3] （可选）创建只读用户 chat_ro / chat_ro_pass"
mysql "${mysql_args[@]}" -e "CREATE USER IF NOT EXISTS 'chat_ro'@'%' IDENTIFIED BY 'chat_ro_pass'; GRANT SELECT ON \`$DB\`.* TO 'chat_ro'@'%'; FLUSH PRIVILEGES;"

echo "完成"
