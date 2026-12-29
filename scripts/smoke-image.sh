#!/bin/sh
# Starts a built image against an empty database, as compose.prod.yaml does: what only the image has (the traced modules,
# sharp for its own platform) is not in the checkout the other tests run in. Usage: scripts/smoke-image.sh IMAGE
set -eu
image=$1
name=lidmaat-smoke-$$
trap 'docker rm -f "$name-app" "$name-db" >/dev/null 2>&1; docker network rm "$name" >/dev/null 2>&1' EXIT
docker network create "$name" >/dev/null
docker run -d --name "$name-db" --network "$name" -e POSTGRES_PASSWORD=smoke -e POSTGRES_DB=lidmaat \
  "$(sed -n 's/^    image: \(postgres:.*\)/\1/p' compose.prod.yaml | head -n 1)" >/dev/null
until docker exec "$name-db" pg_isready -q -h 127.0.0.1; do sleep 1; done
docker run -d --name "$name-app" --network "$name" --init --cap-drop ALL \
  -e APP_URL=https://smoke.internal -e BETTER_AUTH_SECRET="$(openssl rand -base64 32)" -e TRUSTED_PROXIES=127.0.0.1 \
  -e SMTP_URL=smtp://127.0.0.1:25 -e SMTP_ALLOW_PLAIN=true -e MAIL_FROM=smoke@smoke.internal -e WORKER_MODE=inline -e UPDATE_CHECK=off \
  -e DATABASE_URL="postgres://postgres:smoke@$name-db:5432/lidmaat" "$image" >/dev/null
for _ in $(seq 60); do
  [ "$(docker inspect -f '{{.State.Running}}' "$name-app")" = true ] || break
  if docker exec "$name-app" node -e "fetch('http://127.0.0.1:3000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"; then
    docker exec "$name-app" node -e "require('sharp')"
    echo "$image answers"
    exit 0
  fi
  sleep 1
done
docker logs "$name-app" >&2
exit 1
