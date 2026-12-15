# How a run works

`research/daily.mjs <niche>` runs these stages in order. The dashboard shows the current stage while it runs, and `research/data/<niche>/run.log` keeps a line per step.

| Stage | What happens |
|---|---|
| Own channel and watchlist | Reads the latest uploads of your channel and each watchlist channel; notes new uploads and title changes since the previous run |
| Homepage | Refreshes the YouTube home feed a few times and reads the "Recently uploaded" and "New to you" filters |
| Studio Research | Reads YouTube Studio's Research feeds and searches each seed keyword, in every language in `languages` |
| Rank candidates | Keeps fresh videos from small channels that pass the filters, ranked by views per day and by how many sources they appeared in |
| Deep check | Opens the top candidates: real length, opening transcript (the hook), channel page and the channel's real age, then searches for copies of the same idea. Result: OPEN, CHECK or LATE |
| Own video analytics | Reads impressions, CTR and watch time of your recent uploads in Studio |
| In the news | Only with a `news` block: see below |
| Write report | Saves `report_<date>.json`, `report_latest.json` and `digest_<date>.txt` |

## Breakout statuses

- **OPEN**: the copy search found no other channel with the same idea. The idea is still free.
- **CHECK**: the search was unclear; look at it yourself (`yt_search.mjs`).
- **LATE**: other channels already made it.

## True-crime style (`"style": "killer"`)

When the subject of a video is a person, a channel's Oldest tab and video transcripts say little. These niches read each channel's Popular tab instead and add:

- **In the news**: Bing News RSS headlines from the last `days`, matched against your trigger words (verdict, execution date, arrest, cold case solved, parole, new documentary …). A name covered by at least `min_outlets` big outlets is BREAKING. Each name is then searched on YouTube to see whether creators already cover it and how those videos do.
- **Famous names**: for each name in `famous_seed`, the biggest video ever and the views this month. Searched once a week.
- **Title phrases and power words**: how far above the niche's usual views titles with a given word or phrase get, and whether exact-phrase searches really return videos. Phrase searches run once a week.
- **Channels to copy**: small channels where most videos get views (a style worth copying) and new channels where one video boomed.
- **Languages**: which languages bring views this week, on what size of channel, and whether a breaking name is already covered there. English videos with a translated title are counted apart, because they say nothing about demand in that language.
- **Thumbnails**: on macOS, the big words on each thumbnail and the face position are read with the system's own text and face recognition, and layouts that repeat on several channels are grouped into templates.

## What the tool does not do

It does not watch videos, read comments, or call the YouTube Data API. Numbers are what YouTube showed on the page during the run, so view counts are often rounded ("12K"). When a page did not load or a part failed, the report lists it under "Not checked" instead of filling in a guess.
