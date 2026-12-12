import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  renameSync,
  statSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { D1Database } from "../server/db.js";
import { ensureSchema } from "../functions/_lib/db.js";
import { galleryPage } from "../functions/_lib/gallery-page.js";
import { config } from "../server/config.js";

const argumentsList = process.argv.slice(2);
const force = argumentsList.includes("--force");
const inputArgument = argumentsList.find((argument) => argument !== "--force");

if (!inputArgument) {
  console.error("用法：node scripts/import-d1.js /path/to/d1-export.sql [--force]");
  process.exit(1);
}

const inputPath = resolve(process.cwd(), inputArgument);
if (!existsSync(inputPath) || !statSync(inputPath).isFile()) {
  throw new Error(`找不到 D1 导出文件：${inputPath}`);
}

mkdirSync(dirname(config.dbPath), { recursive: true });
if (existsSync(config.dbPath) && !force) {
  throw new Error(
    `目标数据库已存在：${config.dbPath}\n`
    + "请先备份；确认覆盖时在命令末尾添加 --force。",
  );
}

const sql = readFileSync(inputPath, "utf8");
const temporaryPath = `${config.dbPath}.import-${randomUUID()}`;
async function validateImport() {
  const staging = new D1Database(temporaryPath);
  const database = staging.raw;
  try {
    database.exec("PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = OFF;");
    database.exec(sql);
    if (database.isTransaction) throw new Error("导出文件包含未提交的事务");
    database.exec("PRAGMA foreign_keys = ON;");
    // Reject unrelated dumps before the application can create an empty gallery.
    if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'gallery_items'").get()) {
      throw new Error("导出文件缺少 gallery_items 表");
    }
    await ensureSchema(staging, { forceMigration: true });
    const uniqueKeys = database.prepare(`
      SELECT MIN(col.name) AS name FROM pragma_index_list('gallery_items') idx
      JOIN pragma_index_info(idx.name) col
      WHERE idx."unique" = 1 AND idx.partial = 0
      GROUP BY idx.name HAVING COUNT(*) = 1
    `).all().map(row => row.name);
    if (!uniqueKeys.includes("id") || !uniqueKeys.includes("object_key")) {
      throw new Error("gallery_items 缺少图片 ID 或文件路径的唯一约束");
    }
    if (database.prepare("PRAGMA integrity_check").all().some(row => row.integrity_check !== "ok")) {
      throw new Error("导入数据库完整性检查失败");
    }
    if (database.prepare("PRAGMA foreign_key_check").all().length) throw new Error("导入数据库关联检查失败");
    const params = new URLSearchParams("page=1");
    await galleryPage(staging, params);
    await galleryPage(staging, params, { admin: true });
    database.exec("PRAGMA journal_mode = DELETE;");
  } finally {
    staging.close();
  }
}

try {
  await validateImport();
  if (existsSync(config.dbPath)) {
    const backupPath = `${config.dbPath}.before-import-${Date.now()}`;
    const original = new DatabaseSync(config.dbPath);
    try {
      await backup(original, backupPath);
      const checkpoint = original.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      if (checkpoint.busy) throw new Error("数据库仍在使用，请停止应用后再导入");
    } finally {
      original.close();
    }
    console.log(`旧数据库已备份到：${backupPath}`);
  }
  renameSync(temporaryPath, config.dbPath);
} finally {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    rmSync(temporaryPath + suffix, { force: true });
  }
}

console.log(`D1 数据已导入：${config.dbPath}`);
console.log("下一步：把 R2 对象按原 object_key 目录结构复制到 STORAGE_ROOT。");
