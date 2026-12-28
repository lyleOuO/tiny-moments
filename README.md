# Tiny Moments

一个部署在 Cloudflare 上的极简个人动态网站：单管理员发布 Markdown 文字和照片（每篇最多 12 张），访客无需登录即可浏览。没有注册、评论、点赞、关注、草稿或定时发布——严格按 [PRD V1.5](docs/PRD-v1.5.md) 实现（V1.0–V1.4 保留在 [docs/PRD.md](docs/PRD.md)、[docs/PRD-v1.1.md](docs/PRD-v1.1.md)、[docs/PRD-v1.2.md](docs/PRD-v1.2.md)、[docs/PRD-v1.3.md](docs/PRD-v1.3.md) 与 [docs/PRD-v1.4.md](docs/PRD-v1.4.md) 备查）。

**技术栈（PRD V1.5 正式标准）：** Hono + Hono JSX/SSR + Tailwind CSS 4 + 项目内 `tm-` 前缀 UI 基础层（设计令牌/基础组件；前台不用 daisyUI 大组件类，后台保留 daisyUI 自定义主题映射同一令牌）+ 原生 JavaScript + EasyMDE（仅写作台桌面端；触摸/窄屏用原生 textarea + Markdown 工具栏，2026-12-28 光标修复）+ PhotoSwipe（前台灯箱，首次点击图片时动态加载，首屏不加载）+ 浏览器端 Canvas 图片压缩（网页只存 WebP 双版本）+ 仅自己可见私密动态 + Bearer Token 后台 API（`/api/v1`）与 Scripting iOS 客户端（`scripting/tiny-moments/`，见下）+ Cloudflare Workers / Workers Assets + D1 + R2。不引入 React/Vue/Next.js 与 shadcn/MUI/Ant Design 等重组件库，不依赖运行时 CDN：全站字体为霞鹭文楷 LXGW WenKai（Regular 400 + Bold 700，`lxgw-wenkai-webfont` unicode-range 分片自托管于 `/dist/fonts/`，`font-display: swap` + 系统字体回退，CSP 不放宽）；构建产物输出到 `public/dist/`（不提交仓库）并由 Workers Assets 分发。

## 一键部署（推荐）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lyleOuO/tiny-moments)

点击按钮后，Cloudflare 会：

1. 把仓库克隆到你的 GitHub 账号；
2. 引导你确认 Worker 名称、D1 数据库名、R2 Bucket 名；
3. 提示你填写管理员密码 Secret：优先 `ADMIN_PASSWORD_HASH`（密码的 SHA-256 哈希，格式 `sha256:<hex>`，生成方法见下文），或旧版明文 `ADMIN_PASSWORD`（过渡回退）；
4. 自动开通 D1 与 R2 并绑定到 Worker（`wrangler.jsonc` 中的绑定不写账号相关的资源 ID，依赖 Cloudflare 的自动资源开通）；
5. 构建并部署。Workers Builds 请将**构建命令**配置为 `npm run build`、**部署命令**配置为 `npm run deploy`（含再次构建、D1 迁移 `wrangler d1 migrations apply DB --remote` 与 `wrangler deploy`），确保 `public/dist/` 静态资源在部署前生成——构建产物不提交仓库，只靠构建命令生成。

部署完成后打开分配的 `*.workers.dev` 地址，访问 `/login` 用你设置的密码登录，即可在手机上发布第一篇动态。

**自定义域名（可选，PRD 21.11）：** 在 Cloudflare 控制台 Workers & Pages → `tiny-moments` → Settings → Domains & Routes 添加自定义域名（域名须已托管在同一 Cloudflare 账号，证书自动签发），或经 Workers 自定义域名 API 绑定。绑定只在 Cloudflare 侧配置，`wrangler.jsonc` 不写域名/`routes`，一键部署不受影响；`workers.dev` 与自定义域名双入口并存、不强制跳转，应用内不写死域名（Origin 校验比对 Host、CSP 为 `self`、导出链接以当前访问域名为准）。本实例已于 2026-12-29 绑定根域名 `https://0u0.pp.ua`（与 `https://tiny-moments.ysl0u0.workers.dev` 双入口）；Scripting 客户端站点地址可改填自定义域名，Token 不变。

