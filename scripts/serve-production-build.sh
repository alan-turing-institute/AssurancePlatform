#!/usr/bin/env bash
# serve-production-build.sh — build and serve a production TEA instance on a
# throwaway database, for browser-based verification of a change.
#
#   serve-production-build.sh up <port>    build, seed a fresh database, start
#   serve-production-build.sh down <port>  stop the server and drop its database
#
# The build always runs on Node. TEA_SERVER_RUNTIME=bun starts the standalone
# server on Bun instead of the default, Node.
#
# Everything this script creates is disposable and local:
#   - the database lives on a local test database container: by default
#     tea_postgres_test, the `postgres-test` service of
#     docker-compose.local.yml. TEA_TEST_DB_CONTAINER names another; its port
#     is read from the container. The database is created fresh on every `up`,
#     named "serve_<port>_<epoch>", and `down` drops only that name, from the
#     container recorded by `up` — never anything without the "serve_" prefix.
#     The dev database is never touched, and `prisma migrate reset` is never run.
#   - the server binds to localhost:<port> with a throwaway NEXTAUTH_SECRET.
#   - `down` kills only the PID recorded by `up` (the standalone server
#     process renames itself, so pkill by name would miss it or hit the
#     wrong one).
#
# State (the recorded PID, database and container names) and logs live under
# .tmp/ in this checkout, not /tmp, so they belong to it and are already
# gitignored.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
STATE_DIR="$REPO_ROOT/.tmp/serve-production-build"
DB_PREFIX="serve_"
DEFAULT_DB_CONTAINER="tea_postgres_test"

