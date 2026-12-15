import { request } from "../../shared/api.js";
import { formatDisplayTime } from "./context.js";

function size(bytes) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${Number(bytes.toFixed(2))} ${units[i]}`;
}

function uptime(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return "不足 1 分钟";
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

function card(title, badge, value, detail, warning = false) {
  const section = document.createElement("section");
  section.className = warning ? "status-card warning" : "status-card";
  const heading = document.createElement("h3");
  const tag = document.createElement("span");
  tag.textContent = badge;
  heading.append(title, tag);
  const metric = document.createElement("strong");
  metric.textContent = value;
  const note = document.createElement("p");
  note.textContent = detail;
  section.append(heading, metric, note);
  return section;
}

function storageCard(storage) {
  if (!storage) return card("图片文件", "盘点失败", "无法读取文件", "请检查图片目录和应用日志。", true);
  const { originals, thumbnails, previews } = storage.missing;
  const missing = originals + thumbnails + previews;
  return card("图片文件", missing ? "文件缺失" : "文件齐全",
    `${storage.images.toLocaleString()} 张 · ${size(storage.bytes)}`,
    missing ? `缺少原图 ${originals}、缩略图 ${thumbnails}、预览图 ${previews}`
      : `最近盘点 ${formatDisplayTime(storage.scannedAt)}`, Boolean(missing));
}

function diskCard(disk) {
  if (!disk?.totalBytes) return card("图片所在磁盘", "未知", "容量不可用", "暂时无法读取磁盘空间。", true);
  const used = disk.totalBytes - disk.freeBytes;
  const ratio = used / disk.totalBytes;
  const section = card("图片所在磁盘", ratio >= 0.9 ? "空间紧张" : "本地存储",
    `可用 ${size(disk.freeBytes)}`, `总计 ${size(disk.totalBytes)} · 已用及保留 ${(ratio * 100).toFixed(1)}%`, ratio >= 0.9);
  const bar = document.createElement("progress");
  bar.setAttribute("aria-label", "已用及保留空间");
  bar.value = ratio;
  section.append(bar);
  return section;
}

function backupCard(backup, time) {
  if (!backup) return card("R2 备份", "未同步", "暂无快照摘要", "可在服务器执行 ./roco.sh status --publish 同步。", true);
  const stale = !backup.latest || Date.parse(time) - Date.parse(backup.latest) > 7 * 86400_000;
  const label = !backup.latest ? "无快照" : stale ? "已超过 7 天" : `${backup.snapshots} 份快照`;
  return card("R2 最近快照", label, backup.latest ? formatDisplayTime(backup.latest) : "暂无快照",
    `摘要同步于 ${formatDisplayTime(backup.checkedAt)}`, stale);
}

function render(grid, data) {
  const { database, uploads, storage, disk, backup, time } = data;
  grid.replaceChildren(
    card("网站服务", "运行中", uptime(data.uptimeSeconds),
      `进程内存 ${size(data.rssBytes)} · 上传任务 ${uploads.active} / ${uploads.limit} · 转码上限 ${uploads.processing}`),
    card("SQLite 数据库", "可读取", size(database.bytes),
      `${database.categories} 个分组 · ${database.friends} 位好友 · ${database.comments} 条留言`),
    storageCard(storage), diskCard(disk), backupCard(backup, time),
  );
}

export function bindStatus() {
  const dialog = document.querySelector("#system-status");
  const grid = document.querySelector("#status-grid");
  const message = document.querySelector("#status-message");
  const button = document.querySelector("#refresh-status");
  async function update(refresh) {
    if (button.disabled) return;
    button.disabled = true;
    message.textContent = "正在读取系统状态并盘点图片…";
    try {
      const data = await request("/api/admin/status" + (refresh ? "?refresh=1" : ""), { cache: "no-store" });
      render(grid, data);
      message.textContent = `更新于 ${formatDisplayTime(data.time)}`;
    } catch (error) {
      grid.replaceChildren();
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }
  document.querySelector("#open-status").addEventListener("click", () => {
    dialog.showModal();
    void update(false);
  });
  button.addEventListener("click", () => void update(true));
}
