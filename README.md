# Tiny Moments

一个部署在 Cloudflare 上的极简个人动态网站：单管理员发布 Markdown 文字和照片（每篇最多 12 张），访客无需登录即可浏览。没有注册、评论、点赞、关注、草稿或定时发布——严格按 [PRD V1.0](docs/PRD.md) 实现。

**技术栈：** Hono + Cloudflare Workers + D1 + R2，原生 HTML/CSS/JS 服务端渲染，不引入 React/Vue/Next.js。

## 一键部署（推荐）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lyleOuO/tiny-moments)

点击按钮后，Cloudflare 会：

1. 把仓库克隆到你的 GitHub 账号；
2. 引导你确认 Worker 名称、D1 数据库名、R2 Bucket 名；
3. 提示你填写 `ADMIN_PASSWORD`（管理员登录密码，存为 Workers Secret）；
4. 自动开通 D1 与 R2 并绑定到 Worker（`wrangler.jsonc` 中的绑定不写账号相关的资源 ID，依赖 Cloudflare 的自动资源开通）；
5. 运行 `package.json` 的 `deploy` 脚本：先执行 D1 迁移（`wrangler d1 migrations apply DB --remote`，按绑定名引用），再 `wrangler deploy`。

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

`npm run deploy` 等价于 `npm run db:migrate:remote && wrangler deploy`。首次部署时 Wrangler（≥ 4.45）会根据 `wrangler.jsonc` 自动创建 `tiny-moments-db`（D1）和 `tiny-moments-media`（R2），并可能把资源 ID 写回 `wrangler.jsonc`——这是正常现象，ID 不是秘密，可以提交。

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
| `MAX_IMAGE_MB` | `wrangler.jsonc` vars | 否 | 单张图片大小上限（MB），默认 `10`。 |

不需要会话签名密钥：会话使用 256 位随机令牌，D1 只保存其 SHA-256 哈希，退出登录即删除对应会话行。

修改管理员密码：重新执行 `npx wrangler secret put ADMIN_PASSWORD` 后，已有会话仍然有效；如需强制所有设备下线，清空 `admin_sessions` 表即可（见下方备份/维护命令）。

## 本地开发

```bash
npm install
cp .dev.vars.example .dev.vars   # 把里面的密码改成本地测试密码（.dev.vars 已被 .gitignore 排除）
npm run db:migrate:local         # 初始化本地 D1（模拟）
npm run dev                      # wrangler dev，本地模拟 D1 + R2
npm test                         # 单元测试（Markdown XSS、图片类型校验、游标、会话令牌）
npm run typecheck
```

本地地址默认 `http://localhost:8787`。注意写入 API 有 CSRF 来源校验，手工用 curl 测试时需带同源 `Origin` 头，例如 `-H "Origin: http://localhost:8787"`。

## 功能与安全要点

- **公开只读：** 首页时间线（倒序、游标分页加载更多、图片懒加载、空状态）、`/post/:id` 详情（404、Open Graph、规范 URL）、图片网格 + 大图浏览（上一张/下一张/关闭、键盘、滑动）。
- **单管理员：** `/login` 密码登录（只读 Secret）、HttpOnly + Secure + SameSite=Lax Cookie、D1 只存令牌哈希、退出失效、未登录访问后台跳转登录页、写入 API 返回 401、登录失败限流（同一 IP 15 分钟内失败 5 次锁定）、写入请求 CSRF/来源校验。
- **手机发布优先：** 相册多选（最多 12 张）、上传前预览、移除、↑/↓ 排序、逐张上传进度/失败/重试、防重复提交、发布失败保留编辑内容。
- **一致性：** 图片先上传到 R2 暂存路径并登记 `pending_uploads`，全部成功后才在发布时复制到 `moments/YYYY/MM/{post_id}/{image_id}.ext` 并写入 D1；任一步失败都不发布引用缺失图片的动态，暂存文件 24 小时后由每日 Cron 清理。删除动态/图片时若 R2 删除失败，会写入 `cleanup_tasks` 并由 Cron 或 `POST /api/cleanup` 重试。
- **Markdown 安全：** 受限渲染器只生成白名单标签，原始 HTML 一律转义为文本，链接协议仅允许 `http/https/mailto` 与站内相对路径，`javascript:` 等危险协议降级为纯文本，Markdown 图片仅允许引用本站 `/media/:id`。
- **图片校验：** 服务端校验大小、声明 MIME 与文件头真实类型（JPG/PNG/WebP）三者一致，随机文件名，Worker 代理访问（`/media/:id`），浏览器永不接触 R2 凭证。
- **明确不做（PRD 第 18 节）：** 注册、多用户、关注、点赞、评论、转发、私信、通知、草稿、定时发布、标签分类推荐、全文搜索、统计、第三方登录、富文本、第三方图床。

