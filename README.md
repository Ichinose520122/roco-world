# 一ノ瀬林檎的小洛克冒险之旅

这是一个适合单台 VPS 部署的私人图片图库，包含公开图库、管理后台、批量上传、分类、置顶、精选、标题图、好友登录和照片留言。

当前版本采用以下组件。

- Node.js 24
- SQLite
- VPS 本地图片存储
- 默认由 ichinose-blog 的 Caddy 提供 HTTPS，也可独立部署
- Docker Compose
- GitHub Actions + GitHub Container Registry（GHCR）
- Sharp 上传时生成 WebP 缩略图和预览图

## 系统状态

登录 `/admin/` 后打开“系统状态”，可查看应用进程运行时间、常驻内存、正在进行的上传任务、SQLite 数据库大小，以及分组、好友和留言数量。状态接口 `GET /api/admin/status` 沿用后台认证。公开健康检查仍使用 `/healthz`。

| 项目 | 统计方式与提示 |
| --- | --- |
| 图片文件 | 从图库索引核对原图、缩略图和预览图，分项统计缺失或空文件。容量按图片目录中的实际文件字节数合计，包含元数据及未被索引引用的文件。 |
| 图片所在磁盘 | 显示图片所在文件系统的总量与可用空间。可用空间不超过 10% 时提示空间紧张。 |
| R2 最近快照 | 显示最近一次同步的快照摘要及同步时间。最新快照超过 7 天时提醒，未同步时显示操作提示。 |