## 手动部署

前置：Node.js ≥ 20、一个 Cloudflare 账号。

```bash
npm install
npx wrangler login

# 1) 设置管理员密码 Secret（不要写进代码或提交到仓库）
#    优先哈希：先在本机生成 sha256:<hex>（把引号内换成你的密码，勿把密码留在 shell 历史里）
printf %s 'your-long-password' | sha256sum   # macOS 用 shasum -a 256
npx wrangler secret put ADMIN_PASSWORD_HASH    # 粘贴 sha256:<上一步的 64 位十六进制>
#    过渡回退（旧版明文，二选一即可；两者都设置时哈希优先）：
# npx wrangler secret put ADMIN_PASSWORD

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
| `ADMIN_PASSWORD_HASH` | Workers Secret | 二选一（优先） | 管理员密码的 SHA-256 哈希，格式 `sha256:<64 位十六进制>`。设置后优先于明文，比较为常量时间。 |
| `ADMIN_PASSWORD` | Workers Secret | 二选一（过渡） | 旧版明文管理员密码；仅在未设置哈希时作为回退。迁移到哈希后可删除。 |
| `SESSION_TTL_DAYS` | `wrangler.jsonc` vars | 否 | 登录会话有效期（天），默认 `30`。 |
| `MAX_IMAGE_MB` | `wrangler.jsonc` vars | 否 | 单张原始图片上限（MB，浏览器压缩前校验），默认 `10`。 |
| `MAX_DISPLAY_MB` | `wrangler.jsonc` vars | 否 | 处理后 display 版本硬上限（MB，服务端校验），默认 `2`。 |
| `MAX_THUMB_KB` | `wrangler.jsonc` vars | 否 | 处理后 thumb 版本硬上限（KB，服务端校验），默认 `300`。 |

不需要会话签名密钥：会话使用 256 位随机令牌，D1 只保存其 SHA-256 哈希，退出登录即删除对应会话行。

修改管理员密码：重新执行 `npx wrangler secret put ADMIN_PASSWORD_HASH`（或明文版）后，已有会话仍然有效；如需强制所有设备下线，清空 `admin_sessions` 表即可（见下方备份/维护命令）。

**从明文迁移到哈希（推荐）：** 1) 本机生成 `sha256:<hex>`；2) `npx wrangler secret put ADMIN_PASSWORD_HASH` 写入；3) 用原密码登录验证成功；4) `npx wrangler secret delete ADMIN_PASSWORD` 删除明文。迁移期间两者可共存，哈希始终优先，现有登录与数据不受影响。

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

- **公开只读（微信封面 + 微博信息区 + 内容流，无任何社交功能）：** 首页可选封面（桌面 320px/移动 240px，无封面中性深灰渐变降级）**右下**叠头像（无头像首字占位），站点名在原介绍行位置右对齐、简介在名称下方封面外一行右对齐（预留头像宽度，长名称简介省略号截断），信息区展示动态数/图片数/最近更新（无年月归档行、无那年今日）；置顶动态（可多篇）在信息区下方按置顶时间倒序展示（与普通动态同为卡片、仅右上角置顶小标记区别），普通信息流不重复，私密置顶仅管理员可见；内容最大宽 680px，**卡片式信息流**（2026-12-29：纯色页面底+实色卡片，背景图功能已删除，左上小头像+站点名、右上置顶/私密标记、左下完整日期时间、去掉日期分组标题连续排卡）、游标分页+滑近底部自动加载（失败可手动重试，「加载更多」链接无 JS 可分页）、滚动超一屏回到顶部按钮、图片懒加载与 aspect-ratio 预留防 CLS、空状态；长文超过 6 行折叠、末尾「全文」当前页展开/「收起」（无详情按钮，详情页 `/post/:id` 保留直达且不折叠，404；页面只保留 title 与 meta description，**无任何分享功能**——无分享按钮/长图/卡片 meta）；每篇动态**时间在卡片左下**（站点时区完整日期时间，今天/昨天带时刻）；**照片墙 `/photos`**（微博相册式月份分组三列方图、懒加载+自动加载分页、PhotoSwipe 看大图、灯箱图下正文短摘+「全文阅读」整块跳原动态，访客只看公开图、管理员含私密带锁标记，置顶图按时间混排）；页脚居中两行「Tiny Moments · 记录日常的小瞬间」（写死，不随站点名称变化）/「由 [Cloudflare](https://www.cloudflare.com) 与 [Muse](https://muse.ai) 驱动」（无胶囊；照片墙入口为信息区「图片数」、后台入口为封面头像，未登录跳登录、已登录进后台）；发布成功回首页定位到新动态（补发跨分页亦可），编辑保存回后台列表定位；动态无标题，正文即内容（存量标题前台不展示，导出仍保留）；固定简约白色配色（白底 `#ffffff`/近黑文字 `#18181b`/中性灰边框，链接按钮选中态深灰黑，深色中性黑白，字体保持霞鹭文楷，无外观设置；封面下方个人介绍近黑加粗，置顶标记蓝色为唯一彩色点缀），深色模式跟随系统、无手动开关（令牌翻转 + `theme-color` 以 media 随系统、无 PWA）；图片信息流**最多显示 3 张**（1 张单图原比例、2 张并排、3 张一排，超过 3 张第三张叠「+N」遮罩、未显示图片不发起网格请求；**详情页全部图片完整显示**，多图三列方形网格无 +N、单图大图完整比例）+ 定版 `sizes`；PhotoSwipe 灯箱首次点击图片时才动态加载（失败降级为打开 display 图），可浏览全部最多 12 张，支持滑动/缩放/键盘/焦点返回，灯箱左上角页码「3 / 12」（单图不显示，照片墙为已加载集合总数、与底部正文短摘不重叠）。新上传图片带 4×3 色格模糊占位（LQIP，加载后淡入，存量图次色块降级，私密占位不下发访客），灯箱缩放过渡约 250ms（reduced-motion 无动画）；卡片/详情时间旁可显示心情/天气小标记（十项预设）与城市名（只到市）；正文中的网易云/B站链接按普通链接显示（卡片功能已于 2026-12-29 删除）。
- **仅自己可见：** 写作台开关（本地暂存同步保存）；私密动态对访客在信息流/加载更多/详情直达/公开 API/图片直链全部不可见（404 不泄露存在性，图片代理校验会话或 read Token 且私有缓存），管理员登录后可见并带锁标记；信息区统计只算公开动态，导出含私密并标注 `visibility`。
- **单管理员：** `/login` 密码登录（只读 Secret）、HttpOnly + Secure + SameSite=Lax Cookie、D1 只存令牌哈希、退出失效、未登录访问后台跳转登录页、写入 API 返回 401、登录失败限流（同一 IP 15 分钟内失败 5 次锁定）、写入请求 CSRF/来源校验。
- **写作台（手机发布优先）：** 桌面 Markdown 编辑 + 同款服务端安全预览分栏（`/api/preview` 防抖 + 竞态保护），移动端编辑/预览 tab 切换；EasyMDE 精简工具栏（关闭 autosave 与自带上传，初始化失败自动回退普通文本框）；相册多选 + 拍照双入口，支持文件拖入、粘贴图片、队列拖拽排序（↑/↓ 兜底）；逐张压缩上传并显示进度、压缩后大小、thumb/display 状态、失败重试与移除；固定发布区 + 发布前检查（正文与图片不能同时为空、纯图片可发、全部图片 ready、无失败项）；未发布内容本地自动暂存（localStorage，只存正文/动态日期/media_id/顺序，不存图片二进制，7 天过期，恢复需确认，发布成功清除；共用设备请注意隐私）；发布区实时显示「N 字（含 Markdown 符号） · M/12 图」（字数不计空白、满图有已满提示，仅提示不拦截）；可选「仅自己可见」「置顶」开关（本地暂存同步，后台列表也可直接置顶/取消）、心情/天气十项预设单选、地点城市（手填，或点「定位到城市」经浏览器授权后坐标直连 BigDataCloud 换城市名——本站服务器不接收不保存坐标、只存城市名，界面明示），与「动态日期」补发旧照片（留空为现在、编辑预填原日期且清除后保存改为现在、不能晚于现在，动态按该日期进入时间线）。
- **图片管线（PRD V1.3 第 10 章）：** 逐张浏览器压缩，网页上传**只存 WebP**（API 上传为 JPEG 双版本，见下；取消 JPEG 回退，绝不回退原图；原生 Canvas 支持 WebP 编码时直接编码，iOS Safari 等不支持的浏览器在选图时懒加载 @jsquash/webp WASM 编码器——构建期打包、Workers Assets 同源分发、不用 CDN——完成同样的 WebP 编码，质量降档逻辑不变）：display 最长边 ≤1920px、起始质量 0.82、目标 ≤1.5MB、降档下限 0.60、硬上限 2MB；thumb 最长边 640px、起始 0.75、目标 ≤150KB、下限 0.55、硬上限 300KB。原始单张 ≤10MB、≤50MP、单边 ≤12000px；单次原始总 ≤60MB/总像素 ≤300MP/压缩后总 ≤20MB。小图不放大，保留方向与透明，清除 EXIF/GPS；HEIC/AVIF 按浏览器解码探测，GIF/动画取首帧并提示，损坏文件拦截。R2 只存 `moments/YYYY/MM/{image_id}/thumb.webp|display.webp`，**不保存原图**；首页用 thumb，详情/灯箱用 display。封面（≤300KB）、头像（方形 ≤30KB）走同一管线，后台站点区可上传/替换/移除，存 `site/cover|avatar/` 独立路径（全站背景图功能已于 2026-12-29 删除：页面纯色底、卡片实色，存量背景对象由维护任务经引用检查清扫），替换先写新引用再清理旧对象。
- **幂等与媒体状态机：** 上传与发布分离——逐张上传带客户端 UUID 幂等键（+指纹校验，服务端唯一约束，重复提交返回同一 media，同键异内容 409），发布只提交有序 `media_id` 列表 + `Idempotency-Key`（重复返回同一动态）。媒体状态落库 `pending → ready → deleting → deleted/failed` 并校验转移；删除动态先软隐藏（`deleted_at`，前台立即不可见）再异步清 R2，编辑移除/失败清理/孤儿巡检（Cron，含 `site/` 命名空间，24 小时宽限）统一走引用检查防误删，`failed` 自动重试。未引用暂存保留 7 天（覆盖本地暂存恢复窗口）后清理。
- **删除撤销：** 后台列表与详情页删除入口一致，确认后动态立即隐藏、约 8 秒内可点 Toast「撤销」完整恢复（多篇叠加独立计时），过期/关闭后图片才异步清理；API v1 删除维持原语义。
- **后台分导航四区：** 动态 `/admin`（列表/编辑/删除/写动态 + 顶部搜索框搜自己的动态含私密，访客无搜索入口）、写作台 `/admin/new`（编辑 `/admin/posts/:id/edit`）、站点 `/admin/settings`（站点名/简介/封面/头像，无外观设置、全站固定简约白）、数据 `/admin/data`（存储统计/数据导出）；手机底部固定四区图标导航（安全区适配、内容底部留白、写作台发布区不重叠）、桌面左侧图标导航，当前区高亮，顶部只留当前区名称 + 查看公开页/退出登录小图标（后台无大标题简介），未登录访问任一区跳登录页。
- **数据导出与完整备份包：** 后台数据区可下载 JSON / Markdown 备份（`GET /admin/export.json`、`/admin/export.md`，仅管理员，图片为线上链接）与**完整备份包**（`GET /admin/export.zip`，流式 zip 含 `data.json`+display 图片文件+封面/头像，含私密并标注，图片总计超 500MB 明确提示）；均不含密码/Session/Secret/API Token。
- **图片优化（存量转 WebP）：** 数据区「图片优化」展示待优化张数（存量单版本/JPEG）与预计节省，管理员确认后浏览器逐张压缩转换、可中断，服务端校验后切换引用再经引用检查清理旧对象，没变小/失败保留原图；绝不自动批量执行。
- **编辑历史与批量管理：** 每次编辑留存上一版（最多 20 版，后台列表/编辑页「历史」查看/恢复，恢复可再撤回，移除图片保留引用至版本淘汰）；后台动态列表多选批量设私密/公开/置顶/取消置顶/删除（≤100 条，批量删除二次确认+约 8 秒整批撤销）。
- **存储统计：** 后台数据区默认只显示动态总数/图片总数/总占用，thumb/display/存量/封面/头像/暂存/删除中/失败等细节折叠在「详细信息」（按 D1 元数据汇总，含私密动态），接口 `GET /api/admin/storage-stats` 仅管理员可访问。
- **后台 API 与 Token：** `/api/v1/*` 供原生客户端（Scripting）使用，Bearer Token 独立认证（后台数据区生成/吊销/轮换，只显示一次、服务端只存哈希、read/write/delete 权限分级、失败限流、不开放 CORS、不接受管理员密码与网页 Cookie）；API 图片为 JPEG 双版本（display 1920px/thumb 640px，服务端校验 JPEG 头并拒绝带 EXIF 的原图），与网页 WebP 混排兼容。
- **Markdown 安全：** 受限渲染器只生成白名单标签，原始 HTML 一律转义为文本，链接协议仅允许 `http/https/mailto` 与站内相对路径，`javascript:` 等危险协议降级为纯文本，Markdown 图片仅允许引用本站 `/media/:id`。
- **图片校验与安全头：** 服务端独立校验 WebP 头/宽高/总像素/大小与比例（不全量解码、不引入 Sharp），网页拒绝 SVG/伪装文件/JPEG/PNG 存储格式，API 只接受无 EXIF 的 JPEG 双版本；任一版本失败整图失败并清理已写入对象。Worker 代理（`/media/:id/thumb|display`、旧 `/media/:id` 兼容存量单版本、`/site/cover|avatar`）带正确 Content-Type + `nosniff` + 长期缓存/ETag，仅 `ready` 媒体公开。Markdown 白名单 + URL 协议白名单 + 外链 `rel="noopener noreferrer"`；全站 CSP（脚本仅同源 + `wasm-unsafe-eval` 仅用于编译同源 WASM WebP 编码器；`frame-src 'none'`、`img-src` 仅同源/data/blob、`connect-src` 仅加 BigDataCloud 城市逆地理，不阻断 EasyMDE/PhotoSwipe/内联 JSON）与安全响应头；Cookie SameSite、CSRF/Origin 校验、登录限速保持。
- **明确不做（PRD 第 19 节）：** 注册、多用户、关注、点赞、评论、转发、私信、通知、草稿、定时发布、标签分类推荐、全文搜索、复杂统计（基础存储统计除外）、第三方登录、富文本、第三方图床、RSS 订阅（2026-12-28 用户决定不需要，已移除）、PWA（同日明确不需要）、手动深浅色开关、一切分享功能（系统分享按钮/分享长图/分享卡片/分享计数）、防搜索引擎收录（全站 noindex）、全站访问密码、详情按钮、原图保存/下载、服务端多尺寸衍生、动画保留。

