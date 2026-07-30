import { chromium } from 'playwright';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';

const AUTH_PATH = '.auth/pinterest-state.json';
const OUTPUT_ROOT = 'outputs';
const DEFAULT_LIMIT = 40;
const DEFAULT_MAX_SCROLLS = 30;
const DEFAULT_SCROLL_DELAY_MS = 1800;
const LOGIN_WAIT_TIMEOUT_MS = 5 * 60 * 1000;
const LOGIN_CHECK_INTERVAL_MS = 2000;

export async function collectPinterest(options) {
  const topic = slugify(options.topic || topicFromUrl(options.url));

  if (!topic) {
    throw new Error('Pass --topic <name>, or pass a Pinterest URL that contains a usable topic.');
  }

  const limit = numberOption(options.limit, DEFAULT_LIMIT);
  const maxScrolls = numberOption(options.maxScrolls, DEFAULT_MAX_SCROLLS);
  const scrollDelayMs = numberOption(options.scrollDelayMs, DEFAULT_SCROLL_DELAY_MS);
  const outputDir = path.join(OUTPUT_ROOT, topic);
  const imageDir = path.join(outputDir, 'images');

  await mkdir(imageDir, { recursive: true });
  console.log(`Topic: ${options.topic || topic}`);
  console.log(`Limit: ${limit}`);
  console.log(`Output: ${path.resolve(outputDir)}`);

  const ownsBrowser = !options.browser;
  const browser = options.browser || await chromium.launch({ headless: false });
  const context = await newContext(browser);
  const page = await context.newPage();

  try {
    const targetUrl = options.url || pinterestSearchUrl(options.topic);
    console.log(`Opening: ${targetUrl}`);
    await gotoWithRetry(page, targetUrl);
    await ensureLoggedIn(page, context);
    console.log('Re-opening target page with saved session...');
    await gotoWithRetry(page, targetUrl);

    const existing = await readExistingMetadata(outputDir);
    const existingOriginals = new Set(existing.downloaded.map((item) => item.originalUrl));
    console.log('Collecting visible image candidates...');
    const candidates = await collectCandidates(page, {
      limit,
      maxScrolls,
      scrollDelayMs
    });
    console.log(`Found ${candidates.length} image candidates. Verifying original images...`);

    const run = {
      topic,
      inputUrl: options.url || null,
      limit,
      startedAt: new Date().toISOString(),
      downloaded: [],
      skipped: [],
      duplicates: []
    };

    const seenOriginals = new Set(existingOriginals);
    let nextIndex = existing.downloaded.length + 1;

    for (const [index, candidate] of candidates.entries()) {
      const originalUrl = await resolveOriginalUrl(candidate.imageUrl);
      if (!originalUrl) {
        run.skipped.push({ ...candidate, reason: 'not_pinimg_candidate' });
        continue;
      }

      const verified = await verifyImageUrl(originalUrl);
      if (!verified.ok) {
        run.skipped.push({ ...candidate, originalUrl, reason: 'original_unavailable' });
        continue;
      }

      if (seenOriginals.has(originalUrl)) {
        run.duplicates.push({ ...candidate, originalUrl, reason: 'duplicate_original_url' });
        continue;
      }

      const ext = extensionFromContentType(verified.contentType) || extensionFromUrl(originalUrl) || '.jpg';
      const filename = `${String(nextIndex).padStart(3, '0')}${ext}`;
      const filePath = path.join(imageDir, filename);
      console.log(`Downloading ${run.downloaded.length + 1}/${limit}: ${filename}`);
      const download = await downloadImage(originalUrl, filePath);

      if (!download.ok) {
        run.skipped.push({ ...candidate, originalUrl, reason: 'download_failed' });
        continue;
      }

      run.downloaded.push({
        filename,
        pinUrl: candidate.pinUrl,
        imageUrl: candidate.imageUrl,
        originalUrl,
        title: candidate.title,
        description: candidate.description,
        bytes: download.bytes,
        sha256: download.sha256,
        width: candidate.width,
        height: candidate.height,
        status: 'downloaded'
      });

      seenOriginals.add(originalUrl);
      nextIndex += 1;

      if (run.downloaded.length >= limit) {
        break;
      }

      if ((index + 1) % 20 === 0) {
        console.log(`Checked ${index + 1}/${candidates.length} candidates...`);
      }
    }

    await writeOutputs(outputDir, topic, existing, run);
    printSummary(outputDir, run);
    return { topic, outputDir: path.resolve(outputDir), run };
  } finally {
    await context.storageState({ path: AUTH_PATH });
    await context.close();
    if (ownsBrowser) {
      await browser.close();
    }
  }
}

