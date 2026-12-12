#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "${PROJECT_DIR:-/opt/roco-world}"
case "${0##*/}" in
  backup-to-r2.sh) set -- backup "$@" ;;
  restore-from-r2.sh) set -- restore "${@:-latest}" ;;
esac

# A separate file descriptor leaves stdin available for menus and confirmation.
exec python3 -IB /dev/fd/3 "$@" 3<<'PY'
import argparse
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from uuid import uuid4

REMOTE = os.getenv("R2_REMOTE", "r2:roco-world").rstrip("/")
LOCK = Path(os.getenv("LOCK_FILE", "/run/roco-world-backup.lock"))
STAMP = "%Y-%m-%dT%H-%M-%SZ"
LOCAL = dt.timezone(dt.timedelta(hours=8))
SNAP = re.compile(r"gallery-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ)\.sqlite")
DB = "gallery.sqlite"
PARTS = ["images", DB, DB + "-wal", DB + "-shm", DB + "-journal"]
META = ".roco-meta.json"
CHUNK = 1024 * 1024
TABLES = ("gallery_items", "gallery_categories", "gallery_friends", "photo_comments")
TRANSFERS = ["--transfers", os.getenv("RCLONE_TRANSFERS", "16"),
             "--checkers", os.getenv("RCLONE_CHECKERS", "16"), "--retries", "4"]


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*cmd):
    return subprocess.run(cmd, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          text=True, encoding="utf-8").stdout.strip()


def compose(*args):
    return run("docker", "compose", *args)


def rc(*args):
    flags = []
    if opt.quiet or opt.json:
        flags = ["--log-level", "ERROR"]
    elif args[0] in ("copy", "check"):
        flags = ["--stats", "30s", "--stats-one-line", "--stats-log-level", "NOTICE"]
    return run("rclone", *args, *flags)


def log(message):
    if not opt.quiet:
        print(message, file=sys.stderr, flush=True)


def report(**values):
    if opt.json:
        print(json.dumps(values, ensure_ascii=False))
    elif not opt.quiet:
        labels = {"plan": "备份预演", "backup": "备份完成", "upload": "待上传文件",
                  "upload_bytes": "待上传字节", "uploaded": "已上传图片及元数据", "snapshot": "目标快照",
                  "verified": "完整试恢复通过", "files": "文件数", "bytes": "字节数", "running": "运行中",
                  "format": "格式版本", "free_mib": "剩余空间 MiB", "rollback": "回滚副本",
                  "image": "运行镜像", "restored": "恢复完成", "interrupted": "有未完成切换",
                  "snapshots": "快照数", "latest": "最新快照", "regenerated": "补齐变体数",
                  "rebuild": "待补变体数", "check": "校验范围", "unreferenced": "未引用文件数",
                  "retained_snapshots": "已检查快照数", "deleted": "删除数"}
        for key, value in values.items():
            if key == "counts":
                print("  ".join(f"{label} {value[t]}" for label, t in
                                zip(("照片", "分组", "好友", "留言"), TABLES)))
            elif isinstance(value, bool):
                print(labels.get(key, key), "是" if value else "否")
            else:
                print(labels.get(key, key), value)


def digest(path):
    sha, md5 = hashlib.sha256(), hashlib.md5(usedforsecurity=False)
    with path.open("rb") as stream:
        while block := stream.read(CHUNK):
            sha.update(block)
            md5.update(block)
    return {"size": path.stat().st_size, "sha256": sha.hexdigest(), "md5": md5.hexdigest()}


def space(directory, needed):
    free = shutil.disk_usage(directory).free
    require(free >= needed + 256 * CHUNK, f"磁盘空间不足，需 {needed // CHUNK} MiB 和 256 MiB 余量")


