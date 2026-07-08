# Pinterest Material Collector

Local semi-automatic Pinterest material collector for topic-based short-video workflows.

## Install

```bash
npm install
npx playwright install chromium
```

## Usage

Collect from a Pinterest search topic:

```bash
npm run collect -- --topic labubu --limit 40
```

Use quotes for multi-word topics:

```bash
npm run collect -- --topic "labubu wallpaper" --limit 40
```

Collect from a specific Pinterest URL and store under a topic folder:

```bash
npm run collect -- --url "https://www.pinterest.com/pin/838654761900839530/" --topic labubu --limit 40
```

The first run opens Chromium. Log in manually if Pinterest asks. The browser session is saved to `.auth/pinterest-state.json` and reused on later runs.

Discover current topics with Firecrawl, then collect each selected topic:

```bash
npm run discover -- --category wallpaper --limit-topics 5 --images-per-topic 30
```

Preview discovered topics without downloading:

```bash
npm run discover -- --category wallpaper --limit-topics 5 --dry-run
```

For repeated topics, the discover command writes `outputs/topic-index.json` and skips topics collected in the last 7 days. Use `--force` to collect repeated topics anyway:

```bash
npm run discover -- --category wallpaper --limit-topics 5 --images-per-topic 30 --force
```

Firecrawl requires a local API key. Put it in `.env`:

```env
FIRECRAWL_API_KEY=your_key_here
```

If your shell prints a `NODE_TLS_REJECT_UNAUTHORIZED` warning, clear the unsafe environment variable:

```bash
unset NODE_TLS_REJECT_UNAUTHORIZED
```

## Output

```text
outputs/
  topic-index.json
  labubu/
    images/
    sources.csv
    metadata.json
    captions.docx
```

The collector only saves verified `i.pinimg.com/originals/...` images by default. Preview and thumbnail images are skipped and recorded in `metadata.json`.

`captions.docx` contains editable Chinese Douyin copy drafts for the collected topic.