### 数据表

PRD 四张核心表 `posts` / `media` / `admin_sessions` / `site_settings`，外加支撑表：`login_attempts`（登录限流）、`pending_uploads`（上传暂存与孤立文件补偿）、`cleanup_tasks`（R2 删除失败重试）、`api_tokens`（API Token 哈希与权限）、`api_auth_attempts`（API 认证失败限流）。迁移文件：`0001_init.sql`、`0002_media_dual_version.sql`（双版本可空列）、`0003_media_status_idempotency.sql`（软删除/状态机/幂等）、`0004_post_visibility.sql`（V1.5：`posts.visibility` 默认 `public`，存量动态保持公开）、`0005_api_tokens.sql`（V1.5：只加 Token 两表）、`0006_post_pinned.sql`（2026-12-29：`posts.pinned_at` 可空，存量不置顶）、`0007_delete_undo.sql`（2026-12-29：删除撤销两列+索引）、`0008_ch21_batch2.sql`（2026-12-29：`posts.mood`/`posts.city`/`media.placeholder`/`pending_uploads.placeholder` 四列）、`0009_ch21_batch3.sql`（2026-12-29：`post_revisions` 编辑历史表+`media.detached_at` 列）；**全部只加列/加表/加索引，不改存量行与存量 R2 对象**。封面/头像引用存 `site_settings` 的 `cover_media`/`avatar_media` JSON（存量 `appearance_primary`/`background_media`/`appearance_veil|panel|blur` 已废弃、维护任务清扫）。