图片盘点仅在访问状态接口时执行，结果缓存 60 秒。点击“刷新状态”会重新盘点，同时读取本地备份摘要。上传或删除期间出现临时差异时，可在操作完成后刷新。文件盘点仅检查存在性与非零大小。缺少缩略图或预览图时可按[第五节](#五为已有图片生成缩略图和预览图)补齐，缺少原图时应先检查挂载和备份。

## 网站图标

在管理后台打开“网站设置”，点击“选择图片”，确认预览后保存。支持不超过 5 MB、2400 万像素的静态 PNG、JPEG 和 WebP 图片。拖动图片或使用方向键调整位置，通过滚轮或滑块缩放，按住 Shift 并使用方向键可微调一个像素。“重置取景”恢复居中。保存时按方框内的区域生成标签页和主屏幕图标。点击“恢复默认”并保存可切回内置头像。

自定义图标保存在 SQLite 的 `gallery_settings` 表中，随数据库一起备份和恢复。原始文件不会加入图库。已打开的页面刷新后即可读取新图标。

## 图片加载与清晰度

服务器保存原图后，通过后台队列生成两种 WebP 图片。三种版本的用途如下。

| 版本 | 用途 | 默认参数 |
| --- | --- | --- |
| 原图 | 下载、打开原图 | 保留上传文件，不重新压缩 |
| 缩略图 | 图库卡片、后台列表 | 最大宽度 1024px，WebP quality 82 |
| 预览图 | 标题图、灯箱大图 | 最大宽度 2048px，WebP quality 86 |

1024px 缩略图可以覆盖约 400～500 CSS 像素宽、2 倍设备像素比的现代手机和桌面屏幕，避免为了省几十 KB 而让高分屏看起来模糊。原始 4K 图片仍会保留。

图库按分类和搜索条件分页获取图片，首批加载 12 张，接近页面底部时仅追加新卡片。通过分享链接打开照片后，大图序号按所在分组计算，关闭大图后可以加载上一页或继续向下浏览。第一屏使用正常优先级，其余图片使用原生懒加载。后台每页显示 50 张图片，翻页时保留已选图片。好友会话接口不会阻塞图库渲染，照片和后台留言支持继续加载历史留言。

### 批量管理与去重

点击图片或勾选框可以多选，按住 Shift 点击另一张可连续选择本页范围。“全选筛选结果”可跨页选择，单次最多 1000 张。更改搜索、分组或状态会清空选择。删除所选图片时会同时删除文件和关联留言，确认前请核对其他页的已选数量。

上传时按原图文件的 SHA-256 摘要查重。内容完全相同的图片只保留一份，原有分组、时间和留言保持不变。文件名中解析出的截图时间相同、内容不同的图片均会保存并显示提示。重新压缩或修改元数据后的文件可能有不同的摘要。

在状态筛选中选择“查找重复图片”，可为历史原图分批补算摘要。首次扫描时间取决于图片数量和磁盘速度。重复组按全库计算，优先建议保留固定标题图、留言较多或更早入库的图片。“选择可清理副本”会跳过建议保留项，以及带有留言、置顶或精选标记的图片。核对后点击“删除所选”并确认。在重复筛选下批量删除时，每组会保留至少一张。

### 2 核 2 GB 与 8 核 8 GB 服务器

图片处理默认自动读取容器可用的 CPU 与内存，不填写环境变量即可使用以下档位：

| 服务器 | 同时处理图片 | Sharp 每图片线程 | Sharp 内存缓存 |
| --- | ---: | ---: | ---: |
| 2C2G（或 CPU 不超过 2 核、内存不超过 3 GB） | 1 | 2 | 32 MB |
| 8C8G 等较大服务器 | 2 | 4 | 128 MB |

缩略图和预览图在每个图片任务内顺序生成，因此 2C2G 不会因为一张图同时运行两条 Sharp 流水线而额外超额占用 CPU。8C8G EPYC 足够使用。

如需手动覆盖，可在 `.env` 填写：

```dotenv
UPLOAD_CONCURRENCY=4
IMAGE_PROCESS_CONCURRENCY=2
IMAGE_PROCESS_THREADS=4
IMAGE_PROCESS_CACHE_MB=128
IMAGE_MAX_PIXELS=40000000
```

管理后台从服务器读取以下限制。修改 `.env` 后执行 `docker compose up -d --force-recreate app` 并刷新后台，可在“系统状态”核对上传与转码上限。

- `UPLOAD_CONCURRENCY` 控制同时接收的文件数量，范围为 1 到 8。留空时小型服务器默认 3，其他服务器默认 5。为控制请求体内存，大文件批次的并发数还受转码并发数限制。后台每 32 个文件检查一次，单个文件加上 64 KiB 表单预留空间超过 2 MiB 时，该批按较低上限上传。
- `IMAGE_PROCESS_CONCURRENCY` 控制同时转码的图片数量，范围为 1 到 8。压缩后的文件大小无法反映解码内存占用，2C2G 服务器建议保留默认值 1。

文件传输与转码独立进行。服务器完成鉴权、格式检查、原图写入与 SQLite 登记后返回“已接收”。尚未传完时请保留浏览器页面。传输结束后可关闭页面或上传下一批，服务重启后会继续处理未完成的任务。缩略图和预览图生成后，照片才会出现在公开图库列表。

上传面板提供逐张进度、传输速度、耗时、预计剩余传输时间、重复和失败明细。遇到临时网络错误或服务繁忙时，后台复用请求 ID 自动重试，最多四次。上传失败可单独重试。转码失败的原图仍保留在服务器，可在“转码失败”筛选中检查，并使用“重试全部转码失败项”重新处理。

## 数据位置和安全边界

默认配置使用两个图库卷。独立启用 Caddy 时另外使用两个证书和配置卷。

| 卷 | 容器路径 | 内容 |
| --- | --- | --- |
| `gallery_data` | `/app/data` | SQLite、原图、缩略图和预览图 |
| `gallery_backups` | `/app/backups` | 应用生成的备份 |
| `caddy_data` | `/data` | 独立部署时的 Caddy 证书和状态 |
| `caddy_config` | `/config` | 独立部署时的 Caddy 运行配置 |

图片路径默认是 `/app/data/images`，数据库默认是 `/app/data/gallery.sqlite`。

应用容器具有以下限制：

- 使用非 root 的 `node` 用户运行。
- 根文件系统只读。
- 仅 `/app/data`、`/app/backups` 和临时内存目录可写。
- 删除全部 Linux capabilities。
- 启用 `no-new-privileges`。
- Node 的 3000 端口只在 Compose 内部网络暴露，不直接映射到公网。
- `.dockerignore` 排除 `.env`、数据库、图片、备份、Git 历史和 `node_modules`，避免秘密或私人图片进入镜像层。

`gallery_backups` 虽然与主数据分卷，但仍位于同一台 VPS。请定期把备份复制到另一台机器或对象存储；同机备份无法抵御整盘损坏或 VPS 丢失。

## 一、准备服务器

建议使用 Debian 12/13 或 Ubuntu LTS，并安装 Docker Engine 与 Compose 插件。

先确认系统：

```bash
cat /etc/os-release
docker version
docker compose version
```

防火墙至少需要允许 SSH、HTTP、HTTPS 和 HTTP/3。以下只是示例；如果服务器还有 Xray 或其他服务，请先核对现有规则：

```bash
sudo ufw status numbered
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
```

确认域名的 A/AAAA 记录已经指向 VPS。若使用 Cloudflare，建议开启代理，并为 `/gallery/*` 创建缓存规则，然后通过浏览器检查图片响应的 `CF-Cache-Status`。

## 二、从自己的 GitHub 仓库构建镜像

### 1. Fork 或复制仓库

将仓库 Fork 到自己的 GitHub 账号，或者复制到新仓库：

```bash
git clone https://github.com/Ichinose520122/roco-world.git
cd roco-world
git remote rename origin upstream
git remote add origin https://github.com/你的用户名/你的仓库名.git
git push -u origin main
```

如果使用 Fork，直接在 GitHub 网页启用 Actions 即可。

### 2. GitHub Actions 权限

进入仓库：

```text
Settings → Actions → General → Workflow permissions
```

选择：

```text
Read and write permissions
```

工作流会执行：

1. `npm ci`
2. Node.js 测试
3. Docker Buildx 构建 linux/amd64 镜像
4. 推送到 `ghcr.io/<仓库所有者>/<仓库名>`

推送 `main` 后会生成：

```text
ghcr.io/你的用户名/你的仓库名:latest
ghcr.io/你的用户名/你的仓库名:sha-提交摘要
```

推送版本标签会生成对应标签：

```bash
git tag v1.0.0
git push origin v1.0.0
```

然后可以固定部署：

```text
ghcr.io/你的用户名/你的仓库名:v1.0.0
```

### 3. 设置 GHCR 可见性

在 GitHub 个人主页或组织页面进入：

```text
Packages → roco-world → Package settings → Change visibility
```

公开镜像可以直接拉取。私人镜像需要在 VPS 登录 GHCR。

创建只包含 `read:packages` 权限的 Personal Access Token，然后在 VPS 执行：

```bash
read -p 'GitHub 用户名: ' GHCR_USER
read -s -p 'GHCR Token: ' GHCR_TOKEN
echo
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin
unset GHCR_TOKEN
```

不要把 Token 写入 `.env`、Compose 文件或 shell 历史。

## 三、首次 Docker 部署

### 选择部署方式

两份 Compose 文件任选其一。两者保留相同的 `app` 服务名和图库数据卷。请在原项目目录操作，保留项目名和 `.env`。

| 文件 | 服务 | 适用场景 |
| --- | --- | --- |
| [compose.yaml](compose.yaml)（默认） | 仅图库 | 同机部署博客，由 [ichinose-blog](https://github.com/Ichinose520122/ichinose-blog/tree/main#vps-部署) 的 Caddy 统一处理 HTTPS |
| [compose.caddy.yaml](compose.caddy.yaml) | 图库和 Caddy | 图库独立部署，单独使用 TCP 80、443 和 UDP 443 |

默认模式下，图库与博客的 Caddy、其他可信网站共用 `ichinose-proxy`。图库的网络别名为 `roco-world`，代理目标为 `roco-world:3000`。同一网络中的容器可以互相访问，请将数据库等内部服务留在私有网络。博客的启动脚本会创建共享网络，也可以先在主机执行以下命令。

```bash
docker network inspect ichinose-proxy >/dev/null 2>&1 || docker network create ichinose-proxy
```

在博客目录的 `.env` 中设置 `ROCO_DOMAIN=roco.example.com`，按需设置 `ROCO_MAX_REQUEST_SIZE=32MB`。已由博客代理、仍使用旧专用网络的部署，请按[合并图库网络](https://github.com/Ichinose520122/ichinose-blog/blob/main/README.md#合并图库网络)更新两个项目。若图库仍在运行自己的 Caddy，更新配置文件不会自动停止原有 Caddy。先备份并按[博客迁移步骤](https://github.com/Ichinose520122/ichinose-blog/blob/main/README.md#从图库自带的-caddy-迁移)切换，避免两个代理同时占用端口。

若需保留原有独立部署，在图库 `.env` 中设置 `COMPOSE_FILE=compose.caddy.yaml`、`DOMAIN=roco.example.com` 和 `MAX_REQUEST_SIZE=32MB`，保留同目录的 `Caddyfile`。这样日常命令和备份工具都会使用带 Caddy 的配置。若显式传入 `-f`，请将下文的 `-f compose.yaml` 换为 `-f compose.caddy.yaml`。

### 1. 获取部署文件

```bash
git clone https://github.com/你的用户名/你的仓库名.git
cd 你的仓库名
cp -n .env.example .env
```

生成随机密码：

```bash
openssl rand -base64 36
openssl rand -base64 48
```

编辑 `.env`：

```dotenv
APP_IMAGE=ghcr.io/你的用户名/你的仓库名:latest

ADMIN_USERNAME=admin
ADMIN_PASSWORD=至少16位的随机密码
FRIEND_ID_SECRET=至少32位且长期不变的随机值

# 留空使用自动档位，依次为上传数、转码数、线程数与缓存大小
# 2C2G 自动为 3/1/2/32，8C8G 自动为 5/2/4/128
UPLOAD_CONCURRENCY=
IMAGE_PROCESS_CONCURRENCY=
IMAGE_PROCESS_THREADS=
IMAGE_PROCESS_CACHE_MB=
IMAGE_MAX_PIXELS=40000000
```

`FRIEND_ID_SECRET` 用于好友学号 HMAC，后续不要随意更换。更换后原有学号摘要将无法匹配。

限制 `.env` 权限：

```bash
chmod 600 .env
```

### 2. 检查配置

```bash
docker compose config --quiet
```

确认：

- `APP_IMAGE` 指向自己的 GHCR 仓库。
- 默认模式在博客中设置 `ROCO_DOMAIN`，独立模式在图库中设置 `DOMAIN`。
- 没有把 Node 3000 端口映射到公网。
- `gallery_data` 和 `gallery_backups` 都存在。

### 3. 拉取并启动

使用 GitHub 构建的镜像：

```bash
docker compose pull
docker compose up -d --no-build
```

检查状态：

```bash
docker compose ps
docker compose logs --tail=100 app
curl -fsS https://你的域名/healthz
```

访问：

- 首页：`https://你的域名/`
- 管理后台：`https://你的域名/admin/`
- 健康检查：`https://你的域名/healthz`

### 4. 在 VPS 本地构建

如果暂时不使用 GHCR：

```bash
docker compose build --pull app
docker compose up -d --no-build
```

`.dockerignore` 会阻止本地 `.env`、图片和 SQLite 进入构建上下文。

## 四、更新部署

先备份：

```bash
docker compose exec app npm run backup
```

使用 `latest` 更新：

```bash
docker compose pull app
docker compose up -d --no-build app
docker compose ps
docker compose logs --tail=100 app
curl -fsS https://你的域名/healthz
```

使用固定版本更新时，先修改 `.env`：

```dotenv
APP_IMAGE=ghcr.io/你的用户名/你的仓库名:v1.0.1
```

然后执行同样的 `pull` 和 `up` 命令。

如果只修改了本地代码并需要本地重建：

```bash
docker compose build --pull app
docker compose up -d --no-build --force-recreate app
```

## 五、为已有图片生成缩略图和预览图

新上传的图片会自动生成两个变体。升级前已经存在的图片执行一次：

```bash
docker compose exec app npm run images:backfill
```

先用少量图片测试：

```bash
docker compose exec app npm run images:backfill -- --limit=10
```

已有变体默认会跳过。需要重新生成全部变体时：

```bash
docker compose exec app npm run images:backfill -- --force
```

处理过程中可以继续浏览图库，但首次大批量处理建议选择访问量较低的时间。脚本逐张处理，并受服务器端图片任务并发限制保护。

检查接口：

```bash
curl -I 'https://你的域名/gallery/图片ID?variant=thumbnail'
curl -I 'https://你的域名/gallery/图片ID?variant=preview'
curl -I 'https://你的域名/gallery/图片ID'
```

成功生成的缩略图和预览图应返回：

```text
Content-Type: image/webp
Cache-Control: public, max-age=31536000, immutable
```

若旧图尚未生成变体，接口会临时回退原图，并只缓存 5 分钟。

## 六、备份与恢复

### R2 备份与状态同步

使用标准单数据卷部署时，按 [R2 备份与恢复说明](docs/R2.md) 在主机安装或更新 [deploy/roco.sh](deploy/roco.sh)。更新应用镜像不会替换主机脚本。已有快照可在 Compose 项目目录执行一次以下命令。

```bash
./roco.sh status --publish
```

`./roco.sh status` 默认为只读。`./roco.sh backup` 成功发布快照后自动同步摘要，日常备份无需增加步骤。后台仅从数据卷读取快照数、最新快照时间和摘要同步时间，无需访问 Docker 套接字或 rclone 凭据。摘要仅反映上次同步的结果，校验快照请执行 `./roco.sh verify`。执行 `./roco.sh restore` 可选择恢复点。

以下命令适用于本地备份。

### 创建备份

访问量低且后台没有执行上传/删除时，可以在线备份：

```bash
docker compose exec app npm run backup
docker compose exec app sh -c 'ls -lah /app/backups'
```

需要数据库与图片目录严格一致时，短暂停止应用并使用一次性容器：

```bash
docker compose stop app
docker compose run --rm app npm run backup
docker compose up -d app
```

原图落盘后会与转码任务一同登记到数据库。在线备份前请等待传输和后台转码结束，避免文件复制与写入、删除同时发生。正式恢复点建议使用停机备份。

备份内容包括：

- 一致性的 `gallery.sqlite`
- 原图、缩略图和预览图
- `backup.json`

备份不包含 `.env`。请单独加密保存 `.env`。

备份完成前会检查 SQLite 完整性、外键及每条图片记录对应的原图文件和大小。校验通过后才发布正式备份目录。失败目录保留 `.incomplete` 后缀，缺失或大小不符的原图列在 `missing-images.json` 中，脚本以非零状态退出。

将备份复制到宿主机：

```bash
mkdir -p ./exported-backups
docker compose cp app:/app/backups/备份时间目录 ./exported-backups/
```

再同步到异地：

```bash
rsync -a --info=progress2 ./exported-backups/ backup-user@backup-host:/srv/roco-backups/
```

### 恢复

只停止图库应用，保留反向代理。

```bash
docker compose stop app
```

将备份复制回数据卷：

```bash
docker compose cp ./exported-backups/备份时间/gallery.sqlite app:/app/data/gallery.sqlite
docker compose cp ./exported-backups/备份时间/images/. app:/app/data/images/
docker compose up -d app
docker compose logs --tail=100 app
```

恢复前应再备份当前状态。不要运行：

```text
docker compose down -v
docker volume prune
docker system prune --volumes
```

这些命令可能删除图库数据卷和证书卷。

## 七、重建图库索引但保留好友

适用于准备重新上传全部图片、但希望保留好友账号和登录状态的情况。

脚本会：

- 删除 `gallery_items` 图片索引。
- 删除依赖旧图片 ID 的照片留言。
- 清除图库快照和手动标题图 ID。
- 保留好友账号、好友会话、登录限制记录、分类和其他站点设置。
- 不删除任何图片文件。

先备份：

```bash
docker compose exec app npm run backup
```

停止应用，使用一次性容器预览影响：

```bash
docker compose stop app
docker compose run --rm app npm run gallery:reset-index
```

确认输出中的数量后才执行：

```bash
docker compose run --rm app npm run gallery:reset-index -- --confirm
docker compose up -d
```

如果需要保留照片留言，不要重建图片索引；应保留数据库和图片 ID，只运行缩略图补全脚本。

## 八、使用新的独立图片卷

仓库提供 `compose.images-v2.example.yaml`。复制为本地 override：

```bash
cp compose.images-v2.example.yaml compose.images-v2.yaml
```

之后所有 Compose 命令使用两个文件：

```bash
docker compose -f compose.yaml -f compose.images-v2.yaml config
```

新卷会挂载到 `/app/images`，并把 `STORAGE_ROOT` 改为该目录。旧的 `/app/data/images` 不会被删除。

### 方案 A：保留现有索引、好友和留言，只迁移图片

```bash
docker compose stop app
docker compose -f compose.yaml -f compose.images-v2.yaml run --rm app \
  sh -c 'cp -a /app/data/images/. /app/images/'
docker compose -f compose.yaml -f compose.images-v2.yaml run --rm app \
  npm run images:backfill
docker compose -f compose.yaml -f compose.images-v2.yaml up -d
```

这条路径保留图片 ID，因此也能保留照片留言。

### 方案 B：使用空的新图片卷并重新上传

```bash
docker compose stop app
docker compose -f compose.yaml -f compose.images-v2.yaml run --rm app \
  npm run gallery:reset-index
docker compose -f compose.yaml -f compose.images-v2.yaml run --rm app \
  npm run gallery:reset-index -- --confirm
docker compose -f compose.yaml -f compose.images-v2.yaml up -d
```

随后从管理后台重新上传。此方案保留好友，但旧照片留言会被删除。

不要在确认新卷完整前删除旧卷。查看卷：

```bash
docker volume ls
docker system df -v
```

## 九、从 D1 和 R2 迁移

迁移必须同时包含：

1. D1 导出的 SQL。
2. R2 的全部图片对象，并保留原始 `object_key` 目录结构。

导入数据库：

```bash
docker compose stop app
docker compose run --rm \
  -v "$PWD/d1-export.sql:/tmp/d1-export.sql:ro" \
  app npm run import:d1 -- /tmp/d1-export.sql
```

复制 R2 对象到 `STORAGE_ROOT` 后生成变体：

```bash
docker compose run --rm app npm run images:backfill
docker compose up -d
```

导入脚本在临时数据库中执行表结构升级、唯一约束检查、完整性检查、外键检查，并试读公开图库和管理图库。检查失败时保留原数据库。使用 `--force` 覆盖已有数据库时，脚本会在替换前创建 `.before-import-时间戳` 备份。数据库检查不涵盖 R2 图片文件。

首次升级会将可唯一匹配的历史分组名称和别名转换为分组 ID，已存储的 ID 优先。无法匹配或存在歧义的照片保留原记录，仅在后台图库中显示。通过后台的“未分组”筛选项可选中这些照片并批量移入目标分组。

详细旧版迁移背景参见 `docs/MIGRATION.md`。执行覆盖导入前必须备份。

## 十、直接运行与开发测试

公开图库和管理后台使用原生 ES 模块，无需前端构建步骤。修改模块时应一并发布入口与其依赖的文件。

| 位置 | 职责 |
| --- | --- |
| [public/app.js](public/app.js) 和 [public/modules/](public/modules/) | 公开图库入口、分页筛选、卡片、大图浏览、好友及留言 |
| [public/admin/admin.js](public/admin/admin.js) 和 [public/admin/modules/](public/admin/modules/) | 后台入口、图片编辑、分组、网站设置、好友、留言及系统状态 |
| [public/shared/api.js](public/shared/api.js) | 统一处理 JSON 请求及错误响应 |
| [server/storage.js](server/storage.js) | 应用与变体补齐脚本共用图片存储接口。当前 `STORAGE_DRIVER` 仅支持默认值 `local`，文件位置由 `STORAGE_ROOT` 指定。 |
| [server/status.js](server/status.js) | 汇总数据库、图片盘点、磁盘和备份摘要 |

本地开发需要 Node.js 24。首次启动前按第三节设置 `.env` 中的管理员密码与好友密钥。已有配置时保留原文件。

```bash
npm ci
cp -n .env.example .env
npm run check
npm start
```

生产环境如果不使用 Docker，可以参考：

- `deploy/roco-gallery.service`
- `deploy/Caddyfile`
- `deploy/nginx.conf`

systemd 示例已经启用 `NoNewPrivileges`、`ProtectHome`、`ProtectSystem=strict` 和仅允许写入数据目录。安装 Sharp 后必须先执行 `npm ci --omit=dev`。

## 十一、常用排查命令

```bash
# 容器状态
docker compose ps

# 应用日志
docker compose logs -f --tail=200 app

# Caddy 日志（默认模式在博客目录执行，独立模式在图库目录执行）
docker compose logs -f --tail=200 caddy

# 检查 Compose 配置
docker compose config --quiet

# 健康检查
curl -fsS https://你的域名/healthz

# 图片缓存头
curl -I 'https://你的域名/gallery/图片ID?variant=thumbnail'

# 数据卷占用
docker system df -v

# 容器内数据目录
docker compose exec app sh -c 'du -sh /app/data /app/backups'

# 当前图片处理配置
docker compose exec app sh -c 'env | grep ^IMAGE_ | sort'
```

如果图片仍然偶发慢，请在浏览器开发者工具的 Network 面板检查：

- 图片是否请求 `?variant=thumbnail`。
- 第一屏图片 Priority 是否为 High/Medium 或 Auto，而不是全部 Low。
- `Transferred` 是否来自 memory cache/disk cache。
- `Waiting (TTFB)` 与 `Content Download` 哪一段耗时。
- 使用 Cloudflare 时 `CF-Cache-Status` 是否为 `HIT`。
- 图片是否在 `/api/friend/session` 完成前已经开始请求。

## 十二、重要注意事项

- 不要提交 `.env`。
- 不要公开 Node 3000 端口。
- 不要更换 `FRIEND_ID_SECRET`，除非准备重新录入好友学号。
- 不要让多台应用服务器通过网络共享盘同时写同一个 SQLite。
- 不要运行带 `-v` 的 `docker compose down`，除非确认要永久删除数据。
- GitHub Actions 构建的默认镜像名是 `ghcr.io/<所有者>/<仓库名>`，必须与 `.env` 的 `APP_IMAGE` 一致。
- 同机备份不等于异地备份。


## 好友留言与后台认证

填写游戏 ID（原游戏名称字段）和学号即可建立留言身份，无需提前加入好友名单。
新身份可以正常留言，但显示“待认证”；管理员在“好友管理”中勾选“已认证”并保存后，身份及其历史留言显示“已认证”。取消勾选可撤销认证，停用账号仍会禁止登录和留言。

更新后首次启动会自动增加认证字段，原有好友保留为已认证，已有登录会话、照片及留言不变。后台直接添加的好友也视为已认证。
同一学号继续对应同一身份，重复登录复用账号；ID 不匹配或账号已停用时拒绝登录。已有游戏 ID 输入错误学号时只会提示不匹配，不会再创建同名待认证身份。修改学号后，后台会校验数据库中的保存结果，并清除旧会话；留空或填写规范化后相同的学号不会清除会话。学号仍仅保存 HMAC，必须保留原有 `FRIEND_ID_SECRET`。
