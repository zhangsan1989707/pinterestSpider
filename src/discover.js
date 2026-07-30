import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { collectPinterest, parseArgs } from './collect.js';

const TOPIC_INDEX_PATH = 'outputs/topic-index.json';
const DEFAULT_LIMIT_TOPICS = 5;
const DEFAULT_IMAGES_PER_TOPIC = 30;
const DEFAULT_SKIP_DAYS = 7;
const FIRECRAWL_TIMEOUT_MS = 25000;
const FIRECRAWL_RETRIES = 3;

async function main() {
  await loadDotEnv();

  const options = parseArgs(process.argv.slice(2));
  const category = String(options.category || options.topic || '').trim();
  if (!category) {
    throw new Error('Pass --category <name>, for example --category wallpaper.');
  }

  const apiKey = process.env.FIRECRAWL_API_KEY;
  if (!apiKey) {
    throw new Error('Missing FIRECRAWL_API_KEY. Put it in .env or export it in your shell.');
  }

  const limitTopics = numberOption(options['limit-topics'], DEFAULT_LIMIT_TOPICS);
  const imagesPerTopic = numberOption(options['images-per-topic'], DEFAULT_IMAGES_PER_TOPIC);
  const skipDays = numberOption(options['skip-days'], DEFAULT_SKIP_DAYS);
  const force = Boolean(options.force);
  const dryRun = Boolean(options['dry-run']);

  await mkdir(path.dirname(TOPIC_INDEX_PATH), { recursive: true });
  const index = await readTopicIndex();
  const discovered = await discoverTopics(apiKey, category, limitTopics * 3);
  const selected = selectFreshTopics(discovered, index, { limitTopics, skipDays, force });

  if (selected.length === 0) {
    console.log('No fresh topics found. Use --force to collect repeated topics.');
    return;
  }

  console.log(`Selected ${selected.length} topics:`);
  for (const topic of selected) {
    console.log(`- ${topic.topic}`);
  }

  if (dryRun) {
    console.log('Dry run enabled. No images were collected.');
    return;
  }

  const browser = await chromium.launch({ headless: false });

  try {
    for (const topic of selected) {
      console.log('');
      console.log(`Collecting topic: ${topic.topic}`);
      try {
        const result = await collectPinterest({
          topic: topic.topic,
          limit: String(imagesPerTopic),
          browser
        });

        updateTopicIndex(index, topic, result);
      } catch (error) {
        console.error(`Failed to collect topic "${topic.topic}": ${error.message}`);
      }
      await writeTopicIndex(index);
    }
  } finally {
    await browser.close();
  }
}

async function loadDotEnv() {
  try {
    const env = await readFile('.env', 'utf8');
    for (const line of env.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) {
        continue;
      }

      const [key, ...rest] = trimmed.split('=');
      if (!process.env[key]) {
        process.env[key] = rest.join('=').replace(/^["']|["']$/g, '');
      }
    }
  } catch {
    // .env is optional.
  }
}

async function discoverTopics(apiKey, category, limit) {
  const year = new Date().getFullYear();
  const queries = [
    `site:trends.pinterest.com ${category} Pinterest trends`,
    `site:business.pinterest.com pinterest predicts ${category}`,
    `Pinterest ${category} trends ${year} aesthetic ideas`
  ];
  const found = [];

  for (const query of queries) {
    let results = [];
    try {
      results = await firecrawlSearch(apiKey, query);
    } catch (error) {
      console.log(`Search failed for this query: ${error.message}`);
      continue;
    }

    for (const item of results) {
      for (const topic of topicsFromResult(item, category)) {
        found.push({
          topic,
          category,
          sourceUrl: item.url || '',
          sourceTitle: item.title || ''
        });
      }
    }

    if (found.length >= limit) {
      break;
    }
  }

  const unique = uniqueTopics(found);
  if (unique.length > 0) {
    return unique.slice(0, limit);
  }

  console.log('Firecrawl search did not return usable topics. Using local fallback topics.');
  return fallbackTopics(category).slice(0, limit);
}

async function firecrawlSearch(apiKey, query) {
  console.log(`Searching trends: ${query}`);
  let lastError;

  for (let attempt = 1; attempt <= FIRECRAWL_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FIRECRAWL_TIMEOUT_MS);

    try {
      const response = await fetch('https://api.firecrawl.dev/v1/search', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          query,
          limit: 8,
          scrapeOptions: {
            formats: ['markdown'],
            onlyMainContent: true
          }
        }),
        signal: controller.signal
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Firecrawl search failed: ${response.status} ${body}`);
      }

      const payload = await response.json();
      return Array.isArray(payload.data) ? payload.data : [];
    } catch (error) {
      clearTimeout(timeout);
      lastError = error;
      const reason = error.cause?.message || error.message || String(error);
      console.log(`Firecrawl attempt ${attempt}/${FIRECRAWL_RETRIES} failed: ${reason}`);

      if (attempt < FIRECRAWL_RETRIES) {
        await delay(1500 * attempt);
      }
    }
  }

  throw lastError;
}

function topicsFromResult(item, category) {
  const text = [
    item.title,
    item.description,
    item.markdown
  ].filter(Boolean).join('\n');
  const phrases = new Set();
  const quoted = text.match(/["“][^"”]{3,60}["”]/g) || [];
  const urlTopic = topicFromUrl(item.url, category);

  if (urlTopic) {
    addTopic(phrases, urlTopic, category);
  }

  for (const phrase of quoted) {
    addTopic(phrases, cleanTopic(phrase, category), category);
  }

  for (const line of text.split(/\r?\n/)) {
    const cleaned = cleanTopic(line, category);
    addTopic(phrases, cleaned, category);
  }

  if (phrases.size === 0) {
    addTopic(phrases, `${category} aesthetic`, category);
    addTopic(phrases, `${category} wallpaper`, category);
  }

  return Array.from(phrases).slice(0, 6);
}

function topicFromUrl(url, category) {
  if (!url) {
    return '';
  }

  try {
    const parsed = new URL(url);
    const terms = parsed.searchParams.get('terms');
    if (!terms) {
      return '';
    }

    const cleaned = cleanTopic(terms, category);
    if (!cleaned || topicKey(cleaned) === topicKey(category)) {
      return '';
    }

    return topicKey(cleaned).includes(topicKey(category))
      ? cleaned
      : `${cleaned} ${category}`;
  } catch {
    return '';
  }
}

function cleanTopic(value, category) {
  const currentYear = String(new Date().getFullYear());
  return String(value || '')
    .replace(/^[#*\-\d.\s]+/, '')
    .replace(/["“”'`]/g, '')
    .replace(/\b(Pinterest|Predicts|trends?|ideas?|searches|popular|official|guide|report)\b/gi, '')
    .replace(new RegExp(`\\b${currentYear}\\b`, 'g'), '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || category;
}

