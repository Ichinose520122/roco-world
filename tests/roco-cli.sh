#!/usr/bin/env bash
# Isolated integration test. No access to production volumes or R2 credentials.
set -euo pipefail
script=$(realpath "${1:-deploy/roco.sh}")
image=${ROCO_TEST_IMAGE:-roco-world:smoke}
docker image inspect "$image" >/dev/null
tmp=$(mktemp -d)
export PROJECT_DIR="$tmp" COMPOSE_PROJECT_NAME="rocotest$$" COMPOSE_FILE="$tmp/compose.yaml"
export COMPOSE_ANSI=never
export LOCK_FILE="$tmp/task.lock" R2_REMOTE="$tmp/mock" RCLONE_CONFIG=/dev/null
cd "$tmp"
cleanup() {
  docker compose down --timeout 3 >/dev/null
  [[ "$tmp" == /tmp/tmp.* && ! -L "$tmp" ]] && rm -rf -- "$tmp"
}
trap cleanup EXIT
mkdir data mock
chown 1000:1000 data
cat > compose.yaml <<EOF
services:
  app:
    image: $image
    network_mode: none
    environment:
      DB_PATH: /app/data/gallery.sqlite
      STORAGE_ROOT: /app/data/images
    volumes:
      - ./data:/app/data
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1))"]
      interval: 1s
      retries: 8
      timeout: 3s
EOF
docker compose up -d --no-build --pull never --wait app
docker compose exec -T app node --input-type=module <<'JS'
import sharp from "sharp";
import { DatabaseSync } from "node:sqlite";
import { LocalGalleryBucket } from "./server/storage.js";
const bucket = new LocalGalleryBucket("/app/data/images");
const png = await sharp({create:{width:8,height:8,channels:3,background:"red"}}).png().toBuffer();
const key = "gallery/测试 [12].png";
await bucket.put(key, png, {httpMetadata:{contentType:"image/png"}});
const db = new DatabaseSync("/app/data/gallery.sqlite");
db.prepare("INSERT INTO gallery_items(id,object_key,category,shot_at,created_at,updated_at,size) VALUES('test-image-123','" + key + "','lovely-pets','','','',?)").run(png.length);
db.close();
JS
cli() { bash "$script" "$@"; }
# A PTY exercises the real confirmation prompt without a production bypass flag.
confirm() { printf '%s\n' "$1" | script -qec "bash '$script' $2" /dev/null; }
reject() { if "$@"; then echo "Unexpected success: $*" >&2; exit 1; fi; }
cli backup --dry-run
test -z "$(ls -A mock)"
summary=data/.roco-r2-status.json
test ! -e "$summary"
cli backup
python3 -c 'import json,sys; data=json.load(open(sys.argv[1])); assert data["snapshots"] == 1 and data["latest"]' "$summary"
cli verify --full
cli list --json
first=$(basename mock/database/v2/*.sqlite)
mkdir -p mock/database
cp "mock/database/v2/$first" mock/database/gallery-2020-02-01T16-30-00Z.sqlite
cli verify 2020-02-02
cli restore latest --dry-run
cli status
python3 -c 'import json,sys; assert json.load(open(sys.argv[1]))["snapshots"] == 1' "$summary"
reject cli status --publish --dry-run
cli status --publish
python3 -c 'import json,sys; data=json.load(open(sys.argv[1])); assert data["snapshots"] == 2 and set(data) == {"latest","checkedAt","snapshots"}' "$summary"
reject cli restore latest </dev/null
reject flock "$LOCK_FILE" bash "$script" backup
cp "mock/database/v2/$first" saved
printf X >>"mock/database/v2/$first"
reject cli verify "$first"
cp saved "mock/database/v2/$first"
key='gallery/测试 [12].png'
mv "mock/images/$key" orphan
reject cli verify latest
mv orphan "mock/images/$key"
mv "data/images/$key" original
reject cli backup
cp -p original "data/images/$key"
# Replace bytes with a different valid PNG while retaining the logical key.
docker compose exec -T app node --input-type=module <<'JS'
import sharp from "sharp";
import { LocalGalleryBucket } from "./server/storage.js";
import { DatabaseSync } from "node:sqlite";
const png = await sharp({create:{width:8,height:8,channels:3,background:"blue"}}).png().toBuffer();
await new LocalGalleryBucket("/app/data/images").put("gallery/测试 [12].png", png, {httpMetadata:{contentType:"image/png"}});
const db = new DatabaseSync("/app/data/gallery.sqlite");
db.prepare("UPDATE gallery_items SET size=?").run(png.length);
db.close();
JS
cli backup
cmp original "mock/images/$key"
cli verify "$first" --full
cli verify latest --full
printf unused >mock/images/not-linked
cli cleanup --json | grep '"unreferenced": 1'
test -f mock/images/not-linked
# Keep an extra local file to distinguish the two datasets during rollback.
touch data/images/local-marker
confirm RESTORE "restore $first"
test ! -e data/images/local-marker
test -s 'data/images/gallery/测试 [12].thumbnail.webp'
test -s 'data/images/gallery/测试 [12].preview.webp'
test -s "data/images/$key.roco-meta.json"
confirm ROLLBACK rollback
test -e data/images/local-marker
# Simulate a process dying after the old files have been moved aside.
docker compose stop -t 5 app
old=.pre-r2-restore-2020-01-01T00-00-00Z-abc12345
mkdir "data/$old"
mv data/images data/gallery.sqlite* "data/$old/"
printf '{"phase":"installing","old":"%s","running":true}' "$old" >data/.roco-swap.json
mkdir data/images
confirm ROLLBACK rollback
test -e data/images/local-marker
# Force only the first post-swap start to fail. The recovery start must succeed.
mkdir bin
export REAL_DOCKER
REAL_DOCKER=$(command -v docker)
cat >bin/docker <<'SH'
#!/usr/bin/env bash
if [[ "$1 $2" == "compose up" && ! -e "$PROJECT_DIR/injected" ]]; then
  touch "$PROJECT_DIR/injected"
  exit 1
fi
exec "$REAL_DOCKER" "$@"
SH
chmod +x bin/docker
export PATH="$tmp/bin:$PATH"
reject confirm RESTORE "restore 2020-02-02"
test -f injected
test -e data/images/local-marker
test ! -f data/.roco-swap.json
test "$(docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q app)")" = healthy
echo "Roco CLI integration passed"
