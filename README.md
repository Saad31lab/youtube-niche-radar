# YouTube Niche Radar

Niche Radar is a daily research tool for YouTube channels. It reads YouTube and YouTube Studio through a logged-in browser profile, finds videos from small channels that are getting far more views than usual, and writes the result to a local dashboard: what broke out this week, which formats repeat across channels, which thumbnails are winning, and how your own recent uploads are doing.

It was built for faceless channels (history, finance, true crime and similar) where picking the right topic and title early matters more than anything else. Every niche is defined in one config file, so the same engine works for any topic.

> **Read-only.** Niche Radar opens pages and reads text. It never subscribes, likes, comments, uploads or changes settings.

## What a run gives you

One command (or the **Run research** button) produces a report for one niche:

| Dashboard tab | What it shows |
|---|---|
| Today | The pick to make next: title idea, length, thumbnail notes, with links to the videos behind it |
| Breakouts | Fresh videos from small channels that beat their channel's usual views, marked OPEN (nobody copied it yet), CHECK or LATE |
| Formats | Title patterns that work on several channels at once |
| Thumbnails | Thumbnails of the breakout videos side by side, with the big words and face position read on macOS |
| Channels | Your watchlist and new channels found during the run |
| My channel | Impressions, CTR and watch time of your recent uploads, read from YouTube Studio |
| Languages | Where the niche is getting views this week in other languages |
| In the news | Only for niches with a `news` block: names back in the news this week and whether YouTube already covers them |
| Settings | Edit the niche: keywords, competitors, filters, browser profile |

Each run also writes a short text digest, so you (or an AI assistant) can read the result without opening the full report.

## How it works

1. Opens your channel's browser profile through the [ixBrowser](https://www.ixbrowser.com/) Local API and connects to it with the Chrome DevTools Protocol.
2. Reads your channel, your competitor watchlist, the YouTube home feed and YouTube Studio's Research tab for your seed keywords (in each language you list).
3. Ranks fresh videos by views per day, channel size and how many sources they turned up in.
4. Opens the top candidates: length, the opening of the transcript, the channel's real age, and a search for copies of the same idea.
5. Reads the reach numbers of your own recent uploads in Studio.
6. Writes `research/data/<niche>/report_latest.json` and a digest, which the dashboard shows.

The niche with `"style": "killer"` (see the `truecrime` example) uses a person-focused version of the same run: news check, famous names, title phrases and channels to copy. More detail is in [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md).

## Prerequisites

| Need | Why |
|---|---|
| [Node.js](https://nodejs.org) 22 or newer | Runs the tool. No `npm install` is needed: there are no dependencies. |
| [ixBrowser](https://www.ixbrowser.com/) desktop app, a plan with the **Local API** | Niche Radar drives a browser profile through it. As far as we know the Local API is not in the free plan; check ixBrowser's current plans. |
| One ixBrowser profile per channel, logged in to YouTube | Use the Google account that has access to the channel, so YouTube Studio opens. |
| macOS (optional) | Thumbnail reading uses the text and face recognition built into macOS and needs the Xcode command line tools (`xcode-select --install`). On Windows and Linux everything else works and thumbnails are listed as "not checked". |

## Install and run

```bash
git clone https://github.com/Saad31lab/youtube-niche-radar.git
cd youtube-niche-radar
```

Start the dashboard:

```bash
node research/ui/server.mjs
```

Open http://localhost:4747. On macOS you can double-click `Start Niche Radar.command` instead; on Windows, `Start Niche Radar.bat`.

On first start the tool copies `research/niche_config.example.json` to `research/niche_config.json`. That file is yours and stays out of git.

### Set up your niche

1. Open the ixBrowser app and log in.
2. In the dashboard, pick the `example` niche (or click **+ Add a niche**).
3. In **Settings**, fill in your channel name and @handle, choose the ixBrowser profile that is logged in to that channel, add 5–8 search keywords and the @handles of competitor channels. Save.
4. Click **Run research**. A normal run takes about 10–15 minutes; a true-crime style run takes longer. Keep the ixBrowser window visible and do not click inside it while it runs.

### From the command line

```bash
node research/daily.mjs <niche>            # full run
node research/daily.mjs <niche> --quick    # shorter run: no extra languages, fewer deep checks
node research/daily.mjs <niche> --full     # true-crime style: redo the weekly checks today
node research/yt_search.mjs <niche> "query"          # who already uploaded this, how old, how many views
node research/video_probe.mjs <niche> <videoId>      # length, views, channel size, opening transcript
node research/news.mjs <niche>             # only the news check (no browser)
```

Only one run can use a browser profile at a time.

## Run it every day

`research/auto.mjs` is made for a scheduler: it skips when a run is already going, opens ixBrowser if it is closed, and shows a notification on macOS when the run ends. A launchd template for macOS is in [`scripts/com.nicheradar.daily.plist`](scripts/com.nicheradar.daily.plist), and [docs/SCHEDULING.md](docs/SCHEDULING.md) covers macOS and Windows.

The computer has to be awake and ixBrowser logged in at the scheduled time, or the run stops with a message in `research/data/<niche>/auto.log`.

## Configuration

Everything about a niche lives in `research/niche_config.json`: keywords, languages, competitors, view and subscriber filters, words that disqualify a video, and the optional news check. The dashboard's Settings tab edits the common fields. The full reference is in [docs/CONFIG.md](docs/CONFIG.md).

## Using it with an AI assistant

[CLAUDE.md](CLAUDE.md) tells Claude Code how to run the tool, read the digest and turn it into one upload-ready pick (title, length, thumbnail and hook, each with proof links). Open the folder in Claude Code and ask for today's pick for your niche.

## Privacy

- Your config, reports and research data stay on your computer, under `research/`, and are listed in `.gitignore`.
- The tool never asks for or stores passwords. You log in to ixBrowser and YouTube yourself.
- The news check uses Bing News RSS with the generic search words from your config, and looks up the names it finds on Wikipedia. Nothing about you or your channel is sent.
- Thumbnail reading runs on your Mac. Only the public thumbnail image is downloaded from YouTube.

## Limits and responsibility

- Niche Radar reads YouTube pages as text. When YouTube changes its page layout, parts of a run can return nothing until the parsers are updated. The report lists what could not be checked instead of guessing.
- It automates a browser on YouTube. Check that your use fits [YouTube's Terms of Service](https://www.youtube.com/t/terms) and keep runs at a sensible pace. You are responsible for how you use it.
- Numbers in the report come from what YouTube showed during the run (rounded view counts, for example). Check a video before you act on it.

## Contributing

Bug reports, parser fixes for YouTube layout changes and new niche examples are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