def app_info(create=False):
    cid = compose("ps", "-aq", "app")
    if not cid and create:
        compose("create", "--no-build", "app")
        cid = compose("ps", "-aq", "app")
    require(cid and "\n" not in cid, "需要唯一的 Compose app 容器")
    info = json.loads(run("docker", "inspect", cid))[0]
    env = dict(s.split("=", 1) for s in info["Config"]["Env"] if "=" in s)
    mounts = {m["Destination"]: m["Source"] for m in info["Mounts"]}
    require("/app/data" in mounts and not any(p.startswith("/app/data/") for p in mounts)
            and env.get("DB_PATH") == "/app/data/gallery.sqlite"
            and env.get("STORAGE_ROOT") == "/app/data/images", "数据路径或卷布局不符合项目配置")
    root = Path(mounts["/app/data"]).resolve(strict=True)
    require(root.is_dir() and root != Path("/") and not any((root / n).is_symlink() for n in PARTS),
            "数据目录无效或存在符号链接")
    if not (root / ".roco-swap.json").exists():
        require(info["State"]["Status"] in ("running", "exited", "created"), "容器正在切换状态")
    return root, info["Image"], info["State"]["Running"]


def validate_key(key):
    require(isinstance(key, str) and key and not any(c in key for c in "\r\n\0\\")
            and all(p not in ("", ".", "..") for p in key.split("/")), "快照中的图片路径无效")
    return key


def database(path, check=True):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        if check:
            require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
                    and not db.execute("PRAGMA foreign_key_check").fetchone(), "数据库完整性检查失败")
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        counts = {t: db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] if t in tables else 0 for t in TABLES}
        db.execute("SELECT id, category, shot_at, created_at, updated_at FROM gallery_items LIMIT 0")
        originals = {validate_key(key): size for key, size in db.execute("SELECT object_key,size FROM gallery_items")}
        require(len(originals) == counts["gallery_items"], "数据库存在重复原图路径")
        version = db.execute("SELECT value FROM gallery_settings WHERE key='runtime_schema_version'").fetchone() if "gallery_settings" in tables else None
    files = dict(originals)
    for key in originals:
        prefix = key[:key.rfind(".")] if key.rfind(".") > key.rfind("/") else key
        for suffix in (".thumbnail.webp", ".preview.webp"):
            name = prefix + suffix
            require(name not in files, "图片和变体路径重复")
            files[name] = 0
    return counts, originals, files, version[0] if version else "legacy"


def inventory():
    if "images/" not in rc("lsf", REMOTE, "--dirs-only").splitlines():
        return {}
    objects = json.loads(rc("lsjson", REMOTE + "/images", "-R", "--files-only", "--fast-list",
                            "--no-modtime", "--no-mimetype", "--hash"))
    return {o["Path"]: (o["Size"], o.get("Hashes", {}).get("md5", "")) for o in objects}


def catalog():
    # New DBs have a separate namespace. Only the final manifest publishes a v2 backup.
    folders = rc("lsf", REMOTE, "--dirs-only").splitlines()
    result = {}
    if "database/" in folders:
        for name in rc("lsf", REMOTE + "/database", "--files-only", "--max-depth", "1").splitlines():
            if SNAP.fullmatch(name):
                result[name] = False
    if "manifests/" in folders:
        for name in rc("lsf", REMOTE + "/manifests", "--files-only", "--max-depth", "1").splitlines():
            dbname = name.removesuffix(".json") + ".sqlite"
            if name.endswith(".json") and SNAP.fullmatch(dbname):
                require(dbname not in result, "快照时间冲突")
                result[dbname] = True
    return dict(sorted(result.items(), reverse=True))


def snapshot_time(name):
    return dt.datetime.strptime(SNAP.fullmatch(name)[1], STAMP).replace(tzinfo=dt.timezone.utc)


def localtime(name):
    return snapshot_time(name).astimezone(LOCAL).strftime("%Y-%m-%d %H:%M:%S")


