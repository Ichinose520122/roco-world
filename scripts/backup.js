import { cpSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { config } from "../server/config.js";

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

if (!existsSync(config.dbPath)) {
  throw new Error(`数据库不存在：${config.dbPath}`);
}

const completeDestination = resolve(config.backupDir, timestamp());
const destination = `${completeDestination}.incomplete`;
mkdirSync(destination, { recursive: true });

const sourceDatabase = new DatabaseSync(config.dbPath);
try {
  await backup(sourceDatabase, resolve(destination, "gallery.sqlite"));
} finally {
  sourceDatabase.close();
}

if (existsSync(config.storageRoot)) {
  cpSync(config.storageRoot, resolve(destination, "images"), {
    recursive: true,
    force: false,
    errorOnExist: true,
  });
}

const copiedDatabase = new DatabaseSync(resolve(destination, "gallery.sqlite"), { readOnly: true });
try {
  const integrity = copiedDatabase.prepare("PRAGMA integrity_check").all();
  if (integrity.some((row) => row.integrity_check !== "ok")) throw new Error("备份数据库完整性检查失败");
  if (copiedDatabase.prepare("PRAGMA foreign_key_check").all().length) throw new Error("备份数据库关联检查失败");
  const imageRoot = resolve(destination, "images");
  const missing = copiedDatabase.prepare("SELECT id, object_key, size FROM gallery_items").all().filter((row) => {
    const imagePath = resolve(imageRoot, row.object_key);
    if (!imagePath.startsWith(`${imageRoot}${sep}`) || !existsSync(imagePath)) return true;
    const stat = statSync(imagePath);
    return !stat.isFile() || (row.size > 0 && stat.size !== row.size);
  });
  if (missing.length) {
    writeFileSync(resolve(destination, "missing-images.json"), JSON.stringify(missing, null, 2));
    throw new Error(`备份缺少或损坏 ${missing.length} 张原图，详情见 ${destination}/missing-images.json`);
  }
} finally {
  copiedDatabase.close();
}

writeFileSync(resolve(destination, "backup.json"), JSON.stringify({
  createdAt: new Date().toISOString(),
  database: "gallery.sqlite",
  images: "images/",
  note: "不包含 .env，请单独安全备份密钥。",
}, null, 2));

renameSync(destination, completeDestination);
console.log(`备份完成：${completeDestination}`);
