#!/usr/bin/env bash
# check-image.sh — start a built TEA image against a throwaway Postgres and
# check that it works.
#
#   check-image.sh <image> <node|bun>
#
# It passes when, in order:
#   - the image's start script applies the migrations,
#   - /api/health answers 200,
#   - no Prisma engine file was written after the container started (the image
#     holds what it needs and downloaded none),
#   - the log holds the address guard's self-check pass line,
#   - the server is process 1 and runs as uid 1001,
#   - for the bun image, the Prisma version inside the image equals the one
#     in bun.lock (the node image installs its own, older Prisma on purpose),
#   - for the bun image, there is no `node` in the image.
# The database and container are removed on exit.
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: $0 <image> <node|bun>" >&2; exit 2; }
image=$1; runtime=$2
[[ "$runtime" == "node" || "$runtime" == "bun" ]] || { echo "runtime must be node or bun" >&2; exit 2; }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
suffix="$$-$(date +%s)"
net="tea-image-check-$suffix"
db="tea-image-check-db-$suffix"
app="tea-image-check-app-$suffix"
# Docker picks a free host port unless CHECK_IMAGE_PORT names one.
publish="127.0.0.1:${CHECK_IMAGE_PORT:-}:3000"

cleanup() {
	docker rm -f "$app" "$db" >/dev/null 2>&1 || true
	docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() { echo "FAIL ($runtime): $*" >&2; docker logs "$app" 2>&1 | tail -40 >&2 || true; exit 1; }

docker network create "$net" >/dev/null
docker run -d --name "$db" --network "$net" \
	-e POSTGRES_USER=tea_user -e POSTGRES_PASSWORD=tea_password -e POSTGRES_DB=tea_check \
	postgres:16 >/dev/null
# The postgres image starts a temporary server to initialise, stops it, then
# starts the real one: ready means the "ready" line appeared twice.
for _ in $(seq 1 90); do
	[[ "$(docker logs "$db" 2>&1 | grep -c 'database system is ready to accept connections')" -ge 2 ]] && break
	sleep 1
done
docker exec "$db" pg_isready -U tea_user -d tea_check -q || fail "postgres did not become ready"

docker run -d --name "$app" --network "$net" -p "$publish" \
	-e DATABASE_URL="postgresql://tea_user:tea_password@${db}:5432/tea_check" \
	-e NEXTAUTH_SECRET=throwaway-image-check-secret -e NEXTAUTH_URL="http://localhost:3000" \
	-e USE_LOCAL_STORAGE=true \
	"$image" >/dev/null

mapping=$(docker port "$app" 3000/tcp | head -1)
host_port=${mapping##*:}
[[ "$host_port" =~ ^[0-9]+$ ]] || fail "could not read the published port from docker"

status=000
for _ in $(seq 1 90); do
	status=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${host_port}/api/health" || true)
	[[ "$status" == "200" ]] && break
	docker ps -q --filter "name=$app" | grep -q . || fail "the container exited"
	sleep 2
done
[[ "$status" == "200" ]] || fail "/api/health answered $status"
echo "health: 200"

logs=$(docker logs "$app" 2>&1)
grep -q "Migrations applied successfully" <<<"$logs" || fail "no migration success line in the log"
echo "migrations: applied"

# `docker diff` lists what changed since the container started, so an engine
# that Prisma downloaded shows up there. Only a file's own name is matched.
changes=$(docker diff "$app") || fail "docker diff could not list the container's changes"
downloaded=$(grep -E '(schema-engine|query-engine|query_engine)[^/]*$' <<<"$changes" || true)
[[ -z "$downloaded" ]] || fail "an engine file was written after the container started: ${downloaded//$'\n'/, }"
echo "engines: none downloaded"

# The guard's check runs at start-up; give a slow start a few seconds.
for _ in $(seq 1 15); do
	grep 'model-address-guard' <<<"$logs" | grep -q "The address guard refused its test connection, as it must." && break
	sleep 1
	logs=$(docker logs "$app" 2>&1)
done
grep 'model-address-guard' <<<"$logs" | grep -q "The address guard refused its test connection, as it must." \
	|| fail "the guard's self-check pass line is not in the log"
echo "guard self-check: passed"

# The start script execs the server, so it is process 1 in the container.
server_uid=$(docker exec "$app" sh -c 'grep "^Uid:" /proc/1/status' | tr -s ' \t' ' ' | cut -d' ' -f2)
# (Next.js renames the process's command line, so the program is read from its path.)
server_program=$(docker exec "$app" readlink /proc/1/exe)
[[ "$(basename "$server_program")" == "$runtime" ]] || fail "process 1 is $server_program, not $runtime"
[[ "$server_uid" == "1001" ]] || fail "the server runs as uid ${server_uid:-unknown}, not 1001"
echo "server: $runtime as uid 1001"

if [[ "$runtime" == "bun" ]]; then
	lock_version=$(grep -oE '"prisma@[0-9]+\.[0-9]+\.[0-9]+"' "$REPO_ROOT/bun.lock" | head -1 | tr -d '"' | cut -d@ -f2)
	[[ -n "$lock_version" ]] || fail "could not read the app's Prisma version from bun.lock"
	image_version=$(docker exec "$app" bun -e 'console.log(require("/opt/prisma/node_modules/prisma/package.json").version)')
	[[ "$image_version" == "$lock_version" ]] \
		|| fail "the image's Prisma is $image_version but the app's is $lock_version"
	echo "prisma: $image_version (matches bun.lock)"
	if docker exec "$app" sh -c 'command -v node' >/dev/null 2>&1; then
		fail "there is a node binary in the bun image"
	fi
	echo "node: absent"
fi
echo "OK ($runtime)"
