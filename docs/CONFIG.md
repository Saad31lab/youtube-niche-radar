# Configuration reference

All settings live in `research/niche_config.json`. The tool creates it from `research/niche_config.example.json` on first start, and it is never committed. Every top-level key that does not start with `_` is one niche; the key is what you pass on the command line (`node research/daily.mjs example`).

The dashboard's Settings tab and **+ Add a niche** form edit the common fields. Edit the file directly for the rest.

## Default filters

`_filters_default` applies to every niche. A niche can override any of these in its own `filters` block. (`priority_hours` and `views_max` are in the example file for older tooling; the current run does not use them.)

| Field | Default | Meaning |
|---|---|---|
| `timeframe_days` | 7 | Only videos uploaded in the last N days count as fresh |
| `views_min` | 10000 | Minimum views for a video to count as a breakout |
| `subs_max` | 10000 | Maximum subscribers for a "small channel" |
| `subs_cap` | 5 × `subs_max` | Videos from channels above this do not count as small-channel candidates (watchlist channels always count) |

## Niche fields

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | Your channel's display name |
| `handle` | yes | Your channel's @handle |
| `profile_id` | yes | The ixBrowser profile logged in to this channel (choose it in Settings) |
| `channel_id` | no | `UC…` id; left empty, it is looked up from the handle on the first run and saved |
| `seed_keywords` | yes | 5–8 search words for YouTube Studio Research and YouTube search |
| `languages` | no | `["English"]` by default. Each extra language adds Studio searches with the first 3 keywords and a language check, which makes the run longer |
| `watchlist` | no | Competitor channels: `[{ "name": "…", "handle": "@…" }]`. A `UC…` id also works as `handle` |
| `filters` | no | Overrides for the default filters above |
| `formats` | no | Known title formats, `[{ "id", "name", "match": "<regex>", "thumbnail": "<notes>" }]`; videos whose title matches are grouped under that format |
| `ignore_channels` | no | Channel names to leave out of results |
| `disqualify` | no | `{ "<label>": "<regex>", … }`. A video whose title matches any regex is dropped. `skip_words` is the usual label |
| `ctr_baseline` | no | Your usual CTR, used to judge your own uploads |
| `skip_own_analytics` | no | `true` skips reading your own uploads in Studio |
| `deep_checks` | no | How many top candidates to open in detail (default 5) |
| `close_after_run` | no | `false` keeps the browser profile open after a run |

Regex values are JavaScript regular expressions written as JSON strings, so a backslash is written twice (`"\\bGTA\\b"`).

## True-crime style

Set `"style": "killer"` for niches where the subject of a video is a person (see the `truecrime` example). The run then reads each channel's Popular tab, skips transcripts, and adds these checks:

| Field | Default | Meaning |
|---|---|---|
| `must_match` | none | Regex a title must match to count as in the niche |
| `famous_seed` | `[]` | Well-known names to check on YouTube: biggest video ever and views this month |
| `famous_alias` | `{}` | Other spellings or nicknames per name: `{ "Name": ["alias", …] }` |
| `famous_checks` | 14 | How many famous names to search |
| `title_phrases` | `[]` | Phrases to test as exact YouTube searches |
| `phrase_checks` | 14 | How many phrases to search |
| `phrase_context` | `"true crime"` | Word added to a phrase search when the phrase alone is too broad |
| `power_words` | built-in list | Comma-separated words whose effect on views is measured |
| `discovery_queries` | built-in list | Extra searches used to find new channels |
| `copy_channel_checks` | 24 | Small channels to open when looking for a style to copy |
| `copy_max_videos` | 80 | Skip channels with more videos than this |
| `copy_hit_views` | `views_min` | Views a video needs to count as a hit on such a channel |
| `copy_skip_words` | built-in list | Regex for channels not worth copying (news clips, bodycam, …) |
| `boom_views` | 5 × `views_min` | Views at which one video on a new channel counts as a boom |
| `popular_channels_max` | 20 | Channels whose Popular tab is read |
| `thumb_max` | 340 | Most thumbnails to read in one run |

Famous names and title phrases are searched once a week and reused in between. Run `node research/daily.mjs <niche> --full` to redo them today. The saved results are in `research/data/<niche>/weekly_checks.json`.

## News check

A `news` block turns on the **In the news** tab. It needs no browser for the news part; the names it finds are then searched on YouTube during the run.

| Field | Meaning |
|---|---|
| `enabled` | `true` to run it |
| `days` | How far back to read headlines |
| `subjects` | Words that describe the person (`"serial killer"`, `"killer"`) |
| `triggers` | `{ "<event type>": ["search words", …] }`, for example `"Court": ["found guilty", "verdict"]` |
| `outlets` | Outlets that count as big; `"New York Times\|NYT"` lists alternative spellings |
| `min_outlets` | A name covered by at least this many big outlets is marked BREAKING |
| `max_names` | Most names to keep |
| `skip_words` | Regex for headlines to ignore (games, films, trailers) |
| `ignore_names` | Names to never show |
| `youtube_checks` | How many names to search on YouTube (default 8) |
| `channel_checks` | How many channel pages to open for those names (default 8) |

Run `node research/news.mjs <niche>` to test the news check on its own.
