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
const database = new DatabaseSync(temporaryPath);
try {
  database.exec(sql);
  // Older exports acquire the remaining tables through the application's migrations.
  database.prepare("SELECT id, object_key, category, shot_at FROM gallery_items LIMIT 1").get();
  if (database.prepare("PRAGMA integrity_check").all().some((row) => row.integrity_check !== "ok")) {
    throw new Error("导入数据库完整性检查失败");
  }
  if (database.prepare("PRAGMA foreign_key_check").all().length) throw new Error("导入数据库关联检查失败");
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = NORMAL;
  `);
} catch (error) {
  database.close();
  rmSync(temporaryPath, { force: true });
  rmSync(`${temporaryPath}-wal`, { force: true });
  rmSync(`${temporaryPath}-shm`, { force: true });
  throw error;
}
database.close();

try {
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
  rmSync(temporaryPath, { force: true });
}

console.log(`D1 数据已导入：${config.dbPath}`);
console.log("下一步：把 R2 对象按原 object_key 目录结构复制到 STORAGE_ROOT。");
