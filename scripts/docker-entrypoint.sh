#!/bin/sh
set -e

# The image sets TEA_SERVER_RUNTIME=bun when it was built to run on Bun and has
# no Node in it; every other image runs on Node.
echo "Running database migrations..."
if [ "${TEA_SERVER_RUNTIME:-node}" = "bun" ]; then
  NODE_PATH=/opt/prisma/node_modules bun /opt/prisma/node_modules/prisma/build/index.js migrate deploy
else
  NODE_PATH=/opt/prisma/node_modules /opt/prisma/node_modules/.bin/prisma migrate deploy
fi
echo "Migrations applied successfully."

echo "Starting Next.js server..."
if [ "${TEA_SERVER_RUNTIME:-node}" = "bun" ]; then
  exec bun server.js
fi
exec node server.js