### API（PRD 第 11 节）

统一返回 `{ ok: true, data, request_id }` / `{ ok: false, error: { code, message }, request_id }`。网页内部接口走管理员会话 Cookie；`/api/v1/*` 走 Bearer Token（见下表后半）。

| 路径 | 方法 | 权限 | 用途 |
| --- | --- | --- | --- |
| `/api/auth/login` | POST | 公开（限流） | 管理员登录 |
| `/api/auth/logout` | POST | 管理员 | 退出登录 |
| `/api/auth/me` | GET | 管理员 | 检查会话 |
| `/api/posts` | GET | 公开 | 动态列表（`?cursor=&limit=` 游标分页，普通流排除置顶、第一页另带 `pinned_posts`） |
| `/api/posts` | POST | 管理员 | 创建并立即发布（`media_ids` 有序列表 + 可选 `post_date` 补发日期 + `Idempotency-Key`，重复返回同一动态；无标题，`title` 仅 API 兼容） |
| `/api/posts/:id` | GET | 公开 | 动态详情 |
| `/api/posts/:id` | PUT | 管理员 | 编辑（`media_ids` 混合已有/新上传并按数组顺序排序；移除的图片转 `deleting` 异步清理；`post_date` 传空/null 改为现在、未传保持原日期） |
| `/api/posts/:id` | DELETE | 管理员 | 删除动态（立即隐藏，约 8 秒撤销窗口，返回 `undo_until`；窗口内重复删除返回同一截止） |
| `/api/posts/:id/restore` | POST | 管理员 | 窗口内撤销删除、完整恢复；过期 409 |
| `/api/posts/:id/delete-finalize` | POST | 管理员 | 主动关闭撤销提示时立即收尾删除（图片转异步清理） |
| `/api/posts/:id/pin` | POST | 管理员 | 置顶/取消置顶（`{pinned: true/false}`） |
| `/api/upload` | POST | 管理员 | 逐张上传 WebP 双版本（multipart `display`+`thumb`+元数据+`idempotency_key`/`fingerprint`），返回 `ready` media id；重复键返回同一 media |
| `/api/admin/storage-stats` | GET | 管理员 | 存储统计（含封面/头像、暂存/删除中/失败计数） |
| `/api/media/:id` | DELETE | 管理员 | 删除单张图片 |
| `/api/settings` | GET / PUT | 公开 / 管理员 | 网站名称、简介、时区与封面/头像 URL |
| `/api/settings/cover`、`/api/settings/avatar` | POST / DELETE | 管理员 | 上传/替换/移除封面、头像（单张 WebP，服务端校验大小/尺寸） |
| `/photos?fragment=1&cursor=` | GET | 公开/管理员 | 照片墙自动加载内部 HTML 片段（非 `/api/v1` 接口；每次请求按登录态判定私密图可见性，`X-Next-Cursor` 头给下一页游标） |
| `/api/preview` | POST | 管理员 | 编辑器 Markdown 预览（与公开页同一渲染器） |
| `/api/cleanup` | POST | 管理员 | 手动触发过期会话/暂存/待清理任务处理 |
| `/admin/export.json`、`/admin/export.md`、`/admin/export.zip` | GET | 管理员 | 数据导出下载（JSON / Markdown / 完整备份包 zip 含图片文件，附件形式） |
| `/api/admin/tokens` | GET / POST | 管理员 | Token 列表（仅元数据）/ 生成（明文只返回一次，`name` + `scopes`） |
| `/api/admin/tokens/:id` | DELETE | 管理员 | 吊销 Token（立即失效） |
| `/api/admin/tokens/:id/rotate` | POST | 管理员 | 轮换 Token（新明文只返回一次，旧的立即失效） |
| `/api/v1/health` | GET | 公开 | 健康检查 |
| `/api/v1/site` | GET | Token `read` | 站点信息与公开统计 |
| `/api/v1/posts` | GET | Token `read` | 动态列表（含私密，游标分页；`posts` 排除置顶、第一页 `pinned_posts` 单独返回，字段含 `pinned`/`pinned_at`） |
| `/api/v1/posts/:id` | GET | Token `read` | 动态详情（含私密） |
| `/api/v1/posts` | POST | Token `write` | 发布（`content`/`media_ids`/`visibility`/`pinned`/可选 `mood`/`city`（只收城市名、坐标字段拒绝）/`created_at` 补发，幂等键必填；响应含 `mood`/`city`） |
| `/api/v1/posts/:id` | PUT | Token `write` | 修改动态 |
| `/api/v1/posts/:id` | DELETE | Token `delete` | 删除动态（软隐藏异步清理） |
| `/api/v1/media` | POST | Token `write` | 逐张上传 JPEG 双版本（multipart，幂等键必填，拒绝 EXIF） |
| `/api/v1/posts/search?q=` | GET | Token `read` | 管理搜索（含私密，游标分页） |
| `/api/v1/posts/:id/pin`、`/visibility` | POST | Token `write` | 置顶/可见性快捷切换 |
| `/api/v1/batch/posts` | POST | Token `write`/`delete` | 批量置顶/取消/私密/公开/删除（≤100 条） |
| `/api/v1/posts/:id/history` | GET/POST restore | Token `read`/`write` | 编辑历史查看/恢复 |
| `/api/v1/site` | PUT | Token `write` | 改站点名称/介绍 |
| `/api/v1/site/cover`、`/avatar` | POST/DELETE | Token `write` | 换（JPEG）/移除封面头像 |
| `/api/v1/admin/stats` | GET | Token `read` | 数据概览（含私密计数） |

