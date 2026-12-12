#!/bin/sh
set -e

# The image sets TEA_SERVER_RUNTIME=bun when it was built to run on Bun and has
# no Node in it; every other image runs on Node. Only unset, empty, "node" and
# "bun" are accepted, and the chosen runtime must be in this image.
runtime="${TEA_SERVER_RUNTIME:-node}"
case "$runtime" in
  node|bun) ;;
  *)
    echo "TEA_SERVER_RUNTIME must be node or bun, not \"$runtime\"." >&2
    exit 1
    ;;
esac
if ! command -v "$runtime" >/dev/null 2>&1; then
  echo "TEA_SERVER_RUNTIME is $runtime but this image has no $runtime; it was built for the other runtime." >&2
  exit 1
fi

echo "Running database migrations..."
if [ "$runtime" = "bun" ]; then
  NODE_PATH=/opt/prisma/node_modules bun /opt/prisma/node_modules/prisma/build/index.js migrate deploy
else
  NODE_PATH=/opt/prisma/node_modules /opt/prisma/node_modules/.bin/prisma migrate deploy
fi
echo "Migrations applied successfully."

echo "Starting Next.js server..."
exec "$runtime" server.js
