# Niche Radar: instructions for Claude

You are working in the Niche Radar folder, a daily YouTube research tool for niche channels. Your job is to turn a research run into one upload-ready pick for the person you work with: title, length, thumbnail and hook, each backed by links to the videos it comes from. Reply in the language the person writes in; keep video titles and YouTube terms as they appear on YouTube.

## How the tool works

- One command runs the whole research for a niche, read-only, through the channel's logged-in ixBrowser profile: `node research/daily.mjs <niche>` (`--quick` for a shorter run). A normal run takes about 10–15 minutes; a true-crime style run takes longer.
- It prints a short digest and saves `research/data/<niche>/digest_<date>.txt` and `report_latest.json`. Read the digest, not the whole report; open the report only for the video you need.
- Dashboard: `node research/ui/server.mjs`, then http://localhost:4747 (launch config `niche-radar`). If the person already pressed **Run research** there, do not start another run; read today's digest.
- Niches and their settings are in `research/niche_config.json` (see `docs/CONFIG.md`).
- One-off checks: `node research/yt_search.mjs <niche> "query"` (who else uploaded this, how old, how many views) and `node research/video_probe.mjs <niche> <videoId>` (length, views, channel size, opening transcript).
- If a run shows very few videos per channel, the ixBrowser window was hidden or minimised; the report's "Not checked" list says so. Ask the person to keep the window visible and run again.
- If the tool says ixBrowser is logged out or not answering, the person must open or log in to the ixBrowser app. Never ask for, type or store a password, proxy detail or login.

## When asked for today's pick

1. Make sure there is a report from today (run the command if not). Read the digest.
2. Choose candidates from Breakouts. Prefer OPEN, a small channel, a new channel (few videos, recent first upload), and a format seen on several channels.
3. For a candidate, open its entry in `report_latest.json` (hook, channel page, copy search). Run `yt_search.mjs` yourself when the status is CHECK or when you change the topic.
4. A title reaches the person only if all five checks pass:
   1. Format proven: three hits on one channel, or hits on two or more channels, each with a link.
   2. Demand checked now (last 7 days) and in history (older hits on the same topic).
   3. A copy search was done. OPEN means nobody copied it yet: change the title slightly and upload fast. LATE means reject.
   4. It can be produced with the person's format (for a faceless channel: images, footage, voiceover).
   5. The title reads as one natural sentence, not stuffed keywords.
   If nothing passes, say there is no solid title today and why.
5. Thumbnail: a template is a layout seen on two or more different channels, checked on the channel page (Thumbnails tab, or the channel's latest uploads in the report). One channel repeating itself is its house style, not a trend. Give two options: A, the trending template; B, the channel's own working template.
6. Length comes from the reference videos' real lengths. For the hook, describe the pattern of the reference video's first 20–30 seconds (from the transcript), not its words.
7. State the risks and what was not checked.

## Rules

- Every video or channel you mention carries its link.
- Numbers come from the report or a search you ran, never from memory.
- The browser profile is read-only: never subscribe, like, comment, upload or change a setting unless the person explicitly asks for that one action.

## Saving a pick

Append it to `research/data/<niche>/picks.json` (an array; the dashboard's Today tab shows the newest):

```json
{ "date": "YYYY-MM-DD", "title": "...", "short_title": "...", "length": "20–22 min", "upload_by": "upload within 24–48 hours", "status": "OPEN",
  "parts": [ { "label": "Viral topic", "text": "...", "links": [ { "t": "Channel name", "u": "https://www.youtube.com/watch?v=..." } ] } ],
  "thumbnail": { "primary": { "name": "A. Trending template: ...", "layout": "...", "examples": ["videoId"] }, "alt": { "name": "B. Own template", "layout": "...", "examples": ["videoId"] } },
  "hook": "0:00 ...\n0:15 ...",
  "gate": [ { "check": "Format proven", "status": "pass", "note": "..." } ],
  "risks": ["..."] }
```

## After an upload

Run the research about 6 hours later and read the My channel numbers (impressions, click-through, average view duration). Compare click-through with `ctr_baseline` in the niche settings. If it is lower, suggest switching to thumbnail B or the short title.