def choose(names, target):
    require(names, "没有可用快照")
    if target == "latest":
        return names[0]
    if target in names:
        return target
    if target:
        names = [n for n in names if localtime(n)[:10] == target]
        require(names, "没有匹配的快照，请使用北京时间日期或完整快照名")
        if len(names) == 1:
            return names[0]
    for i, name in enumerate(names, 1):
        print(f"{i:3}  {localtime(name)}  {name}", file=sys.stderr)
    index = int(input("选择快照编号，0 取消 > "))
    if index == 0:
        sys.exit(0)
    require(1 <= index <= len(names), "无效编号")
    return names[index - 1]


def manifest_path(name):
    return REMOTE + "/manifests/" + name.removesuffix(".sqlite") + ".json"


def db_path(name, modern):
    return REMOTE + ("/database/v2/" if modern else "/database/") + name


def matches(remote_entry, record):
    size, md5 = remote_entry
    return size == record["size"] and md5 and md5 == record["md5"]


def publish(local, remote):
    rc("copyto", local, remote, "--immutable", "--checksum", "--retries", "4")
    # Read back the small database/manifest even when R2 reports a matching size.
    downloaded = local.with_suffix(".download")
    rc("copyto", remote, downloaded, "--retries", "4")
    require(digest(downloaded) == digest(local), "上传后回读校验失败")
    downloaded.unlink()


def publish_status(root, snapshots):
    latest = max(snapshots, default=None)
    summary = {"checkedAt": dt.datetime.now(dt.timezone.utc).isoformat(), "snapshots": len(snapshots),
               "latest": snapshot_time(latest).isoformat() if latest else None}
    with tempfile.TemporaryDirectory(dir=root, prefix=".roco-status-") as tmp:
        path = Path(tmp) / "status.json"
        path.write_text(json.dumps(summary), encoding="utf-8")
        path.chmod(0o644)
        path.replace(root / ".roco-r2-status.json")


def status():
    root, image, running = app_info()
    if (root / ".roco-swap.json").exists():
        return report(interrupted=True, running=running, rollback="请执行 ./roco.sh rollback")
    snapshots = catalog()
    if opt.publish:
        publish_status(root, snapshots)
    return report(running=running, image=image, counts=database(root / DB, False)[0],
                  free_mib=shutil.disk_usage(root).free // CHUNK, snapshots=len(snapshots),
                  latest=next(iter(snapshots), None), interrupted=(root / ".roco-swap.json").exists(),
                  rollback=sorted(p.name for p in root.glob(".pre-r2-restore-*") if (p / DB).exists()))