## Scripting 手机客户端

`scripting/tiny-moments/` 是随仓库交付的 [Scripting](https://scriptingapp.github.io/zh/guide/Quick%20Start) 客户端源码：原生 iOS 界面，列表下拉刷新/分页、置顶区与置顶标记、私密锁标记、发布/编辑（相册多选 ≤12 张、逐张 JPEG 压缩上传与重试、仅自己可见、置顶开关、补发日期、心情/天气可选、城市手填、本地草稿）、删除确认；v1.1.0 起另有管理动态（搜索/批量/快捷切换/编辑历史）与站点与数据（名称/介绍、封面/头像、统计）页，v1.1.1 管理页批量操作选中后展开、圆形勾选、64×64 缩略图与 Asia/Shanghai 时间。导出与 Token 管理仍在网页后台。Token 只存手机 Keychain。

使用步骤：

1. 在后台「数据」区生成 API Token（勾选需要的权限），立即复制保存（只显示一次）。
2. 一键导入：iPhone 上打开 [导入 Tiny Moments 到 Scripting](https://scripting.fun/import_scripts?urls=%5B%22https%3A%2F%2Ftiny-moments.ysl0u0.workers.dev%2Fscripting%2Ftiny-moments.scripting%22%5D)，或手动导入站点托管的 `tiny-moments.scripting` 包（`public/scripting/`，与 `scripting/tiny-moments.scripting` 同步）（源码在 `scripting/tiny-moments/`，含 `script.json`，详见 [scripting/tiny-moments/README.md](scripting/tiny-moments/README.md)）。
3. 首次打开填写站点地址（默认 `https://0u0.pp.ua`；已存旧 workers.dev 地址可改填新域名，Token 不变）与 Token，连接测试通过后即可发布。

待真机验证项（图片缩放点/像素换算、HEIC 方向、上传进度、12 张大图内存等）见客户端 README 待验证章节。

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

每日 Cron（`wrangler.jsonc` 的 `triggers.crons`）会自动清理过期会话与超过 7 天的暂存上传、处理 `deleting`/`failed` 媒体、重试 `cleanup_tasks`（退避 + 次数上限），并巡检 `moments/` 与 `site/` 下无引用的孤立对象（24 小时宽限期，引用检查防误删）。

## 验收清单（PRD 第 18 节）

- [ ] 访客无需登录可浏览首页，动态倒序、加载更多正常
- [ ] Markdown 渲染正确，粘贴 `<script>` / `javascript:` 链接不会执行
- [ ] 详情 URL 可直接打开，删除后返回 404；页面无分享入口与 OG/Twitter meta
- [ ] 手机相册可多选（≤12 张），预览/排序/移除/进度/重试正常；拍照入口可用，两者合并受 12 张上限约束
- [ ] PhotoSwipe 灯箱滑动/缩放/键盘/序号正常（首屏不加载、首次点击动态加载）；写作台分栏/tab 预览与本地暂存恢复正常
- [ ] 页面无运行时 CDN 请求，霞鹭文楷分片自托管加载（只下载命中分片）；前台不加载 EasyMDE、后台不加载 PhotoSwipe；`/dist/*` 静态资源 200 且带长期缓存
- [ ] 未登录访问 `/admin` 跳转登录页，未登录调用写入 API 返回 401
- [ ] 登录、发布、编辑、删除（二次确认）、退出后会话失效
- [ ] 图片在 R2、元数据在 D1，删除动态后图片被清理
- [ ] （V1.3）封面/头像上传替换移除正常，首页封面/信息区/日期分组正常，375px 无横向滚动、图片加载无明显 CLS；逐张上传进度/重试、拖拽粘贴、重复提交不重复发布；删除先隐藏后清理；存量图片（含 V1.2 双版本）迁移后正常展示
- [ ] （V1.4）长文 6 行折叠「全文」展开/收起（加载更多卡片同样）、无详情按钮、身份区靠右；图片最多 3 张 +N 且灯箱看全部
- [ ] （V1.5）无任何分享功能；仅自己可见对访客全路径不可见、管理员带锁标记；后台手机底部图标导航/桌面左侧导航实际渲染正常（查计算样式）、顶部精简、统计默认三项；时间与正文右边缘齐平；发布后定位新动态；页脚驱动文案与登录/管理后台切换；API Token 生成/吊销/轮换与权限分级、JPEG 上传拒绝 EXIF；Scripting 客户端导入后可发布/编辑/删除
- [ ] `workers.dev` 地址可访问，`ADMIN_PASSWORD_HASH`（或过渡明文）Secret 已设置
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
│   ├── components/           # Hono JSX 组件：layout / cover-profile / post-card / image-grid / admin-shell
│   ├── styles/app.css        # Tailwind CSS 4 入口：tm- 设计令牌/基础组件 + daisyUI 自定义主题（后台）
│   ├── client/               # 浏览器端入口（esbuild 按页打包）：app / lightbox（动态加载）/ editor / admin / login + image-compress / local-draft
│   ├── generated/assets.ts   # 构建生成的哈希静态资源清单（勿手改）
│   ├── middleware/auth.ts    # 会话校验、CSRF/来源校验、Cookie
│   ├── services/store.ts     # 查询、分页、序列化、R2 清理补偿
│   └── lib/                  # 受限 Markdown 渲染、图片魔数校验、工具
├── scripts/build-assets.mjs  # Tailwind CLI + esbuild 构建到 public/dist/
├── public/
│   ├── _headers              # /dist/* 长期缓存（哈希文件名）
│   └── dist/                 # 构建产物，不提交仓库，Workers Assets 分发
├── migrations/                  # 0001–0005（只加列/加表/加索引）
├── scripting/tiny-moments/      # Scripting iOS 客户端源码（含 script.json）
├── scripting/tiny-moments.scripting  # 一键导入安装包
├── tests/                    # vitest 单元测试
├── docs/
│   ├── PRD.md                # V1.0 原件（保留备查）
│   ├── PRD-v1.1.md           # V1.1（历史备查）
│   ├── PRD-v1.2.md           # V1.2（历史备查）
│   └── PRD-v1.3.md           # V1.3 正式标准
├── wrangler.jsonc            # Workers + Assets(public/) + D1 + R2 绑定
├── package.json
└── package-lock.json
```
