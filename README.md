# Tiny Moments

一个部署在 Cloudflare 上的极简个人动态网站：单管理员发布 Markdown 文字和照片（每篇最多 12 张），访客无需登录即可浏览。没有注册、评论、点赞、关注、草稿或定时发布——严格按 [PRD V1.2](docs/PRD-v1.2.md) 实现（V1.0/V1.1 保留在 [docs/PRD.md](docs/PRD.md) 与 [docs/PRD-v1.1.md](docs/PRD-v1.1.md) 备查）。

**技术栈（PRD V1.2 正式标准）：** Hono + Hono JSX/SSR + Tailwind CSS 4 + daisyUI + 原生 JavaScript + EasyMDE（仅后台编辑页）+ PhotoSwipe（仅前台灯箱）+ 浏览器端 Canvas 图片压缩（thumb/display 双版本，零新增依赖）+ Cloudflare Workers / Workers Assets + D1 + R2。不引入 React/Vue/Next.js，不依赖运行时 CDN 与网络字体：Tailwind/daisyUI 在构建期编译，EasyMDE/PhotoSwipe 在构建期打包，产物输出到 `public/dist/`（不提交仓库）并由 Workers Assets 分发。

## 一键部署（推荐）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lyleOuO/tiny-moments)

点击按钮后，Cloudflare 会：

1. 把仓库克隆到你的 GitHub 账号；
2. 引导你确认 Worker 名称、D1 数据库名、R2 Bucket 名；
3. 提示你填写 `ADMIN_PASSWORD`（管理员登录密码，存为 Workers Secret）；
4. 自动开通 D1 与 R2 并绑定到 Worker（`wrangler.jsonc` 中的绑定不写账号相关的资源 ID，依赖 Cloudflare 的自动资源开通）；
5. 构建并部署。Workers Builds 请将**构建命令**配置为 `npm run build`、**部署命令**配置为 `npm run deploy`（含再次构建、D1 迁移 `wrangler d1 migrations apply DB --remote` 与 `wrangler deploy`），确保 `public/dist/` 静态资源在部署前生成——构建产物不提交仓库，只靠构建命令生成。

部署完成后打开分配的 `*.workers.dev` 地址，访问 `/login` 用你设置的密码登录，即可在手机上发布第一篇动态。

## 手动部署

前置：Node.js ≥ 20、一个 Cloudflare 账号。

```bash
npm install
npx wrangler login

# 1) 设置管理员密码 Secret（不要写进代码或提交到仓库）
npx wrangler secret put ADMIN_PASSWORD

# 2) 一条命令完成：开通/绑定 D1+R2、执行迁移、部署
npm run deploy
```

`npm run deploy` 等价于 `npm run build && npm run db:migrate:remote && wrangler deploy`（先构建前端静态资源到 `public/dist/`，再迁移与部署）。只构建前端可用 `npm run build`（或分开的 `npm run build:css` / `npm run build:js`）。首次部署时 Wrangler（≥ 4.45）会根据 `wrangler.jsonc` 自动创建 `tiny-moments-db`（D1）和 `tiny-moments-media`（R2），并可能把资源 ID 写回 `wrangler.jsonc`——这是正常现象，ID 不是秘密，可以提交。

如果自动开通不可用（旧版 Wrangler / 账号限制），手动创建后把 ID 填回 `wrangler.jsonc`：

```bash
npx wrangler d1 create tiny-moments-db      # 把返回的 database_id 填入 d1_databases
npx wrangler r2 bucket create tiny-moments-media
npm run deploy
```

### Secrets 与配置清单

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `ADMIN_PASSWORD` | Workers Secret | 是 | 唯一管理员的登录密码。D1 中不保存明文密码；会话令牌也只存哈希。 |
| `SESSION_TTL_DAYS` | `wrangler.jsonc` vars | 否 | 登录会话有效期（天），默认 `30`。 |
| `MAX_IMAGE_MB` | `wrangler.jsonc` vars | 否 | 单张原始图片上限（MB，浏览器压缩前校验），默认 `20`。 |
| `MAX_DISPLAY_MB` | `wrangler.jsonc` vars | 否 | 处理后 display 版本上限（MB，服务端校验），默认 `12`。 |
| `MAX_THUMB_MB` | `wrangler.jsonc` vars | 否 | 处理后 thumb 版本上限（MB，服务端校验），默认 `4`。 |

