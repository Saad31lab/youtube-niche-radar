#!/usr/bin/env node
/*
 * One-off look at a video through the niche's profile: length, views, channel subs, opening transcript (the hook).
 *   node research/video_probe.mjs <niche> <videoId> [<videoId> ...]
 */
import { nicheCfg, openProfile, connect, PROBE } from "./lib.mjs";
const [niche, ...ids] = process.argv.slice(2);
if (!niche || !ids.length) { console.error("Usage: node research/video_probe.mjs <niche> <videoId> [...]"); process.exit(1); }
try {
  const cfg = nicheCfg(niche); const cdp = await connect((await openProfile(cfg.profile_id)).port);
  for (const id of ids) {
    await cdp.nav("https://www.youtube.com/watch?v=" + id, 8000);
    const p = (await cdp.ev(PROBE, 45000)) || {};
    console.log(`\n## https://www.youtube.com/watch?v=${id}\n  ${p.title} — ${p.author} | ${p.subs || "subs ?"} | ${p.lengthSeconds ? Math.round(p.lengthSeconds / 60) + " min" : "length ?"} | ${p.viewCount ?? "?"} views`);
    console.log("  OPENING:", (p.transcript || "(no transcript)").slice(0, 1500));
  }
  cdp.close(); process.exit(0);
} catch (e) { console.error("FAILED:", e.message); process.exit(1); }