export function parseArgs(args) {
  const options = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) {
      continue;
    }

    const key = arg.slice(2);
    const values = [];

    while (args[index + 1] && !args[index + 1].startsWith('--')) {
      values.push(args[index + 1]);
      index += 1;
    }

    if (values.length === 0) {
      options[key] = true;
      continue;
    }

    options[key] = values.join(' ');
  }

  return options;
}

async function gotoWithRetry(page, url, attempts = 3) {
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      console.log(`Navigating (${attempt}/${attempts})...`);
      await page.goto(url, { waitUntil: 'commit', timeout: 60000 });
      await page.waitForTimeout(3000);
      console.log(`Current page: ${page.url()}`);
      return;
    } catch (error) {
      lastError = error;
      if (attempt === attempts) {
        break;
      }

      console.log(`Navigation failed, retrying (${attempt}/${attempts})...`);
      await page.waitForTimeout(2000 * attempt);
    }
  }

  throw lastError;
}

function numberOption(value, fallback) {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function main() {
  await collectPinterest(parseArgs(process.argv.slice(2)));
}

function pinterestSearchUrl(topic) {
  return `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(topic)}`;
}

function topicFromUrl(url) {
  if (!url) {
    return '';
  }

  try {
    const parsed = new URL(url);
    const query = parsed.searchParams.get('q');
    return query || '';
  } catch {
    return '';
  }
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/https?:\/\//g, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function newContext(browser) {
  await mkdir(path.dirname(AUTH_PATH), { recursive: true });

  const hasState = await fileExists(AUTH_PATH);
  if (!hasState) {
    return browser.newContext({
      viewport: { width: 1440, height: 1200 }
    });
  }

  try {
    return await browser.newContext({
      storageState: AUTH_PATH,
      viewport: { width: 1440, height: 1200 }
    });
  } catch (error) {
    console.log(`Saved session is invalid, starting fresh: ${error.message}`);
    return browser.newContext({
      viewport: { width: 1440, height: 1200 }
    });
  }
}

async function fileExists(filePath) {
  try {
    await readFile(filePath);
    return true;
  } catch {
    return false;
  }
}

async function ensureLoggedIn(page, context) {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(2500);

  if (await appearsLoggedOut(page)) {
    console.log('Pinterest may require login. Please log in in the opened browser window.');
    console.log('The collector will continue automatically after login is detected.');
    console.log('You can also return here and press Enter after the Pinterest page loads.');
    await waitForLoginOrEnter(page);
    await context.storageState({ path: AUTH_PATH });
    console.log(`Saved browser session to ${AUTH_PATH}`);
  } else {
    console.log('Pinterest session looks active.');
  }
}

async function appearsLoggedOut(page) {
  const loginSignals = await page.locator('text=/Log in|Login|Sign up|Continue with Google/i').count();
  const images = await page.locator('img[src*="pinimg.com"]').count();
  return loginSignals > 0 && images < 5;
}

async function waitForLoginOrEnter(page) {
  const startedAt = Date.now();
  const enterHandle = createEnterHandle();

  try {
    while (Date.now() - startedAt < LOGIN_WAIT_TIMEOUT_MS) {
      if (!(await appearsLoggedOut(page))) {
        console.log('Login detected. Continuing collection...');
        return;
      }

      const result = await Promise.race([
        enterHandle.promise.then(() => 'enter'),
        page.waitForTimeout(LOGIN_CHECK_INTERVAL_MS).then(() => 'timeout')
      ]);

      if (result === 'enter') {
        console.log('Continuing after Enter...');
        return;
      }
    }

    throw new Error('Timed out waiting for Pinterest login. Run the command again after logging in.');
  } finally {
    enterHandle.cancel();
  }
}

function createEnterHandle() {
  if (!process.stdin.isTTY) {
    return { promise: new Promise(() => {}), cancel() {} };
  }

  process.stdin.setEncoding('utf8');
  process.stdin.resume();

  let resolveFn;
  const promise = new Promise((resolve) => {
    resolveFn = resolve;
  });

  const onData = () => {
    process.stdin.pause();
    resolveFn();
  };

  process.stdin.once('data', onData);

  return {
    promise,
    cancel() {
      process.stdin.removeListener('data', onData);
      process.stdin.pause();
    }
  };
}

async function collectCandidates(page, settings) {
  const candidatesByImage = new Map();
  let stagnantScrolls = 0;
  const candidateTarget = Math.max(settings.limit * 3, settings.limit + 20);

  for (let scroll = 0; scroll < settings.maxScrolls; scroll += 1) {
    const beforeCount = candidatesByImage.size;
    const batch = await extractVisibleCandidates(page);

    for (const item of batch) {
      if (!item.imageUrl || !item.imageUrl.includes('i.pinimg.com')) {
        continue;
      }
      if (!candidatesByImage.has(item.imageUrl)) {
        candidatesByImage.set(item.imageUrl, item);
      }
    }

    const originals = Array.from(candidatesByImage.values()).filter((item) => {
      return toOriginalUrl(item.imageUrl);
    });
    console.log(
      `Scroll ${scroll + 1}/${settings.maxScrolls}: ${candidatesByImage.size} candidates, ${originals.length} original-url candidates`
    );

    if (originals.length >= candidateTarget) {
      break;
    }

    stagnantScrolls = candidatesByImage.size === beforeCount ? stagnantScrolls + 1 : 0;
    if (stagnantScrolls >= 5) {
      break;
    }

    await page.mouse.wheel(0, 1800);
    await page.waitForTimeout(settings.scrollDelayMs);
  }

  return Array.from(candidatesByImage.values());
}

async function extractVisibleCandidates(page) {
  return page.evaluate(() => {
    const images = Array.from(document.querySelectorAll('img'));
    return images.map((img) => {
      const link = img.closest('a[href*="/pin/"]');
      const srcset = img.getAttribute('srcset') || '';
      const srcsetUrls = srcset
        .split(',')
        .map((part) => part.trim().split(/\s+/)[0])
        .filter(Boolean);
      const imageUrl = srcsetUrls.at(-1) || img.currentSrc || img.src || '';
      const title = img.getAttribute('alt') || img.getAttribute('title') || '';

      return {
        imageUrl,
        pinUrl: link ? new URL(link.getAttribute('href'), location.origin).href : '',
        title,
        description: title,
        width: img.naturalWidth || img.width || null,
        height: img.naturalHeight || img.height || null
      };
    });
  });
}

async function resolveOriginalUrl(imageUrl) {
  const originalUrl = toOriginalUrl(imageUrl);
  return originalUrl || null;
}

function toOriginalUrl(imageUrl) {
  if (!imageUrl) {
    return '';
  }

  let parsed;
  try {
    parsed = new URL(imageUrl);
  } catch {
    return '';
  }

  if (parsed.hostname !== 'i.pinimg.com') {
    return '';
  }

  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 4) {
    return '';
  }

  if (parts[0] === 'originals') {
    return parsed.href;
  }

  const sizePattern = /^(?:\d+x|x\d+|\d+x\d+|[a-z]+\d*x?\d*)$/i;
  if (!sizePattern.test(parts[0])) {
    return '';
  }

  const originalPath = ['originals', ...parts.slice(1)].join('/');
  return `${parsed.origin}/${originalPath}`;
}