def backup():
    root, image, running = app_info()
    require(not (root / ".roco-swap.json").exists(), "上次切换未完成，请先执行 rollback")
    name = "gallery-" + dt.datetime.now(dt.timezone.utc).strftime(STAMP) + ".sqlite"
    snapshots = catalog()
    require(name not in snapshots, "该时间点已有快照")
    with tempfile.TemporaryDirectory(dir=root, prefix=".roco-backup-") as tmp:
        stage = Path(tmp)
        dbfile = stage / DB
        live = root / DB
        space(root, live.stat().st_size * 3)
        log("在线创建 SQLite 快照，固定该时刻的图片文件…")
        uri = live.as_uri() + "?mode=ro"
        if not running and not (root / (DB + "-wal")).exists():
            uri += "&immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as src, closing(sqlite3.connect(dbfile)) as dst:
            src.backup(dst, pages=256)
            dst.execute("PRAGMA journal_mode=DELETE").fetchone()
        counts, originals, files, version = database(dbfile)
        pinned = stage / "pinned"
        # LocalGalleryBucket replaces image bytes with rename. Pin those inodes, but
        # copy metadata because the application writes the small JSON files in place.
        for key, size in files.items():
            source = root / "images" / key
            require(source.resolve() == source, "图片目录存在符号链接")
            if not source.is_file():
                require(key not in originals, f"原图缺失，停止发布快照 {key}")
                continue
            dest = pinned / key
            dest.parent.mkdir(parents=True, exist_ok=True)
            os.link(source, dest)
            require(dest.is_file() and dest.stat().st_size > 0 and (not size or dest.stat().st_size == size),
                    f"原图大小异常 {key}")
            meta = Path(str(source) + META)
            if meta.is_file() and not meta.is_symlink():
                shutil.copyfile(meta, str(dest) + META)

        remote = inventory()
        upload = stage / "upload"
        manifest = {"format": 2, "database": name, "image": image, "schema": version,
                    "counts": counts, "db": digest(dbfile), "files": {}}
        changed = {}
        for path in pinned.rglob("*"):
            if not path.is_file():
                continue
            key = path.relative_to(pinned).as_posix()
            record = digest(path)
            obj = key
            if obj in remote and not matches(remote[obj], record):
                # Never overwrite an object referenced by any previous snapshot.
                obj = ".roco-v2/" + record["sha256"]
                record["object"] = obj
            if obj in remote:
                require(matches(remote[obj], record), "已有远端对象无法核对，请先执行 verify --full")
            elif obj not in changed:
                target = upload / obj
                target.parent.mkdir(parents=True, exist_ok=True)
                os.link(path, target)
                changed[obj] = record
            manifest["files"][key] = record
        if opt.dry_run:
            return report(plan=name, counts=counts, files=len(manifest["files"]), upload=len(changed),
                          upload_bytes=sum(item["size"] for item in changed.values()))
        if changed:
            log(f"上传新增对象 {len(changed)} 个，不覆盖旧文件…")
            rc("copy", upload, REMOTE + "/images", "--immutable", "--checksum", "--no-traverse", *TRANSFERS)
            rc("check", upload, REMOTE + "/images", "--one-way", "--download", "--no-traverse", *TRANSFERS)
        publish(dbfile, db_path(name, True))
        index = stage / "manifest.json"
        index.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        publish(index, manifest_path(name))
        snapshots[name] = True
        try:
            publish_status(root, snapshots)
        except (OSError, ValueError) as exc:
            print(f"R2 备份已完成，后台摘要更新失败：{exc}", file=sys.stderr)
        report(backup=name, counts=counts, files=len(manifest["files"]), uploaded=len(changed))


def read_snapshot(name, modern, work):
    meta = json.loads(rc("cat", manifest_path(name))) if modern else {}
    path = work / DB
    rc("copyto", db_path(name, modern), path, "--retries", "4")
    if modern:
        require(meta["format"] == 2 and meta["database"] == name and meta["db"] == digest(path),
                "数据库与清单不一致")
    counts, originals, expected, _ = database(path)
    allowed = set(expected) | {key + META for key in expected}
    if modern:
        records = meta["files"]
        require(meta["counts"] == counts and set(originals) <= records.keys() <= allowed,
                "快照清单与图库记录不匹配")
    else:
        records = {key: {} for key in allowed}
    return counts, originals, expected, records


def plan_download(remote, originals, expected, records, modern):
    plan = {}
    for key, record in records.items():
        obj = record.get("object", key)
        require(obj == key or (re.fullmatch(r"\.roco-v2/[a-f0-9]{64}", obj)
                and obj.endswith(record["sha256"])), "无效的快照文件映射")
        if obj not in remote:
            require(key not in originals, f"R2 缺少原图 {key}")
            continue
        size, md5 = remote[obj]
        require(size > 0 and (not originals.get(key) or size == originals[key]), f"文件大小异常 {key}")
        if modern:
            require(size == record["size"] and (not md5 or md5 == record["md5"]), f"对象校验失败 {key}")
        plan[key] = obj
    missing = set(expected) - set(plan)
    for key in missing:
        plan.pop(key + META, None)
    return plan, len(missing)


