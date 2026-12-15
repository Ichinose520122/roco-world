import { createReadStream, mkdirSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, statfs, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, resolve, sep } from "node:path";
import { Readable } from "node:stream";

function ignoreMissing(error) {
  if (error?.code !== "ENOENT") throw error;
}

async function writeAtomic(path, value) {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, value, { flag: "wx" });
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(ignoreMissing);
    throw error;
  }
}

// Gallery storage contract: put/get/delete for content, head for metadata only,
// list for a bounded inventory, capacity for disk accounting, health for probes.
export function createGalleryStorage({ storageDriver = "local", storageRoot }) {
  if (storageDriver !== "local") throw new Error("STORAGE_DRIVER 目前仅支持 local");
  return new LocalGalleryBucket(storageRoot);
}

export class LocalGalleryBucket {
  constructor(root) {
    this.driver = "local";
    this.root = resolve(root);
    mkdirSync(this.root, { recursive: true });
  }

  pathFor(key) {
    const normalized = String(key || "").replace(/\\/g, "/");
    const parts = normalized.split("/").filter(Boolean);
    if (
      !normalized
      || normalized.startsWith("/")
      || parts.some((part) => part === "." || part === "..")
    ) {
      throw new Error("图片对象路径无效");
    }
    const path = resolve(this.root, ...parts);
    if (path !== this.root && !path.startsWith(`${this.root}${sep}`)) {
      throw new Error("图片对象路径越界");
    }
    return path;
  }

  metadataPath(path) {
    return `${path}.roco-meta.json`;
  }

  async put(key, value, options = {}) {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
    await writeAtomic(path, buffer);

    const metadata = {
      contentType: String(options.httpMetadata?.contentType || "application/octet-stream"),
      customMetadata: options.customMetadata || {},
      etag: `"${options.sha256 || createHash("sha256").update(buffer).digest("hex")}"`,
      updatedAt: new Date().toISOString(),
    };
    await writeAtomic(this.metadataPath(path), JSON.stringify(metadata, null, 2));
  }

  async head(key) {
    const info = await stat(this.pathFor(key)).catch(ignoreMissing);
    return info?.isFile() ? { size: info.size, mtime: info.mtime } : null;
  }

  async get(key) {
    const info = await this.head(key);
    if (!info) return null;
    const path = this.pathFor(key);
    let metadata = {};
    try {
      metadata = JSON.parse(await readFile(this.metadataPath(path), "utf8"));
    } catch {
      metadata = {};
    }
    const etag = metadata.etag
      || `W/"${info.size.toString(16)}-${info.mtime.getTime().toString(16)}"`;
    const contentType = String(metadata.contentType || "");

    // Conditional requests can return 304 without opening the image.
    let body;
    return {
      get body() {
        return body ??= Readable.toWeb(createReadStream(path));
      },
      size: info.size,
      etag,
      httpEtag: etag,
      writeHttpMetadata(headers) {
        if (contentType) headers.set("Content-Type", contentType);
        headers.set("Content-Length", String(info.size));
        headers.set("Last-Modified", info.mtime.toUTCString());
      },
    };
  }

  async delete(key) {
    const path = this.pathFor(key);
    await unlink(path).catch(ignoreMissing);
    await unlink(this.metadataPath(path)).catch(ignoreMissing);
  }

  async capacity() {
    const fs = await statfs(this.root);
    return { totalBytes: fs.blocks * fs.bsize, freeBytes: fs.bavail * fs.bsize };
  }

  // Include sidecars and unreferenced files in usage. Skip symbolic links.
  async *list() {
    const dirs = [""];
    while (dirs.length) {
      const prefix = dirs.pop();
      const entries = await readdir(resolve(this.root, prefix), { withFileTypes: true });
      for (let i = 0; i < entries.length; i += 16) {
        const batch = await Promise.all(entries.slice(i, i + 16).map(async entry => {
          const key = prefix + entry.name;
          if (entry.isDirectory()) dirs.push(key + "/");
          if (!entry.isFile()) return null;
          const info = await this.head(key);
          return info && { key, size: info.size };
        }));
        for (const file of batch) if (file) yield file;
      }
    }
  }

  health() {
    mkdirSync(this.root, { recursive: true });
    return statSync(this.root).isDirectory();
  }
}
