import { request } from "../../shared/api.js";

export async function runWithConcurrency(items, limit, worker) {
  let index = 0;
  const run = async () => {
    while (index < items.length) await worker(items[index++]);
  };
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, run));
}

function sendFile(form, update) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/admin/upload");
    xhr.responseType = "json";
    xhr.timeout = 180000;
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) update("sending", event.loaded / event.total);
    };
    xhr.upload.onload = () => update("processing", 1);
    xhr.onerror = xhr.ontimeout = () => reject(Object.assign(new Error("网络异常或上传超时"), { status: 0 }));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response?.ok) return resolve(xhr.response);
      const error = new Error(xhr.response?.error || `上传失败（HTTP ${xhr.status}）`);
      error.status = xhr.status;
      error.retryAfter = Number(xhr.getResponseHeader("Retry-After"));
      reject(error);
    };
    xhr.send(form);
  });
}

async function prepare(jobs, maxBytes, update, check) {
  await runWithConcurrency(jobs, 2, async job => {
    if (!job.file.size || job.file.size > maxBytes) {
      update(job, "failed", 0, "图片为空或超过上传大小限制");
      return;
    }
    update(job, "checking");
    if (!job.hash && globalThis.crypto?.subtle) {
      try {
        const digest = await crypto.subtle.digest("SHA-256", await job.file.arrayBuffer());
        job.hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      } catch {
        // A missing browser digest never disables server-side deduplication.
      }
    }
  });
  const hashes = [...new Set(jobs.map(job => job.hash).filter(Boolean))];
  if (!hashes.length) return new Map();
  try {
    const { matches } = await check("/api/admin/duplicates", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "check", hashes }),
    });
    return new Map(matches.map(item => [item.hash, item.id]));
  } catch {
    return new Map();
  }
}

export async function uploadBatch(jobs, limits, makeForm, update, {
  check = request, send = sendFile, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const saved = new Set();
  const size = 32;
  let pending = prepare(jobs.slice(0, size), limits.maxBytes, update, check);
  for (let start = 0; start < jobs.length; start += size) {
    const batch = jobs.slice(start, start + size);
    const matches = await pending;
    const next = jobs.slice(start + size, start + 2 * size);
    if (next.length) pending = prepare(next, limits.maxBytes, update, check);

    // Keep the first file's metadata for identical originals, even if a later
    // copy would have been quicker to send. Try the next if the first fails.
    const groups = new Map();
    for (const job of batch) {
      if (job.stage === "failed") continue;
      if (matches.has(job.hash) && matches.get(job.hash) !== job.id) {
        update(job, "skipped", 0, "图库已有相同原图");
        continue;
      }
      update(job, "waiting");
      const key = job.hash || job;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(job);
    }

    const small = [...groups.values()].every(([job]) => job.file.size + 65536 <= limits.smallRequestBytes);
    const limit = small ? limits.concurrency : Math.min(limits.concurrency, limits.processing);
    await runWithConcurrency([...groups.values()], limit, async group => {
      for (const job of group) {
        if (saved.has(job.hash)) {
          update(job, "skipped", 0, "本批已有相同原图");
          continue;
        }
        try {
          const form = makeForm(job);
          for (let attempt = 0; ; attempt++) {
            update(job, "sending");
            try {
              const result = await send(form, (stage, fraction) => update(job, stage, fraction));
              if (job.hash) saved.add(job.hash);
              if (result.duplicate) update(job, "skipped", 1, "图库已有相同原图");
              else update(job, result.processing ? "accepted" : "done", 1, result.timeConflict ? "同一时间的不同图片，已保留" : "");
              break;
            } catch (error) {
              if (attempt >= 4 || ![0, 429, 502, 503, 504].includes(error.status)) throw error;
              const seconds = Math.min(30, Math.max(error.retryAfter || 0, 2 ** attempt));
              update(job, "retry", 0, `${seconds} 秒后重试（${attempt + 1}/4）`);
              await sleep(seconds * 1000 + Math.random() * 300);
            }
          }
        } catch (error) {
          update(job, "failed", job.fraction, error.message);
        }
      }
    });
  }
}
