#!/usr/bin/env node
/*
 * One-off YouTube search through the niche's profile: who uploaded this, how old, how many views.
 *   node research/yt_search.mjs <niche> "query one" "query two"
 */
import { nicheCfg, openProfile, connect, TEXT, parseCards } from "./lib.mjs";
const [niche, ...queries] = process.argv.slice(2);
if (!niche || !queries.length) { console.error('Usage: node research/yt_search.mjs <niche> "query" ["query" ...]'); process.exit(1); }
try {
  const cfg = nicheCfg(niche); const cdp = await connect((await openProfile(cfg.profile_id)).port);
  for (const q of queries) {
    await cdp.nav("https://www.youtube.com/results?search_query=" + encodeURIComponent(q), 7000);
    const rows = parseCards((await cdp.ev(TEXT(2)))?.text);
    console.log(`\n## "${q}" — ${rows.length} results`);
    rows.slice(0, 16).forEach((x) => console.log(`  ${String(x.age).padEnd(13)} ${String(x.views ?? "?").padStart(9)}  ${(x.channel || "").slice(0, 24).padEnd(24)} ${x.title.slice(0, 74)}  https://www.youtube.com/watch?v=${x.id}`));
  }
  cdp.close(); process.exit(0);
} catch (e) { console.error("FAILED:", e.message); process.exit(1); }