async function verifyImageUrl(url) {
  const head = await probeImage(url, 'HEAD');
  if (head.ok) {
    return head;
  }

  // 某些 CDN/服务器不支持 HEAD（返回 405/403），回退到 GET
  return probeImage(url, 'GET');
}

async function probeImage(url, method) {
  try {
    const response = await fetch(url, { method, redirect: 'follow' });
    const contentType = response.headers.get('content-type') || '';
    return {
      ok: response.ok && contentType.startsWith('image/'),
      contentType
    };
  } catch {
    return { ok: false, contentType: '' };
  }
}

async function downloadImage(url, filePath) {
  let writable;
  try {
    const response = await fetch(url);
    if (!response.ok || !response.body) {
      return { ok: false };
    }

    const hash = createHash('sha256');
    let bytes = 0;
    writable = createWriteStream(filePath);
    const reader = response.body.getReader();

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      hash.update(value);
      bytes += value.byteLength;
      if (!writable.write(value)) {
        await new Promise((resolve) => writable.once('drain', resolve));
      }
    }

    writable.end();
    await new Promise((resolve, reject) => {
      writable.on('finish', resolve);
      writable.on('error', reject);
    });

    return { ok: true, bytes, sha256: hash.digest('hex') };
  } catch {
    if (writable) {
      writable.destroy();
    }
    await safeUnlink(filePath);
    return { ok: false };
  }
}

async function safeUnlink(filePath) {
  try {
    await unlink(filePath);
  } catch {
    // 文件可能不存在，忽略错误
  }
}

function extensionFromContentType(contentType) {
  const known = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif'
  };
  return known[contentType.split(';')[0].toLowerCase()] || '';
}

