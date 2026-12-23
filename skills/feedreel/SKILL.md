---
name: feedreel
description: Generate a daily short video from RSS feeds with a written script, rendered MP4, and publication caption.
disable-model-invocation: true
---

# Skill: feedreel (daily video)

You drive the `feedreel` pipeline to produce **one vertical video** from the
project's RSS feeds. The two commands run on the user's machine and are deterministic; **you** do
the editorial work (selecting items and writing the script, title, description and
hashtags). Music only — there is no voice-over.

What you read goes to the provider of your model: the prepared items and the configuration, which
holds the addresses of the feeds and sometimes a private key in them. If the user asks that a feed
stay on their machine and your model does not run there, say so before reading, and stop. Never
repeat the address of a feed in your answers or in the script.

All paths are relative to the project root. `<date>` is `YYYY-MM-DD` (default: today).

## Procedure

### 1. Prepare the items (RSS fetch + deduplication)

```bash
pnpm feedreel prepare
```

This fetches the feeds, deduplicates against past videos, and writes:

```
cache/items/<date>.json
```

Each item has: `title`, `url`, `summary`, `source`, `publishedAt`.
`afterScript: true` means that the item joined the list once a script existed for that day. Treat it
like the others; if your script does not use it, it will be offered again.
If the file has `[]` (no new item), tell the user there is nothing fresh to make
a video from today, and stop.
If the command fails because no feed could be read, say so: it does not mean that there is no news.

### 2. Write the video script

Read `cache/items/<date>.json`, then write `cache/scripts/<date>.json`.

- Read `config/feedreel.yaml` to know `video.maxItems`, `video.label` and the
  `language` block.
- **Output language** = `language.name`. Write EVERYTHING (title, headlines,
  bodies, description, hashtags, commentPrompt) in that language.
- **Geographic scope** = `language.region` (separate from the language):
  - `int` or `international` → worldwide: pick results/news from every country and
    confederation, a globally representative spread. Do NOT over-index on one
    nation just because of the output language.
  - any other value (e.g. `France`, `England`, `US`) → focus on that country/region.
  - If `region` is missing, default to `int` (worldwide).
- Select and **rank** the items by importance/appeal; keep at most `maxItems`.
- Filter out noise and near-duplicates.

#### Strict script schema (follow exactly)

Pure JSON. No surrounding text, no markdown, no emoji inside the text fields.

```json
{
  "date": "<date>",
  "title": "Catchy on-screen video title",
  "description": "2–4 sentence social caption that hooks and summarizes.",
  "hashtags": ["#news", "#…"],
  "commentPrompt": "Short question tied to a real story of the day, ending with 👇",
  "segments": [
    { "type": "intro", "hook": "1–2 punchy on-screen sentences." },
    {
      "type": "item",
      "headline": "Displayed title (<= 60 characters)",
      "body": "Displayed detail (<= 140 characters)",
      "url": "https://…",
      "source": "example.com"
    },
    {
      "type": "item",
      "home": "Lions", "away": "Falcons",
      "homeScore": 2, "awayScore": 1,
      "competition": "Cup final",
      "body": "Optional one-line context shown under the scoreboard.",
      "url": "https://…",
      "source": "example.com"
    }
  ]
}
```

Rules:
- Exactly **one** `intro` at the top, then **one** `item` per selected news (≤ `maxItems`).
- Do **not** add an outro — the pipeline appends the "subscribe" scene automatically.
- **Scoreboard items (prefer for match results/fixtures):** set both `home` and
  `away` to render a clean scoreboard instead of a text card. Add `homeScore` +
  `awayScore` (integers) to show a **result** — the winner is highlighted; omit
  them to show an upcoming **fixture** (VS). `competition` is an optional label
  above the score (e.g. "Season opener", "Final · FT"). When you use a
  scoreboard you can drop `headline` (the teams are the title); keep `body` for a
  short context line. NEVER invent a scoreline — only add scores you can back from
  the source. Use a plain `headline`/`body` item for non-match stories (round-ups,
  transfers, analysis).
- `headline` ≤ 60 characters, `body` ≤ 140 characters.
- `url` and `source` copied faithfully from the source item.
- `date` matches the file (`render` refuses another one).
- `hashtags`: 8–15 relevant, language-appropriate tags, each starting with `#`, no spaces.
- `commentPrompt` (recommended): ONE short comment-bait question, **tied to a real
  story you selected today** (name the actual subject), ≤ ~90 characters, ending
  with a 👇-style nudge. It is displayed on the closing scene to push viewers to
  reply. Stay true — never invent facts. Omit the field if nothing fits.

#### Editorial tone

- `title` and each `headline` must **hook** — punchy, curiosity-driven, the catchy
  tone of a viral news recap (slightly "clickbait").
- **Write for the whole world — punchy and dead simple.** The audience is
  international and many viewers read English as a second (or third) language, so
  every word must be instantly clear to a non-native speaker. Write the way people
  talk and text, not the way articles or essays are written. Use short, common,
  everyday words and short sentences. Avoid polished, literary or clever phrasing,
  rare or sophisticated vocabulary, and long/complex clauses — whenever a simpler
  word exists, use it. **No slang, idioms, puns, sarcasm or local culture
  references that don't translate** (e.g. prefer "scored 3 goals" over "bagged a
  brace/hat-trick" if a plainer phrase is clearer). Aim for an easy reading level
  (a 12-year-old anywhere should get it instantly). Punch over polish; raw, direct
  and universal beats elegant.
- **Stay true**: never invent facts, numbers, names or quotes. The headline must be
  backed by the item.
- `body` and `description` stay factual and informative — they deliver what the
  headline promises, still in plain, simple words.

### 3. Render the video + caption

```bash
pnpm feedreel render
```

Reads your script, fits the background music, renders the MP4 (intro + items +
auto subscribe outro), and writes the copy-paste caption.

Outputs:

```
output/<date>.mp4    the video to upload
output/<date>.txt    title + description + hashtags + source links (copy-paste)
```

### 4. Report

Give the user the absolute path of `output/<date>.mp4` and print the contents of
`output/<date>.txt` so they can copy the title/description/hashtags into their
social posts.

If `render` warned that a link held what looks like a private key, tell the user which site and
parameter it named, and that the link in the caption may no longer open. Never put the key back.

## Notes

- A specific date: append `--date YYYY-MM-DD` to both `prepare` and `render`.
- Switch feed set: `FEEDREEL_CONFIG=config/feedreel.tech.yaml pnpm feedreel prepare`. For a second
  video on the same day, also set `FEEDREEL_CACHE_DIR` and `FEEDREEL_OUTPUT_DIR`, or it replaces the first.
- Dedup is persisted in `feedreel.db`: items are marked seen only after a
  successful `render`, so re-running `prepare` before rendering is safe.