def download(work, plan, records, modern):
    images = work / "images"
    images.mkdir()
    targets = work / "objects.txt"
    targets.write_text("".join(k + "\n" for k in sorted(set(plan.values()))), encoding="utf-8")
    if plan:
        rc("copy", REMOTE + "/images", images, "--files-from-raw", targets, "--fast-list", *TRANSFERS)
    targets.unlink()
    for key, obj in plan.items():
        path = images / key
        if key != obj:
            path.parent.mkdir(parents=True, exist_ok=True)
            os.link(images / obj, path)
        require(path.is_file(), f"未下载所需文件 {key}")
        if modern:
            require(digest(path)["sha256"] == records[key]["sha256"], f"图片内容不匹配 {key}")
    for obj in set(plan.values()) - set(plan):
        (images / obj).unlink()


def prepare(work, image, rebuild):
    # Run the installed image against only the staged copy, never the live volume.
    uid, gid = map(int, run("docker", "run", "--rm", "--network", "none", "--entrypoint", "node",
                             image, "-e", "console.log(process.getuid(),process.getgid())").split())
    for path in [work, *work.rglob("*")]:
        require(not path.is_symlink(), "临时目录出现符号链接")
        os.chown(path, uid, gid)
    cmd = ["docker", "run", "--rm", "--network", "none", "--read-only", "--tmpfs", "/tmp:mode=1777",
           "-v", f"{work}:/app/data", "--entrypoint", "node", image]
    if rebuild:
        log("正在从原图补齐缺失的缩略图和预览图…")
        run(*cmd, "scripts/generate-image-variants.js")
    run(*cmd, "--input-type=module", "-e", """
import {D1Database} from './server/db.js';
import {ensureSchema} from './functions/_lib/db.js';
import {galleryPage} from './functions/_lib/gallery-page.js';
const db = new D1Database('/app/data/gallery.sqlite');
await ensureSchema(db);
for (const admin of [true,false]) await galleryPage(db,new URLSearchParams('page=1'),{admin});
db.close();
""")
    counts, _, files, _ = database(work / DB)
    for key, size in files.items():
        path = work / "images" / key
        require(path.is_file() and path.stat().st_size > 0 and (not size or path.stat().st_size == size),
                f"临时图库缺失文件或大小异常 {key}")
    return counts

