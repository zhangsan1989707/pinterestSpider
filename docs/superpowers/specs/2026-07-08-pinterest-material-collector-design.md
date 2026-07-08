# Pinterest Material Collector Design

## Goal

Build a local, semi-automatic Pinterest material collector for short-video publishing workflows.

The tool helps collect images for a named topic, such as `labubu`, and stores the images, source records, metadata, and editable Douyin copy in one folder per topic.

The first version favors stability, manual control, and image quality over full automation.

## Assumptions

- The user will run the tool locally.
- The user can manually log in to Pinterest in a browser opened by the tool.
- The tool will not store Pinterest account passwords.
- The tool will not bypass login challenges, CAPTCHA, two-factor checks, or rate limits.
- The tool will collect from pages the user intentionally opens or asks the tool to open.
- The tool should prefer fewer high-quality images over many low-quality thumbnails.

## Non-Goals

- Do not crawl Pinterest at full-site scale.
- Do not implement unattended high-volume scraping.
- Do not bypass Pinterest anti-abuse systems.
- Do not auto-post to Douyin.
- Do not remove watermarks or copyright notices.
- Do not download thumbnails as final images.

## Recommended Approach

Use Node.js with Playwright.

Pinterest is a dynamic website, so browser automation is more reliable than simple HTTP requests. Playwright also allows the user to manually log in once and reuse the saved browser session later.

The collector will support both topic and URL inputs, but its core behavior is collecting visible content from the active Pinterest page.

Example commands:

```bash
npm run collect -- --topic labubu --limit 40
npm run collect -- --url "https://www.pinterest.com/pin/838654761900839530/" --topic labubu --limit 40
```

## Login Flow

The tool uses saved browser state instead of saved passwords.

First run:

1. Open a Playwright browser.
2. Navigate to Pinterest.
3. Let the user manually log in.
4. Save authenticated browser state to `.auth/pinterest-state.json`.

Later runs:

1. Load `.auth/pinterest-state.json`.
2. Open Pinterest with the saved session.
3. If the session is expired, ask the user to log in again and overwrite the saved state.

`.auth/` must be ignored by Git if the project becomes a Git repository.

## Collection Flow

1. Parse CLI arguments.
2. Create or reuse a topic folder under `outputs/<topic>/`.
3. Open either:
   - the provided Pinterest URL, or
   - a Pinterest search page for the provided topic.
4. Slowly scroll the page until one of these happens:
   - enough valid original images are collected,
   - scrolling stops producing new candidates,
   - a configured maximum scroll count is reached.
5. Extract image candidates from visible page content:
   - image URL,
   - pin URL when available,
   - alt/title/description text when available,
   - width and height when available.
6. Resolve each candidate to a high-quality original image.
7. Verify the original image URL before downloading.
8. Download verified original images only.
9. Write source and metadata files.
10. Generate an editable `captions.md` file from simple local templates.

## Original Image Policy

Final images in `outputs/<topic>/images/` must be verified high-quality originals.

Rules:

- Do not save `236x`, `474x`, or similar thumbnail URLs as final images.
- Prefer `https://i.pinimg.com/originals/...` URLs.
- If the page exposes only `736x`, `1200x`, or another preview size, attempt to derive the matching `originals` URL and verify it with an HTTP request.
- If the original URL is unavailable, skip the image by default.
- Record skipped items in metadata with reason `original_unavailable`.
- Print a summary showing how many candidates were skipped because original images could not be verified.

A future optional flag may allow large previews as fallback:

```bash
--allow-large-preview
```

This fallback is out of scope for V1 and should default to off.

## Output Structure

For a topic named `labubu`, the tool creates:

```text
outputs/
  labubu/
    images/
      001.jpg
      002.jpg
    sources.csv
    metadata.json
    captions.md
```

`sources.csv` records a compact source table:

```text
filename,pin_url,image_url,original_url,title,description,status
```

`metadata.json` stores richer machine-readable details:

- topic,
- run timestamp,
- input URL if provided,
- limit,
- downloaded items,
- skipped items,
- skip reasons,
- original URL verification result.

`captions.md` contains editable Douyin copy templates for the topic:

```markdown
# labubu Douyin Copy

## Copy 1
This set of Labubu images is great for avatars, wallpapers, and visual inspiration.

#labubu #拉布布 #潮玩 #头像 #壁纸
```

V1 uses local templates only. AI-generated copy can be added later if needed.

## Deduplication

The tool should avoid duplicate downloads.

Deduplication keys:

- normalized original image URL,
- pin URL when available,
- image hash after download when practical.

If a duplicate is found, keep the first downloaded file and record the duplicate in metadata.

## Error Handling

Handle expected failures without stopping the whole run:

- expired login session,
- no images found on page,
- original image unavailable,
- image download failure,
- unsupported URL,
- output folder already exists.

The tool should print a concise final summary:

- downloaded count,
- skipped count,
- duplicate count,
- output folder path.

## Validation Criteria

V1 is complete when:

- First run opens a browser and lets the user manually log in.
- Second run reuses the saved login session.
- `--topic labubu --limit 10` creates `outputs/labubu/`.
- The tool downloads at least 10 valid images when the Pinterest page has enough eligible originals.
- Downloaded files are verified high-quality originals, not thumbnails.
- If original images cannot be verified, those candidates are skipped and recorded.
- `sources.csv` records each downloaded image's source.
- `metadata.json` records downloaded, skipped, and duplicate candidates.
- Re-running the collector does not endlessly duplicate the same images.

## Implementation Notes

- Keep the first version small and command-line based.
- Do not build a UI in V1.
- Keep selectors resilient by extracting from common image and link attributes rather than relying only on brittle class names.
- Use slow scroll pacing and conservative limits.
- Add `.auth/`, `outputs/`, and local environment files to `.gitignore` if a Git repository is initialized.
