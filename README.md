# Pinterest Material Collector

> 本地半自动 Pinterest 素材采集器，为基于主题的短视频内容工作流服务。

A local semi-automatic Pinterest material collector designed for topic-based short-video content workflows. It scrapes high-resolution original images for a given topic, deduplicates across runs, and produces editable Chinese Douyin caption drafts ready for short-form video publishing.

---

## 目录 / Table of Contents

- [核心功能 / Features](#核心功能--features)
- [环境要求 / Requirements](#环境要求--requirements)
- [安装 / Install](#安装--install)
- [配置 / Configuration](#配置--configuration)
- [使用方法 / Usage](#使用方法--usage)
  - [方式一：按主题关键词采集 / Collect by topic keyword](#方式一按主题关键词采集--collect-by-topic-keyword)
  - [方式二：从指定 Pin URL 采集 / Collect from a Pin URL](#方式二从指定-pin-url-采集--collect-from-a-pin-url)
  - [方式三：发现热门主题并自动采集 / Discover hot topics and auto-collect](#方式三发现热门主题并自动采集--discover-hot-topics-and-auto-collect)
  - [方式四：预演（不下载图片）/ Preview topics only](#方式四预演不下载图片--preview-topics-only)
  - [方式五：高级参数调节 / Advanced parameters](#方式五高级参数调节--advanced-parameters)
  - [方式六：作为模块被其他 Node 脚本调用 / Use as a library](#方式六作为模块被其他-node-脚本调用--use-as-a-library)
- [输出结构 / Output Structure](#输出结构--output-structure)
- [常见问题 / Troubleshooting](#常见问题--troubleshooting)
- [注意事项 / Notes](#注意事项--notes)
- [License](#license)

---

## 核心功能 / Features

- 🎯 **按主题采集** — 输入关键词（如 `labubu`），从 Pinterest 搜索结果中拉取高分辨率原图。
- 🖼️ **强制原图（originals）** — 自动跳过预览/缩略图，仅下载 `i.pinimg.com/originals/...` 原图。
- 🔁 **断点续采** — 同主题重复执行时自动跳过已下载的 `originalUrl`，不会重复下载。
- 📑 **中文抖音文案草稿** — 自动生成可编辑的 `captions.docx`（标题、3 套文案、话题标签、发布备注）。
- 🔥 **趋势发现** — 通过 Firecrawl 抓取 Pinterest 趋势页面，自动挑选未在 N 天内采集过的主题。
- 💾 **会话复用** — 首次手动登录后，会话状态保存到 `.auth/pinterest-state.json`，后续自动复用。
- 🧪 **预演模式** — `--dry-run` 只列出待采集主题，不下载图片，便于试运行。

---

## 环境要求 / Requirements

| 项目 | 版本 |
| --- | --- |
| Node.js | ≥ 18（脚本中使用了 `fetch`、`node:crypto` 等内置 API） |
| 操作系统 | macOS / Linux / Windows 均可（建议 macOS/Linux） |
| Chromium | 由 Playwright 自动下载 |
| Firecrawl API Key | 仅在使用 `discover` 命令时需要 |

---

## 安装 / Install

```bash
# 1. 克隆仓库
git clone https://github.com/zhangsan1989707/pinterestSpider.git
cd pinterestSpider

# 2. 安装依赖
npm install

# 3. 下载 Playwright 所需的 Chromium 浏览器
npx playwright install chromium
```

---

## 配置 / Configuration

### 1. `.env`（可选，仅 `discover` 命令需要）

```env
FIRECRAWL_API_KEY=your_firecrawl_api_key
```

### 2. `node_modules/.prisma` 等敏感/临时目录

项目已自带 `.gitignore`，默认会忽略 `.env`、`.auth/`、`outputs/` 和 `node_modules/`，请勿将真实 API Key 提交到仓库。

### 3. 解决 `NODE_TLS_REJECT_UNAUTHORIZED` 警告

如果终端出现 TLS 相关警告，可清理该环境变量：

```bash
unset NODE_TLS_REJECT_UNAUTHORIZED
```

> `package.json` 的脚本已默认设置 `NODE_TLS_REJECT_UNAUTHORIZED=1`，避免部分代理环境下的证书报错。

---

## 使用方法 / Usage

所有命令都通过 `npm run` 执行，也可直接 `node src/<script>.js`。

### 方式一：按主题关键词采集 / Collect by topic keyword

最常用的方式：输入一个关键词，自动打开 Pinterest 搜索页，滚动加载后下载原图。

```bash
# 英文 / 拼音关键词
npm run collect -- --topic labubu --limit 40

# 包含空格 / 中文 关键词（必须加引号）
npm run collect -- --topic "labubu wallpaper" --limit 40
npm run collect -- --topic "拉布布 壁纸" --limit 30
```

参数说明：
- `--topic <name>`：必填，主题名（同时作为输出子目录名）。支持中英文。
- `--limit <n>`：可选，本次要下载的原图数量上限，默认 `40`。

### 方式二：从指定 Pin URL 采集 / Collect from a Pin URL

从某个具体 Pin 页面出发，沿页面内的相关推荐继续抓取，并保存到指定主题目录：

```bash
npm run collect -- \
  --url "https://www.pinterest.com/pin/838654761900839530/" \
  --topic labubu \
  --limit 40
```

参数说明：
- `--url <pinterest pin url>`：可选，与 `--topic` 二选一。若提供，脚本会从该 Pin 页面开始抓取。
- `--topic <name>`：输出子目录名，**建议显式提供**，否则脚本会尝试从 URL 的 `q=` 参数推断。

### 方式三：发现热门主题并自动采集 / Discover hot topics and auto-collect

通过 Firecrawl 抓取 Pinterest 趋势/Predicts 页面 → 抽取候选主题 → 自动逐个调用 `collect` 下载：

```bash
# 抓取 wallpaper 分类下 5 个主题，每个主题 30 张图
npm run discover -- --category wallpaper --limit-topics 5 --images-per-topic 30
```

- `--category <name>`：必填，主题分类（如 `wallpaper`、`beauty`、`outfit`）。`discover` 会结合该分类构造 Firecrawl 搜索词。
- `--limit-topics <n>`：本次要采集的主题数量，默认 `5`。
- `--images-per-topic <n>`：每个主题下载的原图数量上限，默认 `30`。
- `--skip-days <n>`：在 N 天内已采集过的主题会被跳过（默认 `7` 天）。`outputs/topic-index.json` 用于记录最近一次采集时间。
- `--force`：忽略 `skip-days`，强制重新采集最近的主题。
- `--dry-run`：只列出将要采集的主题，不实际下载（见方式四）。

执行完成后会生成 `outputs/topic-index.json`，包含每个主题的：
- `firstCollectedAt` / `lastCollectedAt`
- `runs`（累计执行次数）
- `downloadedCount`（累计下载张数）
- `outputDir`（采集产物路径）

### 方式四：预演（不下载图片）/ Preview topics only

只想看 `discover` 会挑出哪些主题，不想真的下载图片：

```bash
npm run discover -- --category wallpaper --limit-topics 5 --dry-run
```

输出形如：

```text
Selected 3 topics:
- labubu wallpaper
- pink pilates princess wallpaper
- coquette wallpaper
Dry run enabled. No images were collected.
```

### 方式五：高级参数调节 / Advanced parameters

`collect` 命令支持更细粒度的滚动与限速控制（适合大批量抓取时调优）：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--limit <n>` | 40 | 本次下载原图数量上限 |
| `--max-scrolls <n>` | 30 | 最大滚动次数（用于触发 Pinterest 懒加载） |
| `--scroll-delay-ms <n>` | 1800 | 每次滚动后的等待毫秒数，过小可能漏图 |

示例：拉取更多图、降低被风控概率：

```bash
npm run collect -- \
  --topic "labubu wallpaper" \
  --limit 200 \
  --max-scrolls 60 \
  --scroll-delay-ms 2500
```

`discover` 命令的进阶参数：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--skip-days <n>` | 7 | 同主题在 N 天内不重复采集 |
| `--force` | false | 强制采集，跳过 `skip-days` 检查 |

### 方式六：作为模块被其他 Node 脚本调用 / Use as a library

`src/collect.js` 导出了 `collectPinterest(options)` 和 `parseArgs(argv)`，可在你自己的 Node 脚本中直接调用：

```js
import { collectPinterest } from './src/collect.js';

const result = await collectPinterest({
  topic: 'labubu',
  limit: 40
});

console.log(result.topic);       // 'labubu'
console.log(result.outputDir);   // 绝对输出目录
console.log(result.run.downloaded.length);
```

`options` 字段与 CLI 参数一致（`topic` / `url` / `limit` / `maxScrolls` / `scrollDelayMs`）。

---

## 输出结构 / Output Structure

```text
outputs/
├── topic-index.json              # discover 命令生成的全局主题索引
├── labubu/                       # collect 按主题生成的目录
│   ├── images/                   # 原图（仅 i.pinimg.com/originals/...）
│   │   ├── 001.jpg
│   │   ├── 002.png
│   │   ├── ...
│   │   └── 040.webp
│   ├── sources.csv               # 已下载图清单（filename/pin_url/original_url/title/...）
│   ├── metadata.json             # 完整元信息：downloaded / skipped / duplicates
│   └── captions.docx             # 可编辑的中文抖音文案草稿
```

### `metadata.json` 关键字段

- `topic`：主题名。
- `updatedAt`：最近一次更新时间。
- `lastRun`：本次执行的统计（`downloaded` / `skipped` / `duplicates`）。
- `downloaded`：跨多次执行累计的下载列表（每条含 `filename`、`pinUrl`、`imageUrl`、`originalUrl`、`title`、`description`、`bytes`、`sha256`、`width`、`height`、`status`）。
- `skipped`：被跳过的候选（不是原图、HEAD 失败、下载失败等）及原因。
- `duplicates`：本次发现的重复原图。

### `captions.docx` 内容

- 标题：`{主题} 抖音文案`
- 使用说明（加粗）
- 3 套文案：头像/壁纸向、合集种草向、互动收藏向
- 每套文案后附带话题标签，例如 `#labubu #拉布布 #壁纸 #头像 #潮玩`
- 发布备注（人工筛选建议）

> 文案是草稿，请在发布前结合图片内容、版权状态和账号语气做人工筛选。

---

## 常见问题 / Troubleshooting

- **首次运行弹出 Chromium 登录窗口**
  正常现象。在打开的浏览器中完成登录，脚本会检测到登录成功后继续；或登录后回到终端按回车继续。登录态会保存到 `.auth/pinterest-state.json`，下次自动复用。

- **出现 `NODE_TLS_REJECT_UNAUTHORIZED` 警告**
  终端执行 `unset NODE_TLS_REJECT_UNAUTHORIZED` 后重试。`package.json` 的脚本已默认设置 `NODE_TLS_REJECT_UNAUTHORIZED=1`，通常无需手动处理。

- **`discover` 报错 `Missing FIRECRAWL_API_KEY`**
  在项目根目录新建 `.env` 并写入 `FIRECRAWL_API_KEY=...`，或临时 `export FIRECRAWL_API_KEY=...`。

- **抓不到图 / 总是跳过**
  Pinterest 可能要求登录或触发反爬：
  1. 先执行一次 `npm run collect -- --topic <topic>` 完成登录。
  2. 适当增加 `--max-scrolls` 与 `--scroll-delay-ms`（如 `--max-scrolls 60 --scroll-delay-ms 2500`）。

- **Firecrawl 搜索失败被跳过**
  `discover` 会对 Firecrawl 搜索做 3 次重试；仍失败时会回退到内置的 `fallbackTopics` 主题列表（如 wallpaper 类的 `labubu wallpaper`、`coquette wallpaper` 等）。

---

## 注意事项 / Notes

- 本项目仅供个人学习与素材整理使用，请遵守 Pinterest 的使用条款与目标国家/地区的版权法规。
- 不要将 `outputs/` 下的图片用于商业用途，除非你已确认授权状态。
- `.env`、`.auth/pinterest-state.json`、`outputs/` 已被 `.gitignore` 忽略，避免敏感信息泄漏。

---

## License

[MIT](./LICENSE)