不需要会话签名密钥：会话使用 256 位随机令牌，D1 只保存其 SHA-256 哈希，退出登录即删除对应会话行。

修改管理员密码：重新执行 `npx wrangler secret put ADMIN_PASSWORD` 后，已有会话仍然有效；如需强制所有设备下线，清空 `admin_sessions` 表即可（见下方备份/维护命令）。

## 本地开发

```bash
npm install
cp .dev.vars.example .dev.vars   # 把里面的密码改成本地测试密码（.dev.vars 已被 .gitignore 排除）
npm run db:migrate:local         # 初始化本地 D1（模拟）
npm run build                    # 构建前端资源到 public/dist/（dev/deploy 也会自动先构建）
npm run dev                      # 先构建，再 wrangler dev，本地模拟 D1 + R2
npm test                         # 单元测试（Markdown XSS、图片类型校验、游标、会话令牌）
npm run typecheck
```

本地地址默认 `http://localhost:8787`。注意写入 API 有 CSRF 来源校验，手工用 curl 测试时需带同源 `Origin` 头，例如 `-H "Origin: http://localhost:8787"`。

## 功能与安全要点

- **公开只读：** 首页单列动态时间线（约 640px、倒序、游标分页加载更多、图片懒加载、空状态）、`/post/:id` 详情（404、Open Graph、规范 URL）、按数量规则的图片网格（1/2/3/4/5–6/7–9/10–12 张）+ PhotoSwipe 灯箱（左右滑动/按钮切换、双指与双击缩放、下滑关闭、键盘、序号、关闭后焦点返回；灯箱尺寸优先读 D1 真实宽高，存量图前端读取兜底）。
- **单管理员：** `/login` 密码登录（只读 Secret）、HttpOnly + Secure + SameSite=Lax Cookie、D1 只存令牌哈希、退出失效、未登录访问后台跳转登录页、写入 API 返回 401、登录失败限流（同一 IP 15 分钟内失败 5 次锁定）、写入请求 CSRF/来源校验。
- **手机发布优先：** EasyMDE Markdown 编辑（精简文字工具栏、关闭 autosave 与自带图片上传、预览走服务端安全渲染 `/api/preview`）；相册多选（无 `capture`、最多 12 张）+ 拍照（`capture="environment"`）双入口合并列表、HEIC 按浏览器解码能力处理、选图后浏览器自动压缩（见下）、上传前预览、移除、拖拽 + ↑/↓ 排序、逐张压缩/上传分阶段进度/失败/重试、防重复提交、发布失败保留编辑内容、发布按钮底部固定并避开安全区。
- **图片压缩与双版本存储（PRD V1.2 第 10 章，MVP）：** 选图后浏览器用原生 Canvas 自动压缩：display 最长边 ≤1920px WebP 质量 82% + thumb 最长边 480px WebP 质量 75%（不支持 WebP 编码时回退 JPEG 85%/80%），小图不放大，保留方向与透明背景，Canvas 重绘清除 EXIF/GPS；原始图片上限 20 MB、像素上限单边 12000px/总 6000 万，动画图只取首帧并提示。R2 只存 `moments/YYYY/MM/{image_id}/thumb.webp|display.webp` 两版，**不保存原图**；D1 保存双版本路径、格式、宽高与大小。首页加载 thumb（`loading="lazy"` + `srcset`/`sizes`），详情与 PhotoSwipe 用 display。
- **一致性：** 双版本直接写入最终路径并登记 `pending_uploads`，发布时只写 D1 关联不移动对象；任一步失败都不发布引用缺失图片的动态，未引用暂存 24 小时后由每日 Cron 清理。删除动态/编辑移除图片时清理双对象（先删引用、后删对象并做引用检查防误删），R2 删除失败写入 `cleanup_tasks` 由 Cron 重试（退避 + 次数上限），Cron 另做孤立对象巡检（24 小时宽限期，不碰已发布图片）。
- **存储统计：** 后台首页展示动态/图片总数与 thumb/display/存量/总占用（按 D1 元数据汇总），接口 `GET /api/admin/storage-stats` 仅管理员可访问。
- **Markdown 安全：** 受限渲染器只生成白名单标签，原始 HTML 一律转义为文本，链接协议仅允许 `http/https/mailto` 与站内相对路径，`javascript:` 等危险协议降级为纯文本，Markdown 图片仅允许引用本站 `/media/:id`。
- **图片校验：** 服务端对双版本分别校验 magic bytes、声明 MIME/扩展名一致性，并解析 WebP/JPEG/PNG 头部宽高（不全量解码、不引入 Sharp）：display 最长边 ≤1920px、thumb ≤480px、比例一致、大小上限，拒绝 SVG/可执行/非图片；任一版本失败整图失败并清理已写入对象。Worker 代理访问（`/media/:id/thumb`、`/media/:id/display`，旧 `/media/:id` 兼容），长期缓存 + ETag，浏览器永不接触 R2 凭证。
- **明确不做（PRD 第 19 节）：** 注册、多用户、关注、点赞、评论、转发、私信、通知、草稿、定时发布、标签分类推荐、全文搜索、复杂统计（基础存储统计除外）、第三方登录、富文本、第三方图床、原图保存/下载、服务端多尺寸衍生、动画保留。