function extensionFromUrl(url) {
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    return ext && ext.length <= 6 ? ext : '';
  } catch {
    return '';
  }
}

async function readExistingMetadata(outputDir) {
  try {
    const metadata = JSON.parse(await readFile(path.join(outputDir, 'metadata.json'), 'utf8'));
    return {
      downloaded: Array.isArray(metadata.downloaded) ? metadata.downloaded : [],
      skipped: Array.isArray(metadata.skipped) ? metadata.skipped : [],
      duplicates: Array.isArray(metadata.duplicates) ? metadata.duplicates : []
    };
  } catch {
    return { downloaded: [], skipped: [], duplicates: [] };
  }
}

async function writeOutputs(outputDir, topic, existing, run) {
  const downloaded = [...existing.downloaded, ...run.downloaded];
  const skipped = [...existing.skipped, ...run.skipped];
  const duplicates = [...existing.duplicates, ...run.duplicates];
  const metadata = {
    topic,
    updatedAt: new Date().toISOString(),
    lastRun: run,
    downloaded,
    skipped,
    duplicates
  };

  await writeFile(path.join(outputDir, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  await writeFile(path.join(outputDir, 'sources.csv'), csvFor(downloaded));
  await writeFile(path.join(outputDir, 'captions.docx'), await captionsDocxFor(topic));
}

function csvFor(items) {
  const header = 'filename,pin_url,image_url,original_url,title,description,status';
  const rows = items.map((item) => [
    item.filename,
    item.pinUrl,
    item.imageUrl,
    item.originalUrl,
    item.title,
    item.description,
    item.status
  ].map(csvCell).join(','));

  return `${[header, ...rows].join('\n')}\n`;
}

function csvCell(value) {
  const text = String(value || '');
  return `"${text.replace(/"/g, '""')}"`;
}

async function captionsDocxFor(topic) {
  const displayTopic = topic.replace(/-/g, ' ');
  const tagTopic = displayTopic.replace(/\s+/g, '');
  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({
            text: `${displayTopic} 抖音文案`,
            heading: HeadingLevel.TITLE
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: '使用说明：以下文案是可编辑草稿，发布前请结合图片内容、版权状态和账号语气做人工筛选。',
                bold: true
              })
            ]
          }),
          ...captionBlock('文案 1：头像/壁纸向', [
            `这组 ${displayTopic} 真的很适合做头像和壁纸，软萌里带一点特别的小情绪。`,
            '喜欢这种风格的话可以先收藏，慢慢挑一张最顺眼的。'
          ], [`#${tagTopic}`, '#拉布布', '#壁纸', '#头像', '#潮玩']),
          ...captionBlock('文案 2：合集种草向', [
            `整理了一组 ${displayTopic} 灵感图，颜色、表情和氛围都很适合做日常素材参考。`,
            '不是那种一眼就腻的可爱，越看越有自己的小性格。'
          ], [`#${tagTopic}`, '#Labubu', '#灵感图', '#可爱壁纸', '#审美积累']),
          ...captionBlock('文案 3：互动收藏向', [
            `如果你也喜欢 ${displayTopic} 这种怪可爱的感觉，这组可以直接存下来慢慢看。`,
            '你最喜欢第几张？我感觉每一张都有点不一样的表情故事。'
          ], [`#${tagTopic}`, '#拉布布壁纸', '#潮玩分享', '#头像分享', '#抖音图文']),
          new Paragraph({ text: '发布备注', heading: HeadingLevel.HEADING_1 }),
          new Paragraph('1. 发布前先删除不合适或来源不清的图片。'),
          new Paragraph('2. 文案里的主题词可以改成更口语的中文表达。'),
          new Paragraph('3. 如果图片用于商业用途，请先确认授权和平台规则。')
        ]
      }
    ]
  });

  return Packer.toBuffer(doc);
}

function captionBlock(title, lines, tags) {
  return [
    new Paragraph({ text: title, heading: HeadingLevel.HEADING_1 }),
    ...lines.map((line) => new Paragraph(line)),
    new Paragraph({
      children: [
        new TextRun({
          text: tags.join(' '),
          bold: true
        })
      ]
    })
  ];
}

function printSummary(outputDir, run) {
  console.log('');
  console.log('Collection complete.');
  console.log(`Output: ${path.resolve(outputDir)}`);
  console.log(`Downloaded originals: ${run.downloaded.length}`);
  console.log(`Skipped: ${run.skipped.length}`);
  console.log(`Duplicates: ${run.duplicates.length}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
