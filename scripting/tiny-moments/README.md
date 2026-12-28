# Tiny Moments Scripting 手机客户端

iOS [Scripting](https://scriptingapp.github.io) 脚本客户端，通过 Tiny Moments 后台 API
（`/api/v1/*`，Bearer Token 认证）浏览、发布、编辑、删除动态。规格见
`docs/PRD-v1.5.md` §11.9；脚本版本对应 API v1（API 字段只增不删，旧脚本不因服务端升级失效）。

功能：首次配置与连接测试、动态列表（下拉刷新 / 游标分页 / 置顶区与置顶标记 / 私密锁标记）、
发布与编辑（相册多选 ≤12 张、逐张压缩上传与失败重试、仅自己可见、置顶、补发日期、
本地草稿）、左滑或编辑页删除、断网 / 401 / 403 / 422 / 429 中文提示且草稿不丢。
v1.1.0 管理补全（v1.1.1 管理页排版与时区优化）：管理动态页（搜索含私密、多选批量置顶/取消/私密/公开/删除、单条快捷切换）、
编辑历史查看/恢复、站点与数据页（改名称/介绍、换/移除封面头像、统计概览）；
导出与 Token 管理仍在网页后台（导出链接不带 Token，避免泄露）。

## 文件结构

```text
scripting/tiny-moments/
├── script.json      # Scripting 项目清单（名称 / 入口 index.tsx / 图标 / 权限）
├── index.tsx        # 入口：Navigation.present 呈现主界面，关闭后 Script.exit()
├── api.ts           # /api/v1 客户端（fetch + Bearer Token + 统一错误结构解析）
├── images.ts        # Photos.pick 选图 + UIImage 缩放 / JPEG 双版本编码 / 缩略图缓存
├── store.ts         # Keychain Token + Storage 站点地址 / 本地草稿
├── views/
│   ├── home.tsx     # 动态列表（刷新 / 分页 / 私密标记 / 左滑删除）
│   ├── editor.tsx   # 发布 / 编辑（图片队列 / 可见性 / 日期 / 草稿）
│   ├── config.tsx   # 首次配置与设置（连接测试）
│   ├── manage.tsx   # 管理动态（搜索 / 批量 / 快捷切换）
│   ├── history.tsx  # 编辑历史（查看 / 恢复）
│   ├── site-admin.tsx # 站点与数据（名称/介绍/封面/头像/统计）
│   └── thumb.tsx    # 带 Token 下载的缩略图组件
└── README.md        # 本文件
```

源码不含任何真实 Token；配置页默认站点地址为本站域名 `https://0u0.pp.ua`（v1.0.4）。

## 导入步骤

### 一键导入（推荐）

在 iPhone 上安装 Scripting app 后，用 Safari 打开下面的链接，按提示导入
（链接指向仓库 `main` 分支的 `scripting/tiny-moments.scripting` 包；
`urls` 参数为 URL 编码后的 JSON 数组，与 Scripting 官方脚本仓库的
Import 链接格式一致）：

<https://scripting.fun/import_scripts?urls=%5B%22https%3A%2F%2Ftiny-moments.ysl0u0.workers.dev%2Fscripting%2Ftiny-moments.scripting%22%5D>

导入后运行 `Tiny Moments`，首次打开进入配置页。

### 手动导入

1. 下载 `scripting/tiny-moments.scripting`（与本目录同级的 `.scripting` 包），
   在 iPhone 上用 Scripting app 打开 / 分享导入该文件。
2. 或在 Scripting 中新建一个脚本项目（名称 `Tiny Moments`），把本目录下
   全部文件按相同相对路径放进该项目：`script.json` 与 `index.tsx` 在项目
   根目录，`api.ts` / `images.ts` / `store.ts` 同级，四个页面组件在
   `views/` 子目录，逐个新建文件复制粘贴源码（注意保持文件名与目录层级，
   代码中的相对导入如 `./views/home`、`../api` 依赖此结构）。
3. 运行脚本，首次打开进入配置页。

### 打包说明

`scripting/tiny-moments.scripting` 是按 Scripting 官方包结构打的 zip：
文件平铺在包根目录（`script.json`、`index.tsx`、`api.ts`、`images.ts`、
`store.ts`、`README.md` 与 `views/*.tsx`，无外层目录），与官方仓库
`ScriptingApp/scripts` 的 `.scripting` 发布包一致。改完源码后需重新打包
该文件再提交，仓库里的一键导入链接才会拿到新版。

更新脚本：重新一键导入 / 重新导入新版 `.scripting` 包，或用新版源码覆盖
同名文件后重新运行；站点地址、Token（Keychain）与本地草稿（Storage）
按脚本隔离保存，覆盖源码不影响已保存配置——但若新建了另一个脚本项目，
则需重新配置。

## 首次配置

1. 打开 Tiny Moments 网页后台，进入「数据」区「API Token」区块，生成 Token：
   填名称（如设备名），权限勾选 **read / write / delete**（默认全选），
   过期时间可选。明文只显示一次，立即复制。
2. 在脚本配置页填写：
   - **站点地址**：你的 Tiny Moments 网页地址，如
     `https://0u0.pp.ua`（配置页默认填好；已保存的旧地址如 workers.dev 不会被强制覆盖，可在设置里改填新域名，Token 不变；可省略 `https://`，自动补全；
     尾斜杠自动去除）。
   - **API Token**：上一步复制的 `tm_live_…`（密码式遮蔽显示）。
3. 点「保存并测试连接」：依次调用 `GET /api/v1/health`（验证地址可达）与
   `GET /api/v1/site`（验证 Token），成功显示站点名并进入列表；
   失败按原因中文提示且**不保存**无效配置。
4. Token 存入 iOS Keychain（键 `tm_api_token`），站点地址存 Storage；
   Token 永不写入脚本源码、草稿与日志。之后可在列表右上角「设置」里
   改地址 / 换 Token（留空保持不变）/ 清除配置。

权限说明：选图使用系统相册选择器（PHPicker），无需授予完整相册访问权限；
首次选图时按系统提示授权即可。

## 使用说明

- **列表**：下拉刷新；滚动到底自动加载下一页（另有「加载更多」按钮）；
  私密动态带锁标记；缩略图（含私密图）经带 Token 的请求下载显示。
- **新建**：右上角「＋」。正文为 Markdown 原文；「从相册添加图片」多选
  （总量 ≤12 张），逐张串行压缩（JPEG 双版本：高清最长边 ≤1920px 质量 0.82 起、
  目标 ≤1.5MB；缩略 ≤640px 质量 0.75 起、目标 ≤150KB，超限降质量档，
  下限 0.60 / 0.55）并逐张上传，状态逐张可见，失败可单张重试 / 移除，
  上移 / 下移调序。EXIF 处理（v1.0.1）：编码前先把方向烘焙进像素
  （`imageOrientation` 非 up 时经 toPixels/fromPixels 或 rotated 校正），
  编码后纯 JS 剥离 JPEG 的 APP1（EXIF/XMP）与 APP13 段，GPS/拍摄信息
  不上传；上报宽高以编码产物 SOF 头为准。服务端仍拒绝带 EXIF 的图。
  HEIC 由 iOS 解码转 JPEG，Live Photo 只取静态图，GIF 只取首帧，
  透明图以白底压平。
- **仅自己可见**：打开开关后该动态只在后台与本客户端可见，网页访客不可见。
- **置顶**（v1.0.2）：编辑页开关控制；列表顶部单独「置顶」区展示（与网页口径一致，普通列表不重复），行内带置顶标记。
- **心情/天气与城市**（v1.0.3 起）：编辑页可选十项心情/天气预设（再点取消）、手填城市名（只到市、不读定位不存坐标），草稿含两字段，列表行显示标记；正文链接保持普通链接。
- **v1.1.1**：管理页排版优化（批量操作选中后才展开、两列大按钮、删除红色；行选择改 32 点宽圆形勾选；行距加大、缩略图 64×64、副行最多两行）+ 首页/管理/历史时间统一按 Asia/Shanghai 显示。
- **v1.1.0**：管理补全（见上）+ 列表排版修复（固定缩略图圆角裁切、无图不占位、标题截断、标记精简为短词）。
- **v1.0.4**：配置页默认/示例站点地址改为 `https://0u0.pp.ua`（已存旧地址不强制覆盖，改填新域名 Token 不变）；与现行服务端对齐核查（心情/城市、置顶、私密、补发日期、删除保留；随机/那年今日/年度回顾/网易云B站卡片/外观主色无残留引用，API 无 `appearance`/`embeds` 字段）；图标色改中性深灰黑，与简约白一致。
- **动态日期**：默认现在，可改过去补发，不可选未来。
- **编辑 / 删除**：点列表行进入编辑页；删除在编辑页底部或列表左滑，
  均有二次确认。
- **草稿**：编辑中自动暂存到本机（正文 / 可见性 / 置顶 / 日期 / 已上传图片），
  重新打开时提示恢复或丢弃；发布成功清除。未上传的本地选图不保证恢复，
  恢复时需重新选择。草稿与网页端本地暂存互不同步。

## 常见问题

- **Token 无效或已吊销（401）**：回到配置页重新填写。怀疑泄露时先在网页后台
  数据区吊销旧 Token，再生成新 Token 填入（轮换）。
- **权限不足（403）**：当前 Token 缺少对应权限（读需 read、发布/编辑需 write、
  删除需 delete），重新生成勾选齐全的 Token。
- **请求过于频繁（429）**：按提示等待后再试，草稿与已上传图片保留。
- **图片方向不对**：见待真机验证项第 2 项；临时可在相册中编辑校正后重选。
- **上传失败**：单图可重试（同一幂等键，不产生重复图片）；断网恢复后重试即可，
  已上传成功的图片不重复上传。
- **重复点发布**：提交中按钮禁用，且发布带幂等键，超时重试不产生重复动态。

## 待真机验证项

本源码在无 Scripting 运行时的环境中编写，**无法本地运行验证**，以下逐项需真机
验证并记录结果（PRD §11.9.1），验证失败走所列降级：

1. **`renderedIn` 点 / 像素换算**：`size` 单位为点，输出像素与 `image.scale`
   的关系未确认。代码已做自校正：按 scale 估算渲染后以结果实际像素校验、
   按比例修正重渲染（最多 3 次），保证输出最长边 ≤1920 / ≤640 且不小于
   目标的 90%。真机需确认：输出 JPEG 实际像素、宽高上报与服务端头部复核一致；
   小图（最长边 ≤上限）重绘路径的方向与尺寸。降级：`preparingThumbnail`
   或多次缩放逼近，服务端硬上限兜底。
2. **HEIC 解码与方向**：HEIC 经 `Photos.pick` + `uiImage()` 的解码成功率；
   竖拍/横拍/镜像（前置）各测一张确认方向烘焙正确、不横置不镜像；
   `toPixels/fromPixels` 在当前 Scripting 版本是否可用（不可用走 rotated
   分支，镜像组合语义需逐值核对）。代码在 `uiImage()` 返回 null 时
   降级走 `imagePath()` + `UIImage.fromFile`。
3. **上传进度**：官方文档未见 fetch 上传进度 API，当前只显示逐张状态
   （等待 / 压缩中 / 上传中 / 已就绪 / 失败），不显示百分比；
   真机确认无进度 API 后维持此口径。
4. **12 张大图内存**：50MP 级大图 ×12 张连续压缩上传的稳定性。
   代码逐张串行处理、只保留 thumb 预览与待重试的压缩字节、上传成功即释放；
   真机需测峰值内存与是否被系统杀进程。失败单张可重试。
5. **UI 组件细节**（文档未完全确认的 prop，逐项真机核对，异常时删改对应 prop）：
   `Section` 的 `footer`、`List` 的 `toolbar.primaryAction`、
   `NavigationLink` 上的 `trailingSwipeActions`、按钮 `onAppear`
   （自动加载下一页；不生效时有「加载更多」按钮兜底）、
   `Navigation.useDismiss()` 在 push 页面的返回行为、
   `TextField` 的 `lineLimit={{min,max}}`、`DatePicker` 默认显示组件
   （日期 + 时间）与 `endDate` 限制、`Image` 的 `frame` + `scaleToFill` 裁切效果。
6. **全局 API 形态**：`Photos` / `PHPickerFilter` / `Keychain` / `Storage` /
   `Dialog` / `UIImage` / `Data` / `FormData` 按全局对象使用，
   `fetch` 与 UI 组件从 `scripting` 包导入——与官方文档示例一致，
   真机确认无导入报错。
7. **私密图片显示**：`Image` 组件的 `imageUrl` 不支持自定义请求头，
   故私密图（及全部缩略图）统一用 fetch 带 Bearer 头下载后
   `UIImage.fromData` 显示，带内存缓存。若真机发现图片组件支持带头加载，
   可简化；当前实现即为降级方案本身，功能等价。