def journal(root, state):
    marker = root / ".roco-swap.json"
    pending = root / (".roco-swap-" + uuid4().hex + ".next")
    with pending.open("x", encoding="utf-8") as stream:
        json.dump(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    pending.replace(marker)


def move_parts(source, target):
    for name in PARTS:
        path = source / name
        if path.exists():
            require(not (target / name).exists(), "目标已存在，保留现场，请检查切换记录")
            path.rename(target / name)


def start_if_needed(state):
    if state["running"]:
        compose("up", "-d", "--no-build", "--pull", "never", "--no-deps", "--no-recreate", "--wait", "--wait-timeout", "90", "app")


def recover(root):
    marker = root / ".roco-swap.json"
    state = json.loads(marker.read_text())
    require(re.fullmatch(r"\.pre-r2-restore-[0-9TZ:-]+-[a-f0-9]{8}", state["old"]), "回滚目录无效")
    old = root / state["old"]
    require(old.is_dir() and not old.is_symlink(), "未找到切换前数据")
    compose("stop", "-t", "30", "app")
    if state["phase"] == "installing":
        failed = root / state["old"].replace(".pre-", ".failed-")
        failed.mkdir(exist_ok=True)
        require(not failed.is_symlink(), "回滚目标无效")
        move_parts(root, failed)
        state["phase"] = "saving"
        journal(root, state)
    move_parts(old, root)
    start_if_needed(state)
    marker.unlink()
    log("已恢复切换前的数据和服务状态。")


def swap(root, work, running):
    old = root / (".pre-r2-restore-" + dt.datetime.now(dt.timezone.utc).strftime(STAMP) + "-" + uuid4().hex[:8])
    old.mkdir()
    state = {"phase": "saving", "old": old.name, "running": running}
    marker = root / ".roco-swap.json"
    journal(root, state)
    try:
        if running:
            compose("stop", "-t", "30", "app")
        move_parts(root, old)
        state["phase"] = "installing"
        journal(root, state)
        move_parts(work, root)
        start_if_needed(state)
        marker.unlink()
    except BaseException:
        log("切换未完成，正在恢复原始数据…")
        if marker.exists():
            recover(root)
        raise
    return old.name


def confirm(word):
    require(sys.stdin.isatty(), "需要在交互式终端确认，请通过 SSH 登录后执行")
    if input(f"输入 {word} 确认切换，其他输入取消 > ").strip() != word:
        sys.exit("已取消，当前数据未改变")


def restore_or_verify():
    verify = opt.action == "verify"
    root, image, running = app_info(create=not verify and not opt.dry_run)
    marker = root / ".roco-swap.json"
    if not verify and marker.exists():
        require(opt.action == "rollback", "上次切换未完成，请先执行 rollback")
        if opt.dry_run:
            return report(interrupted=json.loads(marker.read_text()))
        confirm("ROLLBACK")
        return recover(root)
    if not verify and not opt.dry_run:
        require(sys.stdin.isatty(), "恢复数据需要交互式终端，预览请加 --dry-run")
    space(root, 0)
    with tempfile.TemporaryDirectory(dir=root, prefix=".roco-restore-") as tmp:
        work = Path(tmp)
        if opt.action == "rollback":
            candidates = sorted((p for p in root.glob(".pre-r2-restore-*") if not p.is_symlink()
                                 and (p / DB).is_file() and (p / "images").is_dir()), reverse=True)
            require(candidates, "没有可用的本地回滚副本")
            source = candidates[0]
            if opt.target and opt.target != "latest":
                source = next((p for p in candidates if p.name == opt.target), None)
                require(source, "指定的回滚副本不存在")
            name = source.name
            require(not any(p.is_symlink() for p in source.rglob("*")), "回滚目录包含链接")
            size = sum(p.stat().st_size for p in source.rglob("*") if p.is_file())
            if opt.dry_run:
                return report(rollback=name, bytes=size)
            space(root, size)
            for part in PARTS:
                path = source / part
                if path.is_dir():
                    shutil.copytree(path, work / part)
                elif path.exists():
                    shutil.copy2(path, work / part)
            missing = True
        else:
            snapshots = catalog()
            name = choose(list(snapshots), opt.target or ("latest" if verify else None))
            modern = snapshots[name]
            log(f"正在核对 {name}（北京时间 {localtime(name)}）…")
            counts, originals, expected, records = read_snapshot(name, modern, work)
            remote = inventory()
            plan, missing = plan_download(remote, originals, expected, records, modern)
            size = sum(remote[obj][0] for obj in plan.values())
            if opt.dry_run or (verify and not opt.full):
                return report(snapshot=name, format=2 if modern else 1, counts=counts, files=len(plan),
                              bytes=size, rebuild=missing, check="database + object inventory")
            space(root, size + missing * 256 * 1024)
            log(f"按清单下载 {len(plan)} 个对象（{size // CHUNK} MiB）…")
            download(work, plan, records, modern)
        counts = prepare(work, image, missing)
        if verify:
            return report(verified=name, counts=counts, files=len(plan), regenerated=missing, check="full")
        try:
            current = database(root / DB, False)[0] if (root / DB).exists() else {}
        except (OSError, sqlite3.Error, RuntimeError):
            current = "当前库无法读取，切换时仍会保留原副本"
        print(f"目标快照 {name}\n当前记录 {current}\n目标记录 {counts}", file=sys.stderr)
        confirm("ROLLBACK" if opt.action == "rollback" else "RESTORE")
        require(app_info() == (root, image, running), "容器状态已改变，请重试")
        old = swap(root, work, running)
        report(restored=name, rollback=old, running=running)


def cleanup():
    # Read-only by design: old snapshots may share objects with newer ones.
    snapshots = catalog()
    require(snapshots, "没有已知快照，无法判断引用关系")
    objects = inventory()
    unused = set(objects)
    for name, modern in snapshots.items():
        with tempfile.TemporaryDirectory(prefix="roco-audit-") as tmp:
            _, originals, expected, records = read_snapshot(name, modern, Path(tmp))
            plan, _ = plan_download(objects, originals, expected, records, modern)
            unused.difference_update(plan.values())
    report(retained_snapshots=len(snapshots), unreferenced=len(unused),
           bytes=sum(objects[obj][0] for obj in unused), deleted=0)


def main():
    commands = {"backup": "立即备份", "restore": "恢复历史备份", "list": "查看历史快照",
                "verify": "检查备份", "rollback": "回滚到本地副本", "cleanup": "统计未引用文件（只读）",
                "status": "查看运行状态"}
    parser = argparse.ArgumentParser(prog="roco.sh", description="洛克图库 · R2 备份与恢复")
    parser.add_argument("action", nargs="?", choices=[*commands, "menu", "help"], default="menu")
    parser.add_argument("target", nargs="?", help="latest、北京时间 YYYY-MM-DD、快照全名或本地回滚目录名")
    parser.add_argument("--publish", action="store_true", help="将 status 的快照摘要同步到管理后台")
    parser.add_argument("--full", action="store_true", help="verify 下载并在隔离容器试读")
    parser.add_argument("--dry-run", action="store_true", help="预览备份、恢复或回滚，不上传或切换")
    parser.add_argument("--no-color", action="store_true", help="关闭 Docker 和 rclone 彩色输出")
    parser.add_argument("--quiet", action="store_true", help="仅显示错误")
    parser.add_argument("--json", action="store_true", help="输出 JSON 结果")
    global opt
    opt = parser.parse_args()
    if opt.no_color or opt.json or opt.quiet:
        os.environ.update(NO_COLOR="1", COMPOSE_ANSI="never")
    if opt.action == "help":
        parser.print_help()
        for cmd, label in commands.items():
            print(f"  {cmd:<10}  {label}")
        return
    if opt.action == "menu":
        if not sys.stdin.isatty():
            return parser.print_help()
        print("洛克图库 · R2 备份与恢复")
        for i, label in enumerate(commands.values(), 1):
            print(f"  {i}. {label}")
        n = int(input("选择操作，0 退出 > "))
        if n == 0:
            return
        require(1 <= n <= len(commands), "无效编号")
        opt.action = list(commands)[n - 1]
    require(REMOTE and REMOTE != "/" and not REMOTE.startswith("-"), "远端配置无效")
    if opt.publish and (opt.action != "status" or opt.dry_run):
        parser.error("--publish 只适用于 status，不能与 --dry-run 同用")
    if opt.full and (opt.action != "verify" or opt.dry_run):
        parser.error("--full 只适用于 verify，不能与 --dry-run 同用")
    if opt.target and opt.action not in ("restore", "verify", "rollback"):
        parser.error("此命令不接受目标参数")
    if opt.action == "list":
        return report(**{name: localtime(name) + ("  v2" if modern else "  legacy")
                         for name, modern in catalog().items()})
    if opt.action == "status" and not opt.publish:
        return status()
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    with LOCK.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("已有图库任务正在运行，请稍后重试")
        if opt.action == "status":
            return status()
        if opt.action == "backup":
            backup()
        elif opt.action == "cleanup":
            cleanup()
        else:
            restore_or_verify()


def interrupted(*_):
    raise KeyboardInterrupt


try:
    for sig in (signal.SIGINT, signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, interrupted)
    main()
except (KeyboardInterrupt, EOFError):
    sys.exit("操作中断")
except (OSError, RuntimeError, ValueError, KeyError, TypeError, sqlite3.Error, subprocess.CalledProcessError) as exc:
    sys.exit(f"图库任务失败：{exc}")
PY