### 数据表

PRD 四张核心表 `posts` / `media` / `admin_sessions` / `site_settings`，外加三张为满足 PRD 安全与一致性要求（非新产品功能）的支撑表：`login_attempts`（登录限流）、`pending_uploads`（上传暂存与孤立文件补偿）、`cleanup_tasks`（R2 删除失败重试）。迁移文件：`migrations/0001_init.sql`。

### API（PRD 第 10 节）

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
| `/api/upload` | POST | 管理员 | 上传单张图片到暂存区，返回 pending id |
| `/api/media/:id` | DELETE | 管理员 | 删除单张图片 |
| `/api/settings` | GET / PUT | 公开 / 管理员 | 网站名称与简介 |
| `/api/preview` | POST | 管理员 | 编辑器 Markdown 预览（与公开页同一渲染器） |
| `/api/cleanup` | POST | 管理员 | 手动触发过期会话/暂存/待清理任务处理 |

## 备份与恢复

D1 与 R2 必须成对备份，恢复时先恢复 D1 再核对 R2 对象（`media.r2_key` 与对象路径一一对应）。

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

每日 Cron（`wrangler.jsonc` 的 `triggers.crons`）会自动清理过期会话、超过 24 小时的暂存上传，并重试 `cleanup_tasks`。

## 验收清单（PRD 第 17 节）

- [ ] 访客无需登录可浏览首页，动态倒序、加载更多正常
- [ ] Markdown 渲染正确，粘贴 `<script>` / `javascript:` 链接不会执行
- [ ] 详情 URL 可直接打开与分享，删除后返回 404
- [ ] 手机相册可多选（≤12 张），预览/排序/移除/进度/重试正常
- [ ] 未登录访问 `/admin` 跳转登录页，未登录调用写入 API 返回 401
- [ ] 登录、发布、编辑、删除（二次确认）、退出后会话失效
- [ ] 图片在 R2、元数据在 D1，删除动态后图片被清理
- [ ] `workers.dev` 地址可访问，`ADMIN_PASSWORD` Secret 已设置
- [ ] 已按上文做过一次 D1 导出备份

## 项目结构

```text
tiny-moments/
├── src/
│   ├── index.ts            # 入口：路由挂载、404/错误处理、Cron 清理
│   ├── types.ts            # Env 绑定与常量
│   ├── routes/
│   │   ├── pages.ts        # 首页/详情/登录/后台/编辑器/图片代理
│   │   └── api.ts          # PRD 第 10 节 API + 上传/预览/清理
│   ├── middleware/auth.ts  # 会话校验、CSRF/来源校验、Cookie
│   ├── services/store.ts   # 查询、分页、序列化、R2 清理补偿
│   ├── lib/                # 受限 Markdown 渲染、图片魔数校验、工具
│   └── views/layout.ts     # 服务端 HTML 布局与动态卡片
├── public/css/app.css
├── public/js/              # app（大图/加载更多）、editor、admin、login
├── migrations/0001_init.sql
├── tests/                  # vitest 单元测试
├── docs/PRD.md
├── wrangler.jsonc
└── package.json
```