### 数据表

PRD 四张核心表 `posts` / `media` / `admin_sessions` / `site_settings`，外加三张为满足 PRD 安全与一致性要求（非新产品功能）的支撑表：`login_attempts`（登录限流）、`pending_uploads`（上传暂存与孤立文件补偿）、`cleanup_tasks`（R2 删除失败重试）。迁移文件：`migrations/0001_init.sql`、`migrations/0002_media_dual_version.sql`（V1.2：`media`/`pending_uploads` 新增双版本可空列，**只加列不改存量行与存量 R2 对象**；存量单版本图片回退旧 `r2_key` 正常展示/编辑/删除，可选浏览器端再压缩回填、非强制）。

### API（PRD 第 11 节）

统一返回 `{ ok: true, data }` / `{ ok: false, error: { code, message } }`。

| 路径 | 方法 | 权限 | 用途 |
| --- | --- | --- | --- |
| `/api/auth/login` | POST | 公开（限流） | 管理员登录 |
| `/api/auth/logout` | POST | 管理员 | 退出登录 |
| `/api/auth/me` | GET | 管理员 | 检查会话 |
| `/api/posts` | GET | 公开 | 动态列表（`?cursor=&limit=` 游标分页） |
| `/api/posts` | POST | 管理员 | 创建并立即发布（`media: [{type:"pending", id}]`） |
| `/api/posts/:id` | GET | 公开 | 动态详情 |
| `/api/posts/:id` | PUT | 管理员 | 编辑（`media` 混合 `existing`/`pending` 并按数组顺序排序） |
| `/api/posts/:id` | DELETE | 管理员 | 删除动态并清理图片 |
| `/api/upload` | POST | 管理员 | 上传单张图片双版本（multipart `display`+`thumb`+宽高/格式元数据），服务端校验后登记暂存，返回 pending id 与双版本元数据 |
| `/api/admin/storage-stats` | GET | 管理员 | 基础存储统计（图片数量、thumb/display/存量/总占用、待清理任务数） |
| `/api/media/:id` | DELETE | 管理员 | 删除单张图片 |
| `/api/settings` | GET / PUT | 公开 / 管理员 | 网站名称与简介 |
| `/api/preview` | POST | 管理员 | 编辑器 Markdown 预览（与公开页同一渲染器） |
| `/api/cleanup` | POST | 管理员 | 手动触发过期会话/暂存/待清理任务处理 |

## 备份与恢复

D1 与 R2 必须成对备份，恢复时先恢复 D1 再核对 R2 对象（`media.thumb_key`/`display_key` 及存量 `r2_key` 与对象路径一一对应，备份须覆盖双版本）。

```bash
# 备份 D1（导出 SQL）
npx wrangler d1 export tiny-moments-db --remote --output backup-$(date +%F).sql

# 恢复 D1（导入到目标数据库；生产恢复前请先确认目标库）
npx wrangler d1 execute tiny-moments-db --remote --file backup-YYYY-MM-DD.sql

# 查看 R2 对象清单（核对孤立文件）
npx wrangler r2 object list tiny-moments-media --prefix moments/
```