usage() { echo "usage: $0 up|down <port>" >&2; exit 2; }
# The characters Docker allows in a container name; the first cannot be one
# that would make `docker` read the name as an option.
valid_container_name() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; }
[[ $# -eq 2 ]] || usage
action=$1; port=$2
[[ "$port" =~ ^[0-9]+$ ]] || { echo "refusing: port must be numeric" >&2; exit 2; }

# The runtime that runs the standalone server: node (the default) or bun.
# Only `up` uses it; `down` recognises either by the server.js on the command line.
server_runtime="${TEA_SERVER_RUNTIME:-node}"
[[ "$server_runtime" == "node" || "$server_runtime" == "bun" ]] \
	|| { echo "refusing: TEA_SERVER_RUNTIME must be node or bun" >&2; exit 2; }

# Only `up` uses the setting; `down` uses the container recorded in the state file.
db_container="${TEA_TEST_DB_CONTAINER:-$DEFAULT_DB_CONTAINER}"
valid_container_name "$db_container" \
	|| { echo "refusing: TEA_TEST_DB_CONTAINER is not a container name" >&2; exit 2; }

state_file="$STATE_DIR/${port}.state"
mkdir -p "$STATE_DIR"

if [[ "$action" == "down" ]]; then
	if [[ ! -f "$state_file" ]]; then
		echo "no state for :$port — nothing started by this script is running"
		exit 0
	fi
	# Read only the keys we expect, one line at a time — never source the
	# file. A tampered state file (e.g. a shell command tacked onto DB=) is
	# just a string here until it passes the format checks below.
	# A missing line reads as empty: a run that failed before the server
	# started recorded no PID.
	read_state_value() {
		{ grep -m1 -E "^${1}=" "$state_file" || true; } | cut -d= -f2-
	}
	pid="$(read_state_value PID)"
	db="$(read_state_value DB)"
	db_container="$(read_state_value CONTAINER)"
	db_container="${db_container:-$DEFAULT_DB_CONTAINER}"
	if ! valid_container_name "$db_container"; then
		echo "refusing: state file has an invalid container name '$db_container'" >&2
		exit 1
	fi
	if [[ -n "$pid" && ! "$pid" =~ ^[0-9]+$ ]]; then
		echo "refusing: state file has an invalid pid '$pid'" >&2
		exit 1
	fi
	if [[ -n "$db" && ! "$db" =~ ^serve_[0-9]+_[0-9]+$ ]]; then
		echo "refusing: state file has an invalid database name '$db' — does not match '${DB_PREFIX}<port>_<epoch>'" >&2
		exit 1
	fi
	if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
		cmdline=""
		if [[ -r "/proc/$pid/cmdline" ]]; then
			cmdline="$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null || true)"
		fi
		if [[ "$cmdline" == *server.js* || "$cmdline" == *next-server* ]]; then
			kill "$pid"; sleep 1; kill -0 "$pid" 2>/dev/null && kill -9 "$pid" || true
			echo "stopped pid $pid on :$port"
		else
			echo "pid $pid was reused by another process (cmdline does not match) — not killing it"
		fi
	else
		echo "no live process for :$port (already stopped)"
	fi
	if [[ -n "$db" ]]; then
		docker exec "$db_container" psql -U tea_user -d tea_test_admin -c "DROP DATABASE IF EXISTS ${db}" >/dev/null
		echo "dropped database $db"
	fi
	rm -f "$state_file"
	exit 0
fi
[[ "$action" == "up" ]] || usage

if [[ -f "$state_file" ]]; then
	echo "refusing: $state_file already exists — run '$0 down $port' first" >&2
	exit 2
fi
if ss -ltn | awk '{print $4}' | grep -q ":${port}$"; then
	echo "refusing: :$port is already in use" >&2
	exit 2
fi
if ! docker exec "$db_container" pg_isready -U tea_user -d tea_test_admin -q; then
	echo "refusing: the database in container $db_container is not reachable — start the default one with:" >&2
	echo "  docker compose -f docker-compose.local.yml up -d postgres-test" >&2
	exit 2
fi
# The port comes from the container, so the two cannot disagree. `docker port`
# can print one line per address family; the first is enough.
db_port="$(docker port "$db_container" 5432/tcp || true)"
db_port="${db_port%%$'\n'*}"
db_port="${db_port##*:}"
[[ "$db_port" =~ ^[0-9]+$ ]] \
	|| { echo "refusing: container $db_container reports no port for 5432/tcp" >&2; exit 2; }
db_server="postgresql://tea_user:tea_password@localhost:${db_port}" # pragma: allowlist secret

db="${DB_PREFIX}${port}_$(date +%s)"
db_url="${db_server}/${db}"
secret="throwaway-verify-secret-${port}-not-for-production"
log_dir="$STATE_DIR"
build_log="$log_dir/${port}.build.log"
migrate_log="$log_dir/${port}.migrate.log"
seed_log="$log_dir/${port}.seed.log"
server_log="$log_dir/${port}.server.log"

seed_password="${SEED_USER_PASSWORD:-}"
if [[ -z "$seed_password" ]]; then
	# Must satisfy lib/schemas/user.ts's passwordSchema: >=8 chars, an
	# uppercase letter, a digit, a special character. The random part alone
	# (lowercase hex) never guarantees that, so a fixed suffix does.
	seed_password="$(openssl rand -hex 12)Aa1!"
fi

echo "== 1/6 generate prisma client (placeholder DATABASE_URL, so a fresh checkout builds)"
( cd "$REPO_ROOT" \
	&& DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder" \
		bun x --no-install prisma generate ) >"$build_log" 2>&1 \
	|| { tail -30 "$build_log" >&2; exit 1; }

echo "== 2/6 production build"
# page-data collection needs a reachable database; the admin DB on the test container will do
( cd "$REPO_ROOT" && DATABASE_URL="${db_server}/tea_test_admin" bun run build ) >>"$build_log" 2>&1 \
	|| { tail -30 "$build_log" >&2; exit 1; }
# next build rewrites these two tracked files; put them back so the checkout stays clean
git -C "$REPO_ROOT" checkout -- tsconfig.json next-env.d.ts 2>/dev/null || true

echo "== 3/6 static assets beside the standalone server"
mkdir -p "$REPO_ROOT/.next/standalone/.next"
rm -rf "$REPO_ROOT/.next/standalone/.next/static" "$REPO_ROOT/.next/standalone/public"
cp -r "$REPO_ROOT/.next/static" "$REPO_ROOT/.next/standalone/.next/static"
cp -r "$REPO_ROOT/public" "$REPO_ROOT/.next/standalone/public"

echo "== 4/6 fresh database $db on $db_container ($db_port)"
docker exec "$db_container" psql -U tea_user -d tea_test_admin -c "CREATE DATABASE ${db}" >/dev/null
# record state as soon as the database exists, so a failure from here on still leaves `down` able to clean up
cat >"$state_file" <<EOF
DB=$db
PORT=$port
CONTAINER=$db_container
EOF
( cd "$REPO_ROOT" && DATABASE_URL="$db_url" bun x --no-install prisma migrate deploy ) >"$migrate_log" 2>&1 \
	|| { tail -20 "$migrate_log" >&2; exit 1; }

echo "== 5/6 seed"
( cd "$REPO_ROOT" \
	&& DATABASE_URL="$db_url" SEED_USER_PASSWORD="$seed_password" \
		bun x --no-install tsx prisma/seed/dev-seed.ts ) >"$seed_log" 2>&1 \
	|| { tail -20 "$seed_log" >&2; exit 1; }
# one trashed case with an archived Discover copy, so the page checker measures those pages populated
( cd "$REPO_ROOT" \
	&& DATABASE_URL="$db_url" bun x --no-install tsx prisma/seed/page-check-state.ts ) >>"$seed_log" 2>&1 \
	|| { tail -20 "$seed_log" >&2; exit 1; }

echo "== 6/6 start standalone server on :$port"
# USE_LOCAL_STORAGE: a production build has no Azure Blob settings here, so without it every upload
# route returns "storage not configured". Files land under <standalone>/uploads (UPLOADS_DIR's
# default, <cwd>/uploads — Next's generated standalone server.js chdir()s to its own folder on
# startup, so that's where this server's process.cwd() resolves to), which is disposable with
# everything else this script creates.
DATABASE_URL="$db_url" NEXTAUTH_SECRET="$secret" NEXTAUTH_URL="http://localhost:${port}" PORT="$port" HOSTNAME=127.0.0.1 \
	USE_LOCAL_STORAGE=true nohup "$server_runtime" "$REPO_ROOT/.next/standalone/server.js" >"$server_log" 2>&1 &
pid=$!
cat >"$state_file" <<EOF
PID=$pid
DB=$db
PORT=$port
CONTAINER=$db_container
EOF
not_ready() {
	echo "$1 — last lines of $server_log:" >&2
	tail -20 "$server_log" >&2
	exit 1
}
# True only when the server started above is listening on the port, and nothing
# else is: an answer from another process says nothing about this build.
# awk reads all of its input, so `ss` cannot be killed by a closed pipe.
only_our_server_listens() {
	ss -ltnp | awk -v address=":${port}\$" -v owner="pid=${pid}," '
		$4 ~ address { if (index($0, owner)) ours = 1; else others = 1 }
		END { exit !(ours && !others) }'
}
ready=""
for _ in $(seq 1 60); do
	kill -0 "$pid" 2>/dev/null || not_ready "the server exited before it was ready"
	if only_our_server_listens && curl -sf -o /dev/null "http://localhost:${port}/"; then
		ready=yes
		break
	fi
	sleep 1
done
[[ -n "$ready" ]] || not_ready "the server started here did not answer on :$port"
# on disk: <standalone>/.next/static/chunks/x.js  → served at: /_next/static/chunks/x.js
# `-print -quit` stops find after the first match itself, rather than piping into
# `head -1`: with many chunks, `head` closes the pipe as soon as it has its one line,
# and `find` can be killed by SIGPIPE trying to write the next match — which, under
# `pipefail`, aborted this script (silently, right here) under load.
chunk_file=$(find "$REPO_ROOT/.next/standalone/.next/static/chunks" -name '*.js' -print -quit)
chunk="/_next${chunk_file#"$REPO_ROOT"/.next/standalone/.next}"
code=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:${port}${chunk}") \
	|| { echo "nothing answered for static chunk $chunk on :$port — do not trust any render" >&2; exit 1; }
[[ "$code" == "200" ]] || { echo "static chunk $chunk returned $code — client bundle is NOT being served; do not trust any render" >&2; exit 1; }

echo "READY url=http://localhost:${port} db=${db} commit=$(git -C "$REPO_ROOT" rev-parse --short HEAD)"
echo "seed password (local-only, this database is throwaway): $seed_password"