function addTopic(set, topic, category) {
  if (!topic || topic.length < 3 || topic.length > 80) {
    return;
  }

  const words = topic.split(/\s+/);
  if (words.length < 2 || words.length > 7) {
    return;
  }

  if (topicKey(topic) === topicKey(category)) {
    return;
  }

  set.add(topic.toLowerCase());
}

function uniqueTopics(items) {
  const seen = new Set();
  const output = [];

  for (const item of items) {
    const key = topicKey(item.topic);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    output.push(item);
  }

  return output;
}

function fallbackTopics(category) {
  const normalized = category.toLowerCase();
  const presets = {
    wallpaper: [
      'labubu wallpaper',
      'summer wallpaper aesthetic',
      'pink pilates princess wallpaper',
      'coquette wallpaper',
      'jellycat wallpaper',
      'chrome heart wallpaper',
      'clean girl wallpaper',
      'dopamine decor wallpaper',
      'matcha green wallpaper'
    ],
    beauty: [
      'summer shimmer makeup',
      'pistachio nails',
      'cherry cola lips',
      'clean girl makeup',
      'coquette nails'
    ],
    outfit: [
      'festival looks',
      'poet core outfit',
      'vamp romantic outfit',
      'coastal summer outfit',
      'office siren outfit'
    ]
  };
  const list = presets[normalized] || [
    `${category} aesthetic`,
    `${category} inspiration`,
    `${category} ideas`,
    `${category} moodboard`,
    `${category} style`
  ];

  return list.map((topic) => ({
    topic,
    category,
    sourceUrl: '',
    sourceTitle: 'local fallback'
  }));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function selectFreshTopics(topics, index, settings) {
  const selected = [];
  const now = Date.now();
  const skipMs = settings.skipDays * 24 * 60 * 60 * 1000;

  for (const topic of topics) {
    const key = topicKey(topic.topic);
    const existing = index.topics[key];
    const lastCollectedAt = existing?.lastCollectedAt ? Date.parse(existing.lastCollectedAt) : 0;

    if (!settings.force && lastCollectedAt && now - lastCollectedAt < skipMs) {
      console.log(`Skipping recent topic: ${topic.topic}`);
      continue;
    }

    selected.push(topic);
    if (selected.length >= settings.limitTopics) {
      break;
    }
  }

  return selected;
}

function updateTopicIndex(index, topic, result) {
  const key = topicKey(topic.topic);
  const previous = index.topics[key] || {};
  const now = new Date().toISOString();

  index.topics[key] = {
    key,
    topic: topic.topic,
    category: topic.category,
    sourceUrl: topic.sourceUrl,
    sourceTitle: topic.sourceTitle,
    firstCollectedAt: previous.firstCollectedAt || now,
    lastCollectedAt: now,
    runs: (previous.runs || 0) + 1,
    downloadedCount: (previous.downloadedCount || 0) + result.run.downloaded.length,
    outputDir: result.outputDir
  };
}

async function readTopicIndex() {
  try {
    const parsed = JSON.parse(await readFile(TOPIC_INDEX_PATH, 'utf8'));
    return { topics: parsed.topics || {} };
  } catch {
    return { topics: {} };
  }
}

async function writeTopicIndex(index) {
  await writeFile(TOPIC_INDEX_PATH, `${JSON.stringify(index, null, 2)}\n`);
}

function topicKey(topic) {
  return String(topic || '')
    .toLowerCase()
    .replace(/\b(wallpapers|wallpaper)\b/g, 'wallpaper')
    .replace(/\b(ideas|idea)\b/g, 'idea')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-');
}

function numberOption(value, fallback) {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