R2 图片备份可用任意 S3 兼容工具（如 rclone）把 Bucket 同步到本地/其他存储；凭证在 Cloudflare 控制台 R2 → Manage API Tokens 创建，仅用于备份，不要写入仓库。恢复时把对象按原 key 同步回 Bucket 即可。

维护命令：

```bash
# 强制所有管理员会话失效
npx wrangler d1 execute tiny-moments-db --remote --command "DELETE FROM admin_sessions"
# 查看待清理的 R2 删除任务
npx wrangler d1 execute tiny-moments-db --remote --command "SELECT * FROM cleanup_tasks"
```

每日 Cron（`wrangler.jsonc` 的 `triggers.crons`）会自动清理过期会话、超过 24 小时的暂存上传（双对象），重试 `cleanup_tasks`，并巡检无引用的孤立对象（24 小时宽限期）。

## 验收清单（PRD 第 18 节）

- [ ] 访客无需登录可浏览首页，动态倒序、加载更多正常
- [ ] Markdown 渲染正确，粘贴 `<script>` / `javascript:` 链接不会执行
- [ ] 详情 URL 可直接打开与分享，删除后返回 404
- [ ] 手机相册可多选（≤12 张），预览/排序/移除/进度/重试正常；拍照入口可用，两者合并受 12 张上限约束
- [ ] PhotoSwipe 灯箱滑动/缩放/键盘/序号正常；EasyMDE 编辑与服务端预览正常，刷新不恢复未发布内容（无 autosave 草稿）
- [ ] 页面无运行时 CDN/网络字体请求；前台不加载 EasyMDE、后台不加载 PhotoSwipe；`/dist/*` 静态资源 200 且带长期缓存
- [ ] 未登录访问 `/admin` 跳转登录页，未登录调用写入 API 返回 401
- [ ] 登录、发布、编辑、删除（二次确认）、退出后会话失效
- [ ] 图片在 R2、元数据在 D1，删除动态后图片被清理
- [ ] （V1.2）大图选图后自动生成 thumb/display 双版本且不存原图，EXIF/GPS 已清除、方向正确；首页请求 thumb、详情/灯箱请求 display；后台存储统计与实际一致；存量图片迁移后正常展示
- [ ] `workers.dev` 地址可访问，`ADMIN_PASSWORD` Secret 已设置
- [ ] 已按上文做过一次 D1 导出备份

## 项目结构

```text
tiny-moments/
├── src/
│   ├── index.ts              # 入口：路由挂载、404/错误处理、Cron 清理
│   ├── types.ts              # Env 绑定与常量
│   ├── routes/
│   │   ├── pages.tsx         # 首页/详情/登录/后台/编辑器/图片代理（Hono JSX）
│   │   └── api.ts            # PRD 第 11 节 API + 上传/预览/清理
│   ├── components/           # Hono JSX 组件：layout / post-card / image-grid / admin-shell
│   ├── styles/app.css        # Tailwind CSS 4 入口：daisyUI 主题 + Markdown/编辑器样式
│   ├── client/               # 浏览器端入口（esbuild 按页打包）：app / lightbox / editor / admin / login + image-compress.ts 压缩模块
│   ├── generated/assets.ts   # 构建生成的哈希静态资源清单（勿手改）
│   ├── middleware/auth.ts    # 会话校验、CSRF/来源校验、Cookie
│   ├── services/store.ts     # 查询、分页、序列化、R2 清理补偿
│   └── lib/                  # 受限 Markdown 渲染、图片魔数校验、工具
├── scripts/build-assets.mjs  # Tailwind CLI + esbuild 构建到 public/dist/
├── public/
│   ├── _headers              # /dist/* 长期缓存（哈希文件名）
│   └── dist/                 # 构建产物，不提交仓库，Workers Assets 分发
├── migrations/                  # 0001_init.sql + 0002_media_dual_version.sql（双版本可空列）
├── tests/                    # vitest 单元测试
├── docs/
│   ├── PRD.md                # V1.0 原件（保留备查）
│   ├── PRD-v1.1.md           # V1.1（历史备查）
│   └── PRD-v1.2.md           # V1.2 正式标准
├── wrangler.jsonc            # Workers + Assets(public/) + D1 + R2 绑定
├── package.json
└── package-lock.json
```
