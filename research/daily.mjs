#!/usr/bin/env node
/*
 * ONE daily command for any niche:   node research/daily.mjs <niche> [--quick]
 *
 * Runs the research SOP in order through the channel's logged-in ixBrowser profile (read-only):
 *   1. Own channel + watchlist snapshot (new uploads, title swaps vs the previous run)
 *   2. YouTube homepage (several refreshes) + "Recently uploaded" / "New to you" pills
 *   3. Studio Research: hub feeds + keyword search (10k–100k views, <10k subs), per language
 *   4. Rank fresh candidates (views per day, small channel, seen in several sources)
 *   5. Deep check the top ones: hook transcript, length, channel page (real age), sidebar,
 *      clone / history search → OPEN / CHECK / LATE
 *   6. Own recent uploads: Studio reach numbers
 *   6b. Only for a niche with a "news" block (e.g. true crime): names back in the news this week + the same names on YouTube
 *   7. Report → research/data/<niche>/report_<date>.json (+ report_latest.json, digest_<date>.txt)
 * Prints only a short digest. The dashboard (research/ui) reads the report file.
 * --quick = no extra languages, fewer deep checks.
 */
import fs from "node:fs";
import path from "node:path";
import { sleep, today, k, nicheCfg, dataDir, readJson, loadConfig, saveConfig, api, openProfile, connect, TEXT, CLICK, PROBE,
  parseHeader, parseChannelCards, parseCards, parseStudio, tagsOf, jaccard, median, toks, durMin, buildVocab, relevantTitle } from "./lib.mjs";
import { collectNews, outletMatcher, famousKillers } from "./news.mjs";
import { analyzeThumbs } from "./thumbs.mjs";
import { languageCheck } from "./langs.mjs";

const NICHE = process.argv[2];
if (!NICHE) { console.error("Usage: node research/daily.mjs <niche> [--quick]"); process.exit(1); }
const QUICK = process.argv.includes("--quick");
const FULL = process.argv.includes("--full"); // --full = redo the weekly checks (famous killers, title phrases) today
let cfg; try { cfg = nicheCfg(NICHE); } catch (e) { console.error(e.message); process.exit(1); }
const F = cfg.filters; const D = dataDir(NICHE); const DATE = today(); const T0 = Date.now();
// "killer" style (true crime): the subject is a person. Popular tab instead of Oldest, no video opening / transcripts, fewer checks.
const KILLER = cfg.style === "killer";
const DEEP_N = KILLER ? 0 : QUICK ? 3 : (cfg.deep_checks || 5);
const CH_LINKS = "(()=>{ const out={}; for(const a of document.querySelectorAll('a[href*=\"watch?v=\"]')){ const m=a.href.match(/[?&]v=([\\w-]{11})/); if(!m||out[m[1]]) continue; let el=a; for(let i=0;i<8&&el;i++){ el=el.parentElement; if(!el) break; const c=el.querySelector('a[href^=\"/@\"],a[href^=\"/channel/UC\"]'); if(c){ out[m[1]]=c.getAttribute('href').split('?')[0]; break; } } } return out; })()";
const SUBSCRIBED = "(async()=>{ const S=ms=>new Promise(r=>setTimeout(r,ms)); for(let i=0;i<6;i++){ window.scrollBy(0,2500); await S(700);} window.scrollTo(0,0); const out={}; for(const a of document.querySelectorAll('a[href^=\"/@\"],a[href^=\"/channel/UC\"]')){ const h=decodeURIComponent(a.getAttribute('href').split('?')[0]).replace(/\\/(videos|featured|streams|shorts)$/,''); if(!/^\\/(@[^\\/]+|channel\\/UC[\\w-]{22})$/.test(h)) continue; const name=(a.getAttribute('title')||a.innerText||'').trim().split('\\n')[0]; if(!out[h]) out[h]=name; } return Object.entries(out).map(([href,name])=>({href,name})); })()";
const LANG_CODE = { English: "", Spanish: "es", German: "de", Portuguese: "pt", French: "fr", Italian: "it", Japanese: "ja", Russian: "ru", Hindi: "hi", Turkish: "tr", Arabic: "ar", Indonesian: "id" };

const NEWS = !!cfg.news?.enabled; // crime: who is back in the news this week
const STAGES = ["Own channel + watchlist", "Homepage", "Studio Research", "Rank candidates", "Deep check top videos", "Own video analytics", ...(NEWS ? ["In the news"] : []), "Write report"];
let stage = 0; const errors = []; const notChecked = [];
const logFile = path.join(D, "run.log"); fs.writeFileSync(logFile, "");
const log = (s) => fs.appendFileSync(logFile, `[${new Date().toLocaleTimeString()}] ${s}\n`);
function status(state, message = "") {
  fs.writeFileSync(path.join(D, "status.json"), JSON.stringify({ niche: NICHE, state, stage: STAGES[stage], stage_index: stage, stages: STAGES, message, pid: process.pid, started_at: new Date(T0).toISOString(), updated_at: new Date().toISOString() }));
  if (message) log(`${STAGES[stage]} — ${message}`);
}
const fail = (where, e) => { errors.push(`${where}: ${e.message || e}`); log(`ERROR ${where}: ${e.message || e}`); };

let cdp, wasOpen = false;
async function collectChannel(url, popular = KILLER) {
  await cdp.nav(url, 7000);
  const a = await cdp.ev(TEXT(0)); const text = a?.text || "";
  const out = { ...parseHeader(text), landed: a?.url || null, latest: parseChannelCards(text).slice(0, 30), oldest: null };
  if (KILLER && popular === "oldest") { if (await cdp.ev(CLICK("Oldest"))) { await sleep(4000); const o = await cdp.ev(TEXT(0)); out.oldest = parseChannelCards(o?.text || "")[0] || null; } }
  else if (KILLER) { if (popular && (await cdp.ev(CLICK("Popular")))) { await sleep(4500); const p = await cdp.ev(TEXT(1)); out.popular = parseChannelCards(p?.text || "").slice(0, 15); } }
  else if (await cdp.ev(CLICK("Oldest"))) { await sleep(4000); const o = await cdp.ev(TEXT(0)); out.oldest = parseChannelCards(o?.text || "")[0] || null; }
  return out;
}
const channelStats = (c) => { const v = (c.latest || []).map((x) => x.views).filter((x) => x != null); const med = median(v); return { median_views: med, hits: (c.latest || []).filter((x) => x.views != null && x.views >= Math.max(F.views_min, 3 * (med || 0))).length }; };

try {
  status("running", "opening browser profile");
  const o = await openProfile(cfg.profile_id); wasOpen = o.wasOpen; cdp = await connect(o.port);

  // channel id can be left empty in the config: resolve it once from the handle
  if (!cfg.channel_id && cfg.handle) {
    await cdp.nav(`https://www.youtube.com/${cfg.handle}`, 7000);
    const cid = await cdp.ev(`(()=>{ const l=document.querySelector('link[rel="canonical"]'); const m=((l&&l.href)||'').match(/channel\\/(UC[\\w-]{22})/); return m?m[1]:null; })()`);
    if (cid) { cfg.channel_id = cid; const all = loadConfig(); all[NICHE].channel_id = cid; saveConfig(all); log("resolved channel id " + cid); }
    else throw new Error(`Could not find the channel id for ${cfg.handle}. Put channel_id in the niche settings.`);
  }

  // ---------- 1. own channel + watchlist ----------
  const snapshot = { niche: NICHE, date: DATE, channels: [] };
  const targets = [{ name: cfg.name, handle: cfg.handle, ours: true, url: `https://www.youtube.com/channel/${cfg.channel_id}/videos` }]
    .concat(cfg.watchlist.map((w) => ({ name: w.name || w.handle, handle: w.handle, url: w.handle.startsWith("UC") ? `https://www.youtube.com/channel/${w.handle}/videos` : `https://www.youtube.com/${w.handle}/videos` })));
  for (const [i, t] of targets.entries()) {
    status("running", `channel ${i + 1}/${targets.length}: ${t.name}`);
    try { const c = await collectChannel(t.url); snapshot.channels.push({ ...t, ...c }); log(`  ${t.name}: ${c.latest.length} videos read, oldest ${c.oldest?.age || "?"}`);
      if (!c.latest.length) notChecked.push(`Channel page gave no videos: ${t.name} (${t.url})`);
      else if (c.latest.length <= 3 && (c.total_videos || 0) > 6) notChecked.push(`Only ${c.latest.length} of ${c.total_videos} videos loaded for ${t.name} — the browser window was probably hidden`); }
    catch (e) { fail("channel " + t.name, e); snapshot.channels.push({ ...t, error: e.message }); }
  }
  const subsChannels = []; snapshot.subscriptions = subsChannels;
  if (KILLER) {
    try {
      status("running", "reading the subscriptions list");
      await cdp.nav("https://www.youtube.com/feed/channels", 7000);
      const have = new Set(targets.map((t) => (t.handle || "").toLowerCase().replace(/^\//, "")));
      const haveNames = new Set(snapshot.channels.map((c) => (c.name || "").toLowerCase()));
      const list = ((await cdp.ev(SUBSCRIBED, 30000)) || []).filter((x) => !have.has(x.href.replace(/^\/(channel\/)?/, "").toLowerCase()) && !haveNames.has((x.name || "").toLowerCase())).slice(0, QUICK ? 5 : (cfg.popular_channels_max || 20));
      log("  subscriptions to read: " + list.length);
      for (const [i, x] of list.entries()) {
        status("running", "subscription " + (i + 1) + "/" + list.length + ": " + (x.name || x.href));
        try { const c = await collectChannel("https://www.youtube.com" + x.href + "/videos"); subsChannels.push({ name: x.name || x.href.replace(/^\/@?/, ""), handle: x.href, url: "https://www.youtube.com" + x.href + "/videos", ...c }); log("  " + (x.name || x.href) + ": " + c.latest.length + " latest, " + (c.popular || []).length + " popular"); }
        catch (e) { fail("subscription " + x.href, e); }
      }
    } catch (e) { fail("subscriptions", e); }
    for (const c of snapshot.channels) if (!c.ours && !c.error) log("  " + c.name + ": " + (c.popular || []).length + " popular videos read");
    if (![...snapshot.channels, ...subsChannels].some((c) => (c.popular || []).length)) notChecked.push("No Popular tab could be read on any channel, so there is no famous-killer list today");
  }
  fs.writeFileSync(path.join(D, `snapshot_${DATE}.json`), JSON.stringify(snapshot, null, 1));
  const prevFile = fs.readdirSync(D).filter((f) => /^snapshot_\d{4}-\d\d-\d\d\.json$/.test(f) && f < `snapshot_${DATE}.json`).sort().pop();
  const prev = prevFile ? readJson(path.join(D, prevFile)) : null;
  const prevBy = new Map((prev?.channels || []).map((c) => [c.handle, c]));
  const swaps = [];
  for (const c of snapshot.channels) {
    const p = prevBy.get(c.handle); if (!p) continue;
    const pv = new Map((p.latest || []).map((x) => [x.id, x]));
    for (const v of c.latest || []) { const old = pv.get(v.id); if (old) { v.delta_views = v.views != null && old.views != null ? v.views - old.views : null; if (old.title && old.title !== v.title) swaps.push({ channel: c.name, id: v.id, url: v.url, old: old.title, now: v.title, views_then: old.views, views_now: v.views }); } else v.is_new = true; }
    c.subs_delta = c.subs != null && p.subs != null ? c.subs - p.subs : null;
  }

  // ---------- pool of every video seen today ----------
  const pool = new Map();
  const add = (r, source, extra = {}) => {
    if (!r || !r.id || !r.title) return;
    const e = pool.get(r.id) || { id: r.id, url: "https://www.youtube.com/watch?v=" + r.id, sources: [] };
    for (const key of ["title", "channel", "views", "age", "days", "duration", "subs", "mult"]) if (r[key] != null && r[key] !== "" && (e[key] == null || e[key] === "" || (key === "mult" && r[key] > e[key]))) e[key] = r[key];
    Object.assign(e, extra); if (!e.sources.includes(source)) e.sources.push(source);
    pool.set(r.id, e);
  };
  for (const c of snapshot.channels) if (!c.ours) for (const v of c.latest || []) add({ ...v, channel: c.name, subs: c.subs }, "watchlist", { watch: true });
  for (const c of subsChannels) for (const v of c.latest || []) add({ ...v, channel: c.name, subs: c.subs }, "subscription");

  // ---------- 2. homepage ----------
  stage = 1;
  try {
    const rounds = QUICK ? 1 : 3;
    let homeN = 0;
    for (let i = 0; i < rounds; i++) { status("running", `home feed refresh ${i + 1}/${rounds}`); await cdp.nav("https://www.youtube.com/", 8000); const rows = parseCards((await cdp.ev(TEXT(5)))?.text); homeN += rows.length; log(`  home: ${rows.length} cards`); rows.forEach((r) => add(r, "home")); }
    if (homeN < 12 * rounds) notChecked.push(`Homepage loaded only ${homeN} videos in ${rounds} refreshes — the browser window was probably hidden`);
    for (const pill of ["Recently uploaded", "New to you"]) {
      status("running", `home pill: ${pill}`);
      if (await cdp.ev(CLICK(pill))) { await sleep(5000); const rows = parseCards((await cdp.ev(TEXT(5)))?.text); log(`  ${pill}: ${rows.length} cards`); rows.forEach((r) => add(r, "home: " + pill.toLowerCase())); }
      else notChecked.push(`Home pill "${pill}" was not on the page`);
    }
  } catch (e) { fail("homepage", e); }

  // ---------- 3. Studio Research ----------
  stage = 2;
  const langs = {}; let studioOk = true, studioRows = 0;
  const studio = async (label, url, source, lang) => {
    status("running", label);
    await cdp.nav(url, 11000);
    const r = await cdp.ev(TEXT(6, true), 60000);
    if (!r || !/studio\.youtube\.com/.test(r.url || "")) { studioOk = false; throw new Error("YouTube Studio did not open (profile not signed in, or no access to this channel)"); }
    const rows = parseStudio(r.text); rows.forEach((x) => add(x, source, lang ? { lang } : {})); log(`  ${rows.length} results`); studioRows += rows.length;
    return rows;
  };
  const hub = (type) => `https://studio.youtube.com/channel/${cfg.channel_id}/analytics/hub_research?filter=${encodeURIComponent(JSON.stringify({ contentTypeFilter: "CONTENT_TYPE_FILTER_VIDEOS", landingPageFeedType: "LANDING_PAGE_FEED_TYPE_" + type }))}`;
  const search = (q, lang) => `https://studio.youtube.com/channel/${cfg.channel_id}/analytics/hub_research?search_query=${encodeURIComponent(q)}&filter=${encodeURIComponent(JSON.stringify({ contentTypeFilter: "CONTENT_TYPE_FILTER_VIDEOS", language: lang, publishDateRange: "PUBLISH_DATE_RANGE_ANYTIME", subscriberCountRange: ["SUBSCRIBER_COUNT_RANGE_LT10K"], viewsRange: ["VIEWS_RANGE_GT10K_LT100K"] }))}`;
  try {
    for (const [type, name] of [["CHANNEL_RELEVANT_OUTLIERS", "outliers"], ["CHANNEL_RELEVANT_AND_RECENT", "recent"], ["CHANNEL_AUDIENCE_OVERLAP", "audience"]]) { if (!studioOk) break; try { await studio(`Studio feed: ${name}`, hub(type), "studio feed: " + name); } catch (e) { fail("studio feed " + name, e); } }
    for (const q of cfg.seed_keywords) { if (!studioOk) break; try { await studio(`Studio search: ${q}`, search(q, ""), "studio search: " + q); } catch (e) { fail("studio search " + q, e); } }
    if (!QUICK && studioOk) for (const L of cfg.languages.filter((x) => x !== "English")) {
      const code = LANG_CODE[L]; if (!code) { notChecked.push(`Language "${L}" has no code in the tool`); continue; }
      langs[L] = [];
      for (const q of cfg.seed_keywords.slice(0, 3)) { try { langs[L].push(...await studio(`Studio search [${L}]: ${q}`, search(q, code), `studio search [${code}]: ${q}`, L)); } catch (e) { fail(`studio search ${L} ${q}`, e); } }
    }
    if (studioOk && !studioRows) notChecked.push("Studio Research returned no videos at all — the browser window was probably hidden");
    if (!cfg.seed_keywords.length) notChecked.push("No seed keywords in the niche settings — Studio keyword search skipped");
  } catch (e) { fail("studio", e); }

  // ---------- 4. rank ----------
  stage = 3; status("running", `${pool.size} videos collected`);
  const ownIds = new Set((snapshot.channels.find((c) => c.ours)?.latest || []).map((v) => v.id));
  const dq = Object.entries(cfg.disqualify || {}).filter(([n]) => n !== "notes").map(([n, re]) => { try { return [n, new RegExp(re, "i")]; } catch (e) { return null; } }).filter(Boolean);
  const seenFile = path.join(D, "seen.json"); const seen = readJson(seenFile, {});
  let disqualified = 0;
  const ignored = new Set((cfg.ignore_channels || []).map((x) => x.toLowerCase()));
  const all = [...pool.values()].filter((v) => !ownIds.has(v.id) && v.channel !== cfg.name && !ignored.has((v.channel || "").toLowerCase()));
  // niche vocabulary = seed keywords + words that keep coming back in the titles of our channel and the watchlist
  const vocab = buildVocab(snapshot.channels.flatMap((c) => (c.latest || []).map((v) => v.title)), cfg.seed_keywords);
  let must = null; try { if (cfg.must_match) must = new RegExp(cfg.must_match, "i"); } catch (e) { notChecked.push("must_match in the settings is not a valid pattern"); }
  const relevant = (v) => (v.watch || relevantTitle(v.title, vocab)) && (!must || must.test(v.title)); // Studio's keyword search is loose, so its results are tested too
  // subscriber counts we already know (Studio rows, channel pages, earlier runs) so big channels are skipped without opening them
  const cacheFile = path.join(D, "channel_subs.json"); const subsCache = readJson(cacheFile, {});
  for (const v of pool.values()) if (v.channel && v.subs != null) subsCache[v.channel.toLowerCase()] = v.subs;
  const SUBS_CAP = F.subs_cap || F.subs_max * 5;
  for (const v of all) {
    v.tags = tagsOf(v.title, cfg.formats); v.relevant = relevant(v);
    if (v.subs == null && v.channel && subsCache[v.channel.toLowerCase()] != null) v.subs = subsCache[v.channel.toLowerCase()];
    v.dq = (dq.find(([, re]) => re.test(v.title)) || [])[0] || null; if (v.dq) disqualified++;
    v.velocity = v.views != null && v.days != null ? Math.round(v.views / Math.max(v.days, 0.5)) : null;
    const small = v.subs ? Math.min(3, Math.max(0.2, F.subs_max / Math.max(v.subs, 1000))) : 1;
    v.score = v.velocity ? Math.round(v.velocity * small * (1 + 0.25 * (v.sources.length - 1)) * (v.mult ? 1 + Math.min(v.mult, 50) / 50 : 1)) : 0;
    v.first_seen = seen[v.id] || DATE; v.is_new = !seen[v.id] || seen[v.id] === DATE; if (!seen[v.id]) seen[v.id] = DATE;
  }
  fs.writeFileSync(seenFile, JSON.stringify(seen));
  const isFresh = (v) => !v.dq && v.days != null && v.days <= F.timeframe_days && (v.views || 0) >= F.views_min;
  const small = (v) => v.watch || v.subs == null || v.subs <= SUBS_CAP;
  const cand = all.filter((v) => isFresh(v) && v.relevant && small(v) && !v.lang).sort((a, b) => b.score - a.score);
  log(`  ${all.length} videos, ${all.filter(isFresh).length} fresh, ${cand.length} in niche + small channel; niche words: ${[...vocab.seed, ...vocab.words].slice(0, 40).join(", ")}`);
  const deepDone = []; let attempts = 0, tooBig = 0;

  // ---------- 5. deep check ----------
  stage = 4;
  const sidebarFinds = new Map(); const newChannels = [];
  const watchNames = new Set(snapshot.channels.map((c) => (c.name || "").toLowerCase()));
  while (deepDone.length < DEEP_N && cand.length && attempts < DEEP_N * 4) {
    const c = cand.shift(); attempts++;
    const deep = (c.deep = {});
    try {
      status("running", `video ${deepDone.length + 1}/${DEEP_N}: ${c.title.slice(0, 60)}`);
      await cdp.nav(c.url, 8000);
      const p = await cdp.ev(PROBE, 45000);
      if (p) { deep.length_min = p.lengthSeconds ? Math.round(p.lengthSeconds / 60) : null; deep.exact_views = p.viewCount; deep.hook = p.transcript ? p.transcript.slice(0, 1400) : null; deep.channel_id = p.channelId; if (p.author) c.channel = p.author; if (p.subs) { const n = parseHeader(p.subs).subs; if (n != null) { c.subs = n; if (c.channel) subsCache[c.channel.toLowerCase()] = n; } } }
      if (!small(c)) { tooBig++; delete c.deep; log(`  skipped, big channel (${k(c.subs)} subs): ${c.channel}`); continue; }
      if (p && !p.transcript) notChecked.push(`Hook not read (no transcript): ${c.title} ${c.url}`);
      for (const r of parseCards((await cdp.ev(TEXT(2)))?.text)) if (r.id !== c.id && !pool.has(r.id) && r.days != null && r.days <= F.timeframe_days && (r.views || 0) >= F.views_min) sidebarFinds.set(r.id, { ...r, tags: tagsOf(r.title, cfg.formats), next_to: c.title });
      // channel page
      const known = snapshot.channels.find((x) => (x.name || "").toLowerCase() === (c.channel || "").toLowerCase());
      let ch = known;
      if (!ch && deep.channel_id) { ch = await collectChannel(`https://www.youtube.com/channel/${deep.channel_id}/videos`); }
      if (ch) {
        const st = channelStats(ch);
        deep.channel = { url: deep.channel_id ? `https://www.youtube.com/channel/${deep.channel_id}/videos` : ch.url, subs: ch.subs, total_videos: ch.total_videos, oldest_age: ch.oldest?.age || null, oldest_title: ch.oldest?.title || null, ...st, latest: (ch.latest || []).slice(0, 12).map((v) => ({ id: v.id, title: v.title, views: v.views, age: v.age, duration: v.duration })) };
        if (ch.subs != null) c.subs = ch.subs;
        if (!known && !watchNames.has((c.channel || "").toLowerCase()) && small(c)) newChannels.push({ name: c.channel, channel_id: deep.channel_id, url: deep.channel.url, subs: ch.subs, total_videos: ch.total_videos, oldest_age: ch.oldest?.age || null, ...st, incubator: (ch.total_videos || 999) <= 60 && (ch.subs || 1e9) <= 2 * F.subs_max, video: { id: c.id, title: c.title, views: c.views, age: c.age } });
      } else notChecked.push(`Channel page not opened for: ${c.title} ${c.url}`);
      // clone / history search
      const q = c.title.split(/\s[—–|]\s|\s-\s|\(|\[/)[0].replace(/[^\p{L}\p{N}.$' ]+/gu, " ").trim().split(/\s+/).slice(0, 9).join(" ");
      await cdp.nav("https://www.youtube.com/results?search_query=" + encodeURIComponent(q), 7000);
      const rows = parseCards((await cdp.ev(TEXT(2)))?.text).filter((r) => r.id !== c.id).map((r) => ({ id: r.id, url: r.url, title: r.title, channel: r.channel, views: r.views, age: r.age, days: r.days, sim: Math.round(jaccard(r.title, c.title) * 100) / 100 }));
      const other = rows.filter((r) => (r.channel || "").toLowerCase() !== (c.channel || "").toLowerCase());
      const clones = other.filter((r) => r.sim >= 0.7 && r.days != null && r.days <= 60);
      const similar = other.filter((r) => r.sim >= 0.35 && r.sim < 0.7 && r.days != null && r.days <= 60).slice(0, 6);
      const history = other.filter((r) => r.days != null && r.days >= 90 && (r.views || 0) >= 100000 && r.sim >= 0.2).sort((a, b) => b.views - a.views).slice(0, 5);
      deep.saturation = { query: q, results: rows.length, status: clones.length ? "LATE" : similar.length ? "CHECK" : "OPEN", clones, similar, history };
      if (!rows.length) { deep.saturation.status = "UNCHECKED"; notChecked.push(`Clone search returned nothing for: ${q}`); }
    } catch (e) { fail("deep check " + c.id, e); }
    deepDone.push(c);
  }
  const breakouts = [...deepDone, ...cand.filter(small).slice(0, Math.max(0, 12 - deepDone.length))];
  fs.writeFileSync(cacheFile, JSON.stringify(subsCache));
  // format proof needs the whole pool, so do the gate after the deep checks
  for (const c of breakouts) {
    const proof = c.tags.map((tag) => {
      const others = all.filter((v) => v.id !== c.id && v.tags.includes(tag) && (v.views || 0) >= F.views_min && (v.days ?? 999) <= 90);
      const same = (c.deep?.channel?.latest || []).filter((v) => v.id !== c.id && tagsOf(v.title, cfg.formats).includes(tag) && (v.views || 0) >= F.views_min);
      const chans = new Set(others.map((v) => (v.channel || "").toLowerCase()).filter((n) => n && n !== (c.channel || "").toLowerCase()));
      return { tag, same_channel: same.length + 1, other_channels: chans.size, examples: others.sort((a, b) => b.views - a.views).slice(0, 3).map((v) => ({ id: v.id, title: v.title, channel: v.channel, views: v.views, age: v.age })) };
    }).sort((a, b) => b.other_channels + b.same_channel - (a.other_channels + a.same_channel))[0];
    const sat = c.deep?.saturation;
    c.gate = [
      { check: "Format proven (3× on one channel or on 2+ channels)", status: !proof ? "fail" : proof.same_channel >= 3 || proof.other_channels >= 1 ? "pass" : "fail", note: proof ? `"${proof.tag}": ${proof.same_channel}× on this channel, ${proof.other_channels} other channel(s)` : "no known title pattern matched" },
      { check: `Demand now (≤${F.timeframe_days} days) and before`, status: sat ? "pass" : "manual", note: `${k(c.views)} views in ${c.age}` + (sat ? `; older hits on this topic: ${sat.history.length}` : "; history not searched") },
      { check: "Open or late", status: !sat || sat.status === "UNCHECKED" ? "manual" : sat.status === "OPEN" ? "pass" : sat.status === "CHECK" ? "manual" : "fail", note: sat ? `${sat.status}: ${sat.clones.length} copy, ${sat.similar.length} similar in last 60 days` : "not searched" },
      { check: "Can be produced faceless", status: "manual", note: "look at the video" },
      { check: "Title reads as one natural sentence", status: "manual", note: "check when writing the title" },
    ];
    c.proof = proof || null;
  }

  // ---------- 6. own recent uploads: Studio reach ----------
  stage = 5;
  const own = snapshot.channels.find((c) => c.ours) || {};
  const ownUploads = (own.latest || []).slice(0, 10);
  if (cfg.skip_own_analytics) log("  own video analytics switched off for this niche");
  else if (studioOk) for (const v of ownUploads.filter((x) => x.days != null && x.days <= 7).slice(0, QUICK ? 1 : 3)) {
    try {
      status("running", `own video: ${v.title.slice(0, 50)}`);
      await cdp.nav(`https://studio.youtube.com/video/${v.id}/analytics/tab-overview/period-default`, 11000);
      const t = (await cdp.ev(TEXT(0, true), 30000))?.text || "";
      const grab = (re) => (t.match(re) || [])[1] || null;
      const tr = t.match(/How viewers found this video\n[^\n]*Since published[^\n]*\n([\s\S]{0,200}?)\n(?:Impressions|Reach|Engagement)/);
      const pairs = tr ? tr[1].split("\n") : []; const traffic = [];
      for (let i = 0; i + 1 < pairs.length; i += 2) if (/^[\d.,]+[kKmM]?$/.test(pairs[i + 1])) traffic.push({ source: pairs[i], views: pairs[i + 1] });
      v.analytics = { views: grab(/\nViews\n([\d.,]+[kKmM]?)\n/), watch_hours: grab(/Watch time \(hours\)\n([\d.,]+)/), subs: grab(/\nSubscribers\n([+\-–]?[\d.,]+)/), impressions: grab(/\nImpressions\n[^\n]*\n([\d.,]+[kKmM]?)\n/), ctr: grab(/Click-through rate\n[^\n]*\n([\d.,]+%)/), avd: grab(/Average view duration\n[^\n]*\n([\d:]+(?: \(\d+%\))?)/), traffic };
      if (!v.analytics.impressions && !v.analytics.ctr) { notChecked.push(`Studio numbers not readable for own video: ${v.title}`); fs.writeFileSync(path.join(D, `debug_reach_${v.id}.txt`), t.slice(0, 6000)); }
    } catch (e) { fail("own video " + v.id, e); }
  } else notChecked.push("Own video analytics skipped (Studio not available)");

  // ---------- 6b. in the news (only niches with a news block) ----------
  let news = null;
  if (NEWS) {
    stage = STAGES.indexOf("In the news"); status("running", "reading this week’s headlines");
    try {
      news = await collectNews(cfg.news, log);
      news.errors.forEach((e) => notChecked.push("News: " + e));
      if (!news.headlines_read) notChecked.push("News: no headlines were read, so the news check is empty today");
      const isOutlet = outletMatcher(cfg.news.outlets || []);
      const newsChannel = (c) => !!isOutlet(c) || /\bnews\b|\btv\b/i.test(c || "") || /^[KW][A-Z]{2,3}\b/.test(c || ""); // outlets + local stations
      const top = news.names.slice(0, QUICK ? 4 : (cfg.news.youtube_checks || 8));
      for (const [i, n] of top.entries()) {
        status("running", `YouTube check ${i + 1}/${top.length}: ${n.name}`);
        try {
          const url = "https://www.youtube.com/results?search_query=" + encodeURIComponent(`"${n.name}"`) + "&sp=EgQIAxAB"; // uploaded this week, videos only
          await cdp.nav(url, 7000);
          const raw = parseCards((await cdp.ev(TEXT(3)))?.text); const links = (await cdp.ev(CH_LINKS)) || {};
          const last = n.name.split(" ").pop().toLowerCase();
          const vids = [...new Map(raw.filter((r) => r.days != null && r.days <= news.days && r.title.toLowerCase().includes(last)).map((r) => [r.id, r])).values()]
            .map((r) => ({ id: r.id, url: r.url, title: r.title, channel: r.channel, views: r.views, age: r.age, days: r.days, duration: r.duration, news_channel: newsChannel(r.channel), channel_href: links[r.id] || null })).sort((a, b) => (b.views || 0) - (a.views || 0));
          for (const p of pool.values()) { if (!p.id || !p.title || vids.some((x) => x.id === p.id) || p.days == null || p.days > news.days || !p.title.toLowerCase().includes(last)) continue; vids.push({ id: p.id, url: p.url || "https://www.youtube.com/watch?v=" + p.id, title: p.title, channel: p.channel || "", views: p.views ?? null, age: p.age || null, days: p.days, duration: p.duration || null, news_channel: newsChannel(p.channel || ""), channel_href: p.channel_href || null, from_pool: true }); }
          vids.sort((a, b) => (b.views || 0) - (a.views || 0));
          const creators = vids.filter((v) => !v.news_channel);
          n.youtube = { search_url: url, results_read: raw.length, videos: vids.length, views: vids.reduce((a, v) => a + (v.views || 0), 0), news_videos: vids.length - creators.length, creator_videos: creators.length, creator_channels: new Set(creators.map((v) => (v.channel || "").toLowerCase())).size, creator_views: creators.reduce((a, v) => a + (v.views || 0), 0), top: vids.slice(0, 8) };
          if (!raw.length) notChecked.push(`YouTube search gave nothing for "${n.name}" — the page did not load or the window was hidden`);
          log(`  ${n.name}: ${vids.length} videos this week (${creators.length} from creators), ${k(n.youtube.views)} views`);
        } catch (e) { fail("youtube check " + n.name, e); }
      }
      // a small or new channel that already gets views on the name = proof that our channel can take it too
      let opens = 0; const maxOpens = cfg.news.channel_checks ?? 8;
      for (const n of top) {
        if (!n.youtube) continue; n.youtube.channels = [];
        for (const v of n.youtube.top.filter((x) => !x.news_channel && x.channel_href && (x.views || 0) >= 1000).slice(0, 3)) {
          if (opens >= maxOpens || n.youtube.channels.some((c) => c.name === v.channel)) continue;
          try {
            status("running", "channel behind " + n.name + ": " + v.channel); const url = "https://www.youtube.com" + v.channel_href + "/videos";
            const ch = await collectChannel(url, false); opens++; const st = channelStats(ch); if (ch.subs != null && v.channel) subsCache[v.channel.toLowerCase()] = ch.subs;
            n.youtube.channels.push({ name: v.channel, url, subs: ch.subs ?? null, total_videos: ch.total_videos ?? null, median_views: st.median_views, small: ch.subs != null && ch.subs <= SUBS_CAP, is_new: ch.total_videos != null && ch.total_videos <= 60, video: { id: v.id, title: v.title, views: v.views, age: v.age } });
          } catch (e) { fail("channel " + v.channel, e); }
        }
        // videos that came from today's feeds have no channel link on them: use the channel size already known
        for (const v of n.youtube.top.filter((x) => !x.news_channel && !x.channel_href && x.channel)) { const sb = subsCache[v.channel.toLowerCase()]; if (sb == null || n.youtube.channels.some((c) => c.name === v.channel)) continue; n.youtube.channels.push({ name: v.channel, url: "https://www.youtube.com/results?search_query=" + encodeURIComponent(v.channel) + "&sp=EgIQAg%3D%3D", subs: sb, total_videos: null, median_views: null, small: sb <= SUBS_CAP, is_new: false, video: { id: v.id, title: v.title, views: v.views, age: v.age } }); }
        const best = Math.max(0, ...n.youtube.top.filter((x) => !x.news_channel).map((x) => x.views || 0));
        const proof = n.youtube.channels.find((c) => (c.small || c.is_new) && (c.video.views || 0) >= F.views_min);
        n.youtube.small_channel_proof = proof ? proof.name : null;
        n.verdict = !n.youtube.results_read ? "NOT READ" : n.youtube.creator_videos >= 2 && best >= F.views_min ? (proof ? "MAKE NOW" : "VIEWS COMING") : n.youtube.creator_videos < 2 ? "EARLY" : "LOW VIEWS";
      }
      fs.writeFileSync(cacheFile, JSON.stringify(subsCache));
      // is the name already in what YouTube shows this account (home + Studio feeds)?
      for (const n of news.names) { const re = new RegExp("(^|[^\\p{L}])" + n.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^\\p{L}])", "iu"); const hits = all.filter((v) => re.test(v.title)).sort((a, b) => (b.views || 0) - (a.views || 0)); n.in_feed = { videos: hits.length, top: hits.slice(0, 3).map((v) => ({ id: v.id, title: v.title, channel: v.channel || "", views: v.views ?? null, age: v.age || null })) }; }
    } catch (e) { fail("news", e); }
  }

  // ---------- 6c. killer style: famous killers (Popular tabs), running title phrases, shorter gate ----------
  let famous = null, titlePhrases = null, myPhrases = null; const K = {};
  if (KILLER) {
    const popularVideos = [...new Map([...snapshot.channels.filter((c) => !c.ours), ...subsChannels].flatMap((c) => (c.popular || []).map((v) => [v.id, { id: v.id, url: v.url, title: v.title, channel: c.name, views: v.views, age: v.age, duration: v.duration }]))).values()];
    try {
      status("running", "famous killers in " + popularVideos.length + " most-viewed videos");
      const famousFrom = [...new Map([...popularVideos, ...all.filter((v) => v.relevant && !v.dq && !v.lang && (v.views || 0) >= 20000).map((v) => ({ id: v.id, url: v.url, title: v.title, channel: v.channel || "", views: v.views, age: v.age, duration: v.duration }))].map((v) => [v.id, v])).values()];
      famous = await famousKillers(famousFrom, { log, seed: cfg.famous_seed || [] });
      const byName = new Map((news?.names || []).map((n) => [n.name.toLowerCase(), n]));
      for (const fk of famous) { const n = byName.get(fk.name.toLowerCase()); fk.in_news = n ? (n.breaking ? "breaking" : "news") : null; if (n) n.famous = { channels: fk.channels, max_views: fk.max_views }; }
      for (const n of news?.names || []) { const re = new RegExp("(^|[^\\p{L}])" + n.name.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&") + "($|[^\\p{L}])", "iu"); n.popular_hits = popularVideos.filter((v) => re.test(v.title)).sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 3); }
    } catch (e) { fail("famous killers", e); }
    try {
    // phrases that keep coming back in titles across channels (latest + popular + feeds), with the views they get
    const corpus = [...new Map([...all.filter((v) => v.relevant && !v.dq && !v.lang), ...popularVideos].filter((v) => v.title && v.views != null).map((v) => [v.id, v])).values()];
    const SW = new Set("the a an of to in on for and or from with by at is are was were be this that it its you your we our they their as not no so vs his her he she who what when why how after before".split(" "));
    const nameWords = new Set([...(famous || []).map((x) => x.name), ...(news?.names || []).map((x) => x.name)].flatMap((x) => x.toLowerCase().split(" ")));
    const gm = new Map();
    for (const v of corpus) { const w = v.title.toLowerCase().replace(/['’]s\b/g, "").replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean); const once = new Set(); for (let n = 2; n <= 4; n++) for (let i = 0; i + n <= w.length; i++) { const g = w.slice(i, i + n); if (SW.has(g[0]) || SW.has(g[n - 1]) || g.some((x) => nameWords.has(x)) || g.every((x) => /^\d+$/.test(x))) continue; once.add(g.join(" ")); } for (const g of once) { const e = gm.get(g) || { phrase: g, vs: [], chans: new Set() }; e.vs.push(v); if (v.channel) e.chans.add(v.channel.toLowerCase()); gm.set(g, e); } }
    const stat = (e) => { const vs = e.vs.sort((a, b) => (b.views || 0) - (a.views || 0)); return { phrase: e.phrase, channels: e.chans.size, videos: vs.length, median_views: median(vs.map((v) => v.views)), best: { id: vs[0].id, title: vs[0].title, channel: vs[0].channel || "", views: vs[0].views } }; };
    let ph = [...gm.values()].filter((e) => e.chans.size >= 3).sort((a, b) => b.chans.size - a.chans.size || b.phrase.split(" ").length - a.phrase.split(" ").length);
    ph = ph.filter((p, i) => !ph.slice(0, i).some((q) => q.phrase.includes(p.phrase) && q.chans.size >= p.chans.size));
    titlePhrases = ph.slice(0, 150).map(stat);
    myPhrases = (cfg.title_phrases || []).map((p) => { const vs = corpus.filter((v) => v.title.toLowerCase().includes(p.toLowerCase())); return vs.length ? stat({ phrase: p, vs, chans: new Set(vs.map((v) => (v.channel || "").toLowerCase())) }) : { phrase: p, channels: 0, videos: 0, median_views: null, best: null }; });
    log("  title phrases: " + titlePhrases.length + " on 3+ channels (" + corpus.length + " titles read)");
    } catch (e) { fail("title phrases", e); }
    // crime: only "format proven" stays; "demand now" is added when the video is about a name that is breaking news
    for (const c of breakouts) { c.gate = [c.gate[0]]; const hit = (news?.names || []).find((n) => n.breaking && c.title.toLowerCase().includes(n.name.toLowerCase())); if (hit) c.gate.push({ check: "Demand now (breaking news)", status: "pass", note: hit.name + " is in the news: " + hit.outlets.length + " big outlets this week" }); }

    const own0 = snapshot.channels.find((c) => c.ours) || {};
    // ---------- 6d. killer style: proof on YouTube for famous killers and phrases, channels to copy, languages, thumbnails ----------
    const rx = (x) => x.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&");
    const mins = (d) => { const p = String(d || "").split(":").map(Number); return p.length < 2 || p.some(isNaN) ? null : p.length === 3 ? p[0] * 60 + p[1] + p[2] / 60 : p[0] + p[1] / 60; };
    const lengthOf = (vs) => { const m = vs.map((v) => mins(v.duration)).filter((x) => x && x >= 8).slice(0, 3); if (!m.length) return null; const lo = Math.round(Math.min(...m)), hi = Math.round(Math.max(...m)); return { minutes: [lo, hi], words: [lo * 150, hi * 150], from: m.length }; };
    const lite = (r) => ({ id: r.id, url: r.url || "https://www.youtube.com/watch?v=" + r.id, title: r.title, channel: r.channel || "", views: r.views ?? null, age: r.age || null, days: r.days ?? null, duration: r.duration || null });
    const searchYT = async (q, sp) => { const url = "https://www.youtube.com/results?search_query=" + encodeURIComponent(q) + (sp ? "&sp=" + sp : ""); await cdp.nav(url, 7000); const rows = parseCards((await cdp.ev(TEXT(3)))?.text); return { url, rows: [...new Map(rows.map((r) => [r.id, r])).values()] }; };
    const corpus2 = [...new Map([...all.filter((v) => v.relevant && !v.dq && !v.lang), ...popularVideos].filter((v) => v.title && v.views != null).map((v) => [v.id, v])).values()];
    const overall = median(corpus2.map((v) => v.views)) || 1;
    let skipRe = null; try { if (cfg.disqualify?.skip_words) skipRe = new RegExp(cfg.disqualify.skip_words, "i"); } catch (e) {}
    const inNiche = (t) => (!must || must.test(t || "")) && !(skipRe && skipRe.test(t || ""));
    const aliasAll = [...Object.values(cfg.famous_alias || {}).flat(), ...(cfg.famous_seed || [])].map((x) => x.toLowerCase());
    const nameWords2 = new Set([...(famous || []).map((x) => x.name), ...(news?.names || []).map((x) => x.name), ...aliasAll].flatMap((x) => x.toLowerCase().split(/\s+/)).filter((w) => !/^(killer|serial|the|state|night|river|clown|little|golden|green)$/.test(w)));
    for (const n of news?.names || []) if (n.youtube) n.suggest = lengthOf(n.youtube.top.filter((v) => !v.news_channel));

    // weekly checks: famous killers and title phrases change slowly, so they are searched once a week and reused in between
    const weekFile = path.join(D, "weekly_checks.json"); const week = readJson(weekFile, {});
    const weekFresh = (t) => !FULL && !QUICK && t && Date.now() - new Date(t).getTime() < 6.5 * 864e5;
    const saveWeek = () => { try { fs.writeFileSync(weekFile, JSON.stringify(week)); } catch (e) { fail("weekly checks file", e); } };
    const famCached = weekFresh(week.famous_at) && week.famous;
    // famous killers: the biggest video ever on the name, and is the name getting views again right now
    try {
      const fam = famous || []; const order = (cfg.famous_seed || []).map((s) => s.toLowerCase());
      const fromData = fam.filter((x) => x.videos_count && x.in_news !== "breaking").slice(0, QUICK ? 2 : 7);
      const alias = Object.fromEntries(Object.entries(cfg.famous_alias || {}).map(([n, a]) => [n.toLowerCase(), a.map((x) => x.toLowerCase())]));
      const hasName = (name) => { const keys = [name.split(" ").pop().toLowerCase(), ...(alias[name.toLowerCase()] || [])]; return (r) => { const t = (r.title || "").toLowerCase(); return keys.some((q) => t.includes(q)); }; };
      const fromSeed = fam.filter((x) => x.seed && !fromData.includes(x)).sort((a, b) => order.indexOf(a.name.toLowerCase()) - order.indexOf(b.name.toLowerCase())).slice(0, QUICK ? 2 : (cfg.famous_checks || 14) - fromData.length);
      const top = famCached ? [] : [...fromData, ...fromSeed];
      if (famCached) log("  famous killers: reused the weekly check from " + week.famous_at.slice(0, 10) + " (run with --full to search again)");
      for (const [i, fk] of top.entries()) {
        status("running", "famous killer " + (i + 1) + "/" + top.length + ": " + fk.name);
        const has = hasName(fk.name);
        try {
          const a = await searchYT('"' + fk.name + '"', "CAMSAhAB"); // most viewed ever
          const m = await searchYT('"' + fk.name + '"', "EgQIBBAB"); // uploaded this month
          const allTime = a.rows.filter(has).sort((x, y) => (y.views || 0) - (x.views || 0));
          const recent = m.rows.filter((r) => has(r) && r.days != null && r.days <= 30).sort((x, y) => (y.views || 0) - (x.views || 0));
          const week = recent.filter((r) => r.days <= F.timeframe_days);
          fk.all_time = { search_url: a.url, max_views: allTime[0]?.views || 0, over_1m: allTime.filter((r) => (r.views || 0) >= 1e6).length, top: allTime.slice(0, 5).map(lite) };
          fk.recent = { search_url: m.url, videos: recent.length, channels: new Set(recent.map((r) => (r.channel || "").toLowerCase())).size, best_views: recent[0]?.views || 0, over_min: recent.filter((r) => (r.views || 0) >= F.views_min).length, this_week: week.length, week_over_min: week.filter((r) => (r.views || 0) >= F.views_min).length, week_best: week[0]?.views || 0, top: recent.slice(0, 5).map(lite) };
          fk.best_ever = Math.max(fk.max_views || 0, fk.all_time.max_views);
          fk.active_now = fk.recent.over_min >= 2; fk.untouched = fk.best_ever >= 1e6 && fk.recent.over_min === 0;
          fk.suggest = lengthOf([...recent.filter((r) => (r.views || 0) >= F.views_min), ...allTime]);
          if (!a.rows.length && !m.rows.length) notChecked.push("YouTube search gave nothing for " + fk.name);
          log("  " + fk.name + ": best ever " + k(fk.best_ever) + ", this month " + fk.recent.videos + " videos (" + fk.recent.over_min + " over " + k(F.views_min) + "), best " + k(fk.recent.best_views));
        } catch (e) { fail("famous " + fk.name, e); }
      }
      // old hits that only one old channel made: is anybody covering them now?
      const old = famCached ? [] : fam.filter((x) => !x.all_time && x.videos_count && x.max_views >= 800000).slice(0, QUICK ? 0 : 6);
      for (const fk of old) {
        status("running", "old hit, anyone covering it now: " + fk.name);
        try { const has = hasName(fk.name); const m = await searchYT('"' + fk.name + '"', "EgQIBBAB"); const recent = m.rows.filter((r) => has(r) && r.days != null && r.days <= 30).sort((x, y) => (y.views || 0) - (x.views || 0));
          fk.recent = { search_url: m.url, videos: recent.length, channels: new Set(recent.map((r) => (r.channel || "").toLowerCase())).size, best_views: recent[0]?.views || 0, over_min: recent.filter((r) => (r.views || 0) >= F.views_min).length, this_week: recent.filter((r) => r.days <= F.timeframe_days).length, top: recent.slice(0, 4).map(lite) };
          fk.best_ever = fk.max_views; fk.active_now = fk.recent.over_min >= 2; fk.untouched = fk.recent.over_min === 0; fk.suggest = lengthOf(fk.videos || []);
        } catch (e) { fail("old hit " + fk.name, e); }
      }
      const FK = ["all_time", "recent", "best_ever", "active_now", "untouched", "suggest"];
      if (famCached) { for (const fk of fam) { const c = week.famous[fk.name.toLowerCase()]; if (c) for (const f of FK) if (c[f] !== undefined) fk[f] = c[f]; } }
      else if (!QUICK) { week.famous_at = new Date().toISOString(); week.famous = Object.fromEntries(fam.filter((x) => x.recent).map((x) => [x.name.toLowerCase(), Object.fromEntries(FK.map((f) => [f, x[f]]))])); saveWeek(); }
      famous = fam.filter((x) => x.videos_count || x.all_time).sort((a, b) => +(b.in_news === "breaking") - +(a.in_news === "breaking") || +(b.active_now || false) - +(a.active_now || false) || (b.best_ever || b.max_views || 0) - (a.best_ever || a.max_views || 0));
    } catch (e) { fail("famous checks", e); }

    // words and phrases: how much above the usual views do titles with them get, and do they really come up on YouTube
    try {
      const POWER = (cfg.power_words || "evil,inhuman,demonic,disturbing,violent,brutal,sadistic,twisted,chilling,horrifying,sinister,depraved,unthinkable,traumatized,traumatised,darkest,darker,dark,pure evil,real evil,monster,nightmare,horror,shocking,terrifying,gruesome,savage,heinous,vile,sick,psychopath,insane,cold-blooded,ruthless,cruel,wicked,creepy,haunting,unspeakable,graphic,warning,banned,don't google,netflix,too evil,never heard,no idea,realizes,caught,exposed,confession,interrogation,bodycam,death row,executed,final words,last words,life in prison,hours,compilation,cases,levels").split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
      const statOf = (label, vs) => { vs = vs.slice().sort((a, b) => (b.views || 0) - (a.views || 0)); const md = median(vs.map((v) => v.views)); return { phrase: label, channels: new Set(vs.map((v) => (v.channel || "").toLowerCase())).size, videos: vs.length, median_views: md, lift: vs.length >= 3 && md != null ? Math.round((md / overall) * 10) / 10 : null, best: vs[0] ? { id: vs[0].id, title: vs[0].title, channel: vs[0].channel || "", views: vs[0].views } : null }; };
      const wordRe = (w) => new RegExp("(^|[^\\p{L}])" + rx(w) + "($|[^\\p{L}])", "iu");
      K.overall_median = overall;
      K.power_words = POWER.map((w) => { const re = wordRe(w); return statOf(w, corpus2.filter((v) => re.test(v.title))); }).filter((x) => x.videos >= 2).sort((a, b) => +(b.channels >= 3) - +(a.channels >= 3) || (b.lift || 0) - (a.lift || 0));
      const BASEW = new Set("true crime serial killer killers documentary documentaries story stories case cases full episode murder real doku the a of".split(" "));
      const withLift = (titlePhrases || []).map((p) => ({ ...p, lift: p.videos >= 3 && p.median_views != null ? Math.round((p.median_views / overall) * 10) / 10 : null }));
      K.base_phrases = withLift.filter((p) => p.phrase.split(" ").every((w) => BASEW.has(w))).slice(0, 8);
      K.hook_phrases = withLift.filter((p) => !p.phrase.split(" ").every((w) => BASEW.has(w)) && p.videos >= 4 && !aliasAll.some((al) => al.includes(p.phrase) || p.phrase.includes(al))).sort((a, b) => (b.lift || 0) - (a.lift || 0)).slice(0, 30);
      // your own titles: which ones beat your usual, and which running words they use
      const ownVids = [...new Map([...(own0.latest || []), ...(own0.popular || [])].filter((v) => v.views != null).map((v) => [v.id, v])).values()].sort((a, b) => b.views - a.views);
      const ownMed = median((own0.latest || []).map((v) => v.views)) || 1;
      K.own_titles = { median_views: ownMed, videos: ownVids.slice(0, 14).map((v) => ({ id: v.id, title: v.title, views: v.views, age: v.age, x: Math.round((v.views / ownMed) * 10) / 10, words: [...K.power_words.filter((p) => wordRe(p.phrase).test(v.title)).map((p) => p.phrase), ...K.hook_phrases.filter((p) => v.title.toLowerCase().includes(p.phrase)).map((p) => p.phrase)].slice(0, 6) })) };
      // search the phrases on YouTube (this month) — do results with these exact words really exist and get views
      const toCheck = [...new Set([...(cfg.title_phrases || []), ...K.hook_phrases.slice(0, 6).map((p) => p.phrase), ...K.power_words.filter((p) => p.channels >= 3).slice(0, 4).map((p) => p.phrase + " serial killer")])].slice(0, QUICK ? 3 : (cfg.phrase_checks || 14));
      K.phrase_checks = [];
      const phCached = weekFresh(week.phrases_at) && Array.isArray(week.phrase_checks);
      if (phCached) { K.phrase_checks = week.phrase_checks; K.phrase_checks_from = week.phrases_at; log("  title phrases: reused the weekly check from " + week.phrases_at.slice(0, 10) + " (run with --full to search again)"); }
      for (const [i, p] of (phCached ? [] : toCheck).entries()) {
        status("running", "phrase on YouTube " + (i + 1) + "/" + toCheck.length + ": " + p);
        try { const quoted = !/ serial killer$/.test(p) || (cfg.title_phrases || []).includes(p); const own = /crime|killer|murder|death row|execut/i.test(p); const s = await searchYT((quoted ? '"' + p + '"' : p) + (own ? "" : " " + (cfg.phrase_context || "true crime")), "EgQIBBAB"); const need = (quoted ? [p] : p.replace(/ serial killer$/, "").split(" ")).map((w) => w.toLowerCase().replace(/[’']/g, ""));
          const hit = s.rows.filter((r) => { const t = (r.title || "").toLowerCase().replace(/[’']/g, ""); return r.days != null && r.days <= 30 && need.every((w) => t.includes(w)) && inNiche(r.title); }).sort((a, b) => (b.views || 0) - (a.views || 0));
          K.phrase_checks.push({ phrase: p, search_url: s.url, results_read: s.rows.length, videos: hit.length, channels: new Set(hit.map((r) => (r.channel || "").toLowerCase())).size, median_views: median(hit.map((r) => r.views)), over_min: hit.filter((r) => (r.views || 0) >= F.views_min).length, this_week: hit.filter((r) => r.days <= F.timeframe_days).length, top: hit.slice(0, 3).map(lite) });
        } catch (e) { fail("phrase " + p, e); }
      }
      if (!phCached && !QUICK && K.phrase_checks.length) { week.phrases_at = new Date().toISOString(); week.phrase_checks = K.phrase_checks; saveWeek(); }
    } catch (e) { fail("words and phrases", e); }

    // channels to copy and new ideas: small channels where MOST videos get views (a style to copy), and new channels where one video boomed
    try {
      const known = new Set(snapshot.channels.map((c) => (c.name || "").toLowerCase()));
      const rejFile = path.join(D, "copy_rejects.json"); const rejects = readJson(rejFile, {}); for (const [n2, t] of Object.entries(rejects)) if (Date.now() - t > 14 * 864e5) delete rejects[n2];
      const outlet = outletMatcher(cfg.news?.outlets || []); const isNewsCh = (c) => !!outlet(c) || /\b(news|live|tv|radio)\b/i.test(c);
      // discovery: this week's videos for the niche's own search words, to reach channels outside your feeds
      const disc = []; const DQ = (cfg.discovery_queries || ["serial killer documentary", "true crime documentary", "death row inmates", "killers in prison today", "executed this week", "serial killers ranked", "most evil killers", "murder case documentary", "killer caught", "firing squad execution", "life in prison killer", "notorious inmates"]).slice(0, QUICK ? 2 : 24);
      for (const [i, q] of DQ.entries()) { status("running", "discovery search " + (i + 1) + "/" + DQ.length + ": " + q); try { const s = await searchYT(q, "EgQIAxAB"); for (const r of s.rows) if (r.days != null && r.days <= F.timeframe_days && (r.views || 0) >= F.views_min && r.channel && inNiche(r.title) && !isNewsCh(r.channel)) disc.push({ ...r, found_by: q }); } catch (e) { fail("discovery " + q, e); } }
      K.discovery = { queries: DQ.length, videos: new Set(disc.map((r) => r.id)).size };
      log("  discovery: " + K.discovery.videos + " videos over " + k(F.views_min) + " from " + DQ.length + " searches");
      const byCh = new Map();
      const addC = (v) => { const key = v.channel.toLowerCase(); if (known.has(key) || rejects[key] || v.channel === cfg.name || (subsCache[key] != null && subsCache[key] > SUBS_CAP)) return; const e = byCh.get(key) || { name: v.channel, vs: new Map() }; e.vs.set(v.id, v); byCh.set(key, e); };
      for (const v of all) if (v.relevant && !v.dq && !v.lang && v.channel && isFresh(v) && small(v) && inNiche(v.title)) addC(v);
      for (const v of disc) addC(v);
      const cands = [...byCh.values()].map((e) => { const vs = [...e.vs.values()]; return { name: e.name, vs, views: vs.reduce((a, v) => a + (v.views || 0), 0) }; }).sort((a, b) => b.vs.length - a.vs.length || b.views - a.views).slice(0, QUICK ? 3 : (cfg.copy_channel_checks || 24));
      const commonPhrase = (titles) => { const cnt = new Map(); for (const t of titles) { const w = t.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean); const once = new Set(); for (let n = 2; n <= 5; n++) for (let i = 0; i + n <= w.length; i++) once.add(w.slice(i, i + n).join(" ")); for (const g of once) cnt.set(g, (cnt.get(g) || 0) + 1); } const best = [...cnt].filter(([, c]) => c >= 3).sort((a, b) => b[1] * b[0].split(" ").length - a[1] * a[0].split(" ").length)[0]; return best ? { phrase: best[0], in_titles: best[1] } : null; };
      const BODY = new RegExp(cfg.copy_skip_words || "bodycam|body cam|dash ?cam|police|\\bcops?\\b|officer|interrogat|arrest|traffic stop|sheriff|trooper|\\b911\\b|karen", "i");
      const maxV = cfg.copy_max_videos || 80, hitFloor = cfg.copy_hit_views || F.views_min, boomV = cfg.boom_views || 5 * F.views_min;
      // consistent = most of the latest videos pass the floor. boom = a young channel with one video far above its usual.
      const classify = (c) => {
        const lv = (c.latest || []).filter((v) => v.views != null).slice(0, 12); const hits = lv.filter((v) => v.views >= hitFloor).length; const rate = lv.length ? Math.round((hits / lv.length) * 100) / 100 : null;
        const body = lv.length ? lv.filter((v) => BODY.test(v.title || "")).length / lv.length : 0; const base = { hits, checked: lv.length, hit_rate: rate };
        if (body >= 0.4) return { ...base, kind: null, why: "police / bodycam footage channel" };
        const REUP = /^\s*\[?new\]?\b|full episodes?|\bseason \d+|\bS\d+\s?E\d+\b|⚠️/i; // somebody else's TV episode uploaded again: nothing to copy
        if (lv.length && lv.filter((v) => REUP.test(v.title || "")).length / lv.length >= 0.4) return { ...base, kind: null, why: "re-uploads of TV episodes", reject: true };
        if (c.total_videos != null && c.total_videos > maxV) return { ...base, kind: null, why: "more than " + maxV + " videos", reject: true };
        if (lv.length >= 4 && hits >= 3 && rate >= 0.5) return { ...base, kind: "consistent" };
        if (!lv.length && (c.median_views || 0) >= hitFloor) return { ...base, kind: "consistent" };
        if ((c.total_videos == null || c.total_videos <= 40) && (c.best_views || 0) >= Math.max(boomV, 10 * (c.median_views || 0))) return { ...base, kind: "boom" };
        return { ...base, kind: null, why: "no pattern" };
      };
      const copy = [], booms = [], dropped = [];
      for (const [i, e] of cands.entries()) {
        status("running", "small channel " + (i + 1) + "/" + cands.length + ": " + e.name);
        try {
          const best = e.vs.slice().sort((a, b) => (b.views || 0) - (a.views || 0))[0];
          await cdp.nav(best.url, 6000); const cid = await cdp.ev("(()=>{try{return window.ytInitialPlayerResponse.videoDetails.channelId}catch(e){return null}})()");
          if (!cid) { notChecked.push("Channel page not found for " + e.name); continue; }
          const url = "https://www.youtube.com/channel/" + cid + "/videos"; const ch = await collectChannel(url, "oldest"); const st = channelStats(ch);
          if (ch.subs != null) subsCache[e.name.toLowerCase()] = ch.subs;
          if (ch.subs != null && ch.subs > SUBS_CAP) { dropped.push(e.name + " (" + k(ch.subs) + " subs)"); continue; }
          const cl = classify({ total_videos: ch.total_videos, latest: ch.latest, median_views: st.median_views, best_views: best.views });
          if (cl.reject) rejects[e.name.toLowerCase()] = Date.now();
          if (!cl.kind) { dropped.push(e.name + " (" + cl.why + ")"); continue; }
          const row = { name: e.name, url, subs: ch.subs ?? null, total_videos: ch.total_videos ?? null, oldest_age: ch.oldest?.age || null, median_views: st.median_views, hits: cl.hits, checked: cl.checked, hit_rate: cl.hit_rate, fresh_hits: e.vs.length, fresh_views: e.views, is_new: ch.total_videos != null && ch.total_videos <= 40, style: commonPhrase((ch.latest || []).map((v) => v.title)), best: lite({ ...best, channel: e.name }), latest: (ch.latest || []).slice(0, 8).map((v) => lite({ ...v, channel: e.name })), found_by: best.found_by || null };
          (cl.kind === "consistent" ? copy : booms).push(row);
        } catch (e2) { fail("small channel " + e.name, e2); }
      }
      // small channels found behind the breaking names
      for (const n of news?.names || []) for (const c of n.youtube?.channels || []) {
        if ((c.video.views || 0) < F.views_min || [...copy, ...booms].some((x) => x.name === c.name) || (c.subs != null && c.subs > SUBS_CAP)) continue;
        const cl = classify({ total_videos: c.total_videos, latest: [], median_views: c.median_views, best_views: c.video.views }); if (!cl.kind) continue;
        (cl.kind === "consistent" ? copy : booms).push({ name: c.name, url: c.url, subs: c.subs, total_videos: c.total_videos, oldest_age: null, median_views: c.median_views, hits: null, checked: 0, hit_rate: null, fresh_hits: 1, fresh_views: c.video.views, is_new: c.total_videos != null && c.total_videos <= 40, style: null, best: lite(c.video), latest: [], from_news: n.name });
      }
      K.copy_channels = copy.sort((a, b) => (b.hit_rate ?? 0.5) - (a.hit_rate ?? 0.5) || (b.median_views || 0) - (a.median_views || 0));
      K.copy_dropped = dropped.slice(0, 30);
      // new ideas are kept between runs, so the list grows with every automatic run
      const ideasFile = path.join(D, "ideas.json"); let store = readJson(ideasFile, []); const stamp = new Date().toISOString();
      for (const b of booms) { const old = store.find((x) => x.name.toLowerCase() === b.name.toLowerCase()); if (old) Object.assign(old, b, { first_seen: old.first_seen, last_seen: stamp, seen: (old.seen || 1) + 1 }); else store.push({ ...b, first_seen: stamp, last_seen: stamp, seen: 1 }); }
      store = store.filter((x) => Date.now() - new Date(x.last_seen).getTime() < 45 * 864e5).sort((a, b) => (a.first_seen < b.first_seen ? 1 : a.first_seen > b.first_seen ? -1 : (b.best?.views || 0) - (a.best?.views || 0)));
      fs.writeFileSync(ideasFile, JSON.stringify(store, null, 1));
      K.ideas = store.slice(0, 60).map((x) => ({ ...x, is_new: x.first_seen === stamp })); K.ideas_new = booms.filter((b) => store.find((x) => x.name === b.name)?.first_seen === stamp).length;
      log("  small channels: " + copy.length + " with steady hits, " + booms.length + " with one boomed video (" + K.ideas_new + " new), " + dropped.length + " dropped");
      fs.writeFileSync(cacheFile, JSON.stringify(subsCache)); fs.writeFileSync(rejFile, JSON.stringify(rejects));
    } catch (e) { fail("channels to copy", e); }

    // languages: where does this niche get views THIS WEEK, on what size of channel, and is the breaking name covered there (langs.mjs)
    try {
      const english = new Set([...all.filter((v) => !v.lang).map((v) => v.channel), ...snapshot.channels.map((c) => c.name), ...subsChannels.map((c) => c.name), ...(news?.names || []).flatMap((n) => (n.youtube?.top || []).map((v) => v.channel)), ...(famous || []).flatMap((x) => [...(x.all_time?.top || []), ...(x.recent?.top || [])].map((v) => v.channel))].filter(Boolean).map((c) => c.toLowerCase()));
      Object.assign(K, await languageCheck({ cdp, searchYT, cfg, F, langs, names: (news?.names || []).filter((x) => x.breaking), english, skipRe, subsCache, QUICK, status, fail }));
      fs.writeFileSync(cacheFile, JSON.stringify(subsCache));
    } catch (e) { fail("languages", e); }

    // thumbnails: the words on them and the layout, so repeated templates show up
    try {
      status("running", "reading thumbnails");
      const want = new Map(); const addT = (v, ch) => { if (v && v.id && !want.has(v.id)) want.set(v.id, { id: v.id, views: v.views ?? null, channel: ch || v.channel || "", title: v.title || "", age: v.age || null }); };
      [...(own0.latest || []).slice(0, 12), ...(own0.popular || []).slice(0, 8)].forEach((v) => addT(v, cfg.name));
      for (const n of news?.names || []) (n.youtube?.top || []).slice(0, 6).forEach((v) => addT(v));
      for (const fk of famous || []) { (fk.videos || []).slice(0, 3).forEach((v) => addT(v)); (fk.all_time?.top || []).slice(0, 3).forEach((v) => addT(v)); (fk.recent?.top || []).slice(0, 3).forEach((v) => addT(v)); }
      for (const c of K.copy_channels || []) (c.latest || []).forEach((v) => addT(v, c.name));
      breakouts.forEach((v) => addT(v)); all.filter((v) => isFresh(v) && v.relevant && small(v) && !v.lang).sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 30).forEach((v) => addT(v));
      for (const c of [...snapshot.channels, ...subsChannels]) { (c.latest || []).slice(0, 8).forEach((v) => addT(v, c.name)); (c.popular || []).slice(0, 4).forEach((v) => addT(v, c.name)); }
      const list = [...want.values()].slice(0, cfg.thumb_max || 340);
      const T = await analyzeThumbs(list.map((v) => v.id), { log });
      const rows = list.filter((v) => T.has(v.id)).map((v) => ({ ...v, ...T.get(v.id) })); // each row: text, words, sig (layout in words), geo (where the face and the words are, 0..1)
      K.thumbs = Object.fromEntries(rows.map((v) => [v.id, { text: v.text, sig: v.sig }]));
      const medF = (xs) => { xs = xs.slice().sort((a, b) => a - b); return Math.round(xs[Math.floor(xs.length / 2)] * 100) / 100; }; // the shared median rounds to whole numbers, these are fractions of the picture
      const medBox = (bs) => (bs.length ? { x: medF(bs.map((b) => b.x)), y: medF(bs.map((b) => b.y)), w: medF(bs.map((b) => b.w)), h: medF(bs.map((b) => b.h)) } : null);
      const geoOf = (vs) => ({ face: medBox(vs.map((v) => v.geo?.face).filter(Boolean)), text: medBox(vs.map((v) => v.geo?.text).filter(Boolean)), lines: median(vs.map((v) => v.geo?.lines).filter(Boolean)) || 2 });
      const subsOf = (v) => subsCache[(v.channel || "").toLowerCase()] ?? null; const smallHit = (v) => { const sb = subsOf(v); return sb != null && sb <= F.subs_max * 5 && (v.views || 0) >= F.views_min; };
      const ex = (v) => ({ id: v.id, title: v.title, channel: v.channel, views: v.views, age: v.age, text: v.text, subs: subsOf(v), small: smallHit(v) });
      const groups = new Map(); for (const v of rows) { if (v.sig === "picture only") continue; const g = groups.get(v.sig) || []; g.push(v); groups.set(v.sig, g); }
      K.thumb_templates = [...groups].map(([sig, vs]) => { vs.sort((a, b) => (b.views || 0) - (a.views || 0)); const ord = [...vs.filter(smallHit), ...vs.filter((v) => !smallHit(v))]; const seen = new Set(); const examples = ord.filter((v) => { const c = (v.channel || "").toLowerCase(); if (seen.has(c)) return false; seen.add(c); return true; }).slice(0, 8).map(ex); const short = [...new Set(ord.filter((v) => v.words.length >= 1 && v.words.length <= 6 && v.text === v.text.toUpperCase() && !(v.channel || "").toUpperCase().replace(/[^A-Z0-9]/g, "").includes(v.words.join(""))).map((v) => v.text))].slice(0, 6); return { layout: sig, channels: new Set(vs.map((v) => (v.channel || "").toLowerCase())).size, videos: vs.length, median_views: median(vs.map((v) => v.views)), small_channels: new Set(vs.filter(smallHit).map((v) => (v.channel || "").toLowerCase())).size, examples, geo: geoOf(vs), sample_texts: short }; }).sort((a, b) => b.channels - a.channels);
      // your own channel: which of your thumbnails beat your usual
      const ownIds = new Set([...(own0.latest || []), ...(own0.popular || [])].map((v) => v.id)); const ownRows = rows.filter((v) => ownIds.has(v.id) && v.views != null).sort((a, b) => b.views - a.views);
      const ownUsual = median((own0.latest || []).map((v) => v.views)) || 1; const oc = new Map(); ownRows.forEach((v) => oc.set(v.sig, (oc.get(v.sig) || 0) + 1));
      K.own_thumbs = { median_views: ownUsual, usual_layout: [...oc].sort((a, b) => b[1] - a[1])[0]?.[0] || null, videos: ownRows.slice(0, 12).map((v) => ({ ...ex(v), layout: v.sig, geo: v.geo, x: Math.round((v.views / ownUsual) * 10) / 10 })) };
      const ownWin = K.own_thumbs.videos.find((v) => v.x >= 3 && v.views >= 1000 && v.geo?.text);
      // the 2–3 templates to use: your own winner first (when there is one), then the face + words layouts most channels use with the most views
      const pool = K.thumb_templates.filter((t) => /^face (left|right|middle) \+ text/.test(t.layout) && t.channels >= 4 && t.geo.face && t.geo.text).sort((a, b) => b.channels * (b.median_views || 0) - a.channels * (a.median_views || 0));
      K.thumb_final = [...(ownWin ? [{ key: "YOURS", yours: true, layout: ownWin.layout, geo: ownWin.geo, channels: 1, videos: oc.get(ownWin.layout) || 1, median_views: ownWin.views, sample_texts: [ownWin.text], examples: K.own_thumbs.videos.filter((v) => v.layout === ownWin.layout).slice(0, 4), note: "Your own video with this thumbnail got " + k(ownWin.views) + " views, " + ownWin.x + " times your usual " + k(ownUsual) + "." }] : []),
        ...pool.filter((t) => !ownWin || t.layout !== ownWin.layout).slice(0, ownWin ? 2 : 3).map((t, i) => ({ key: "ABC"[i], layout: t.layout, geo: t.geo, channels: t.channels, videos: t.videos, median_views: t.median_views, small_channels: t.small_channels, sample_texts: t.sample_texts, examples: t.examples.slice(0, 4), note: "Used by " + t.channels + " channels in this run (" + t.videos + " videos, usual " + k(t.median_views) + " views)" + (t.small_channels ? "; " + t.small_channels + " of them are small channels that passed " + k(F.views_min) + "." : ".") }))];
      const TS = new Set("THE A AN OF TO IN ON FOR AND OR IS ARE WAS IT THIS THAT WITH BY AT FROM".split(" "));
      const tg = new Map(); for (const v of rows) { const once = new Set(); for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= v.words.length; i++) { const g = v.words.slice(i, i + n); if (n === 1 && (g[0].length < 4 || TS.has(g[0]) || /^\d+$/.test(g[0]))) continue; if (n > 1 && (TS.has(g[0]) && TS.has(g[n - 1]))) continue; const ph = g.join(" "); const chn = (v.channel || "").toUpperCase().replace(/[^A-Z0-9 ]/g, ""); if (chn.includes(ph) || chn.replace(/ /g, "").includes(ph.replace(/ /g, "")) || g.every((w) => nameWords2.has(w.toLowerCase()))) continue; once.add(ph); } for (const g of once) { const e = tg.get(g) || []; e.push(v); tg.set(g, e); } }
      let tp = [...tg].map(([phrase, vs]) => ({ phrase, channels: new Set(vs.map((v) => (v.channel || "").toLowerCase())).size, videos: vs.length, median_views: median(vs.map((v) => v.views)), best: ex(vs.sort((a, b) => (b.views || 0) - (a.views || 0))[0]) })).filter((p) => p.channels >= 2).sort((a, b) => b.channels - a.channels || b.phrase.split(" ").length - a.phrase.split(" ").length || (b.median_views || 0) - (a.median_views || 0));
      tp = tp.filter((p, i) => !tp.slice(0, i).some((q) => q.phrase.includes(p.phrase) && q.channels >= p.channels));
      K.thumb_phrases = tp.slice(0, 40);
      K.thumb_texts = rows.filter((v) => v.text && v.views != null).sort((a, b) => b.views - a.views).slice(0, 60).map((v) => ({ ...ex(v), layout: v.sig }));
      // a channel that changed its thumbnail style once and got far more views with it
      const perCh = new Map(); for (const v of rows) { if (!v.channel || v.views == null) continue; const l = perCh.get(v.channel) || []; l.push(v); perCh.set(v.channel, l); }
      K.thumb_shifts = [];
      for (const [chName, vs] of perCh) { if (vs.length < 6) continue; const cnt = new Map(); vs.forEach((v) => cnt.set(v.sig, (cnt.get(v.sig) || 0) + 1)); const usual = [...cnt].sort((a, b) => b[1] - a[1])[0][0]; const md = median(vs.map((v) => v.views)) || 1; for (const v of vs) if (v.sig !== usual && v.views >= 3 * md) K.thumb_shifts.push({ channel: chName, usual_layout: usual, median_views: md, layout: v.sig, used_again: cnt.get(v.sig) - 1, video: ex(v) }); }
      K.thumb_shifts.sort((a, b) => (b.video.views || 0) / b.median_views - (a.video.views || 0) / a.median_views); K.thumb_shifts = K.thumb_shifts.slice(0, 12);
    } catch (e) { notChecked.push("Thumbnails were not read: " + (e.message || e).toString().slice(0, 160)); log("thumbnails failed: " + (e.message || e)); }
  }

  // ---------- 7. report ----------
  stage = STAGES.length - 1; status("running", "building report");
  if (cdp.state.hiddenNavs) notChecked.push(`The browser window was hidden for ${cdp.state.hiddenNavs} of ${cdp.state.navs} page loads and could not be brought back; those pages may be incomplete. Keep the profile window visible during a run.`);
  const slim = (v) => ({ id: v.id, url: v.url, title: v.title, channel: v.channel || "", subs: v.subs ?? null, views: v.views ?? null, age: v.age || null, days: v.days ?? null, duration: v.duration || null, mult: v.mult || null, velocity: v.velocity, sources: v.sources, tags: v.tags, is_new: v.is_new, lang: v.lang || null });
  const freshAll = all.filter((v) => isFresh(v) && v.relevant && small(v));
  const outside = all.filter((v) => isFresh(v) && !v.lang && !(v.relevant && small(v))).sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 30);
  const fmt = new Map();
  for (const v of freshAll) for (const tag of v.tags) { const e = fmt.get(tag) || { tag, videos: 0, views: 0, chans: new Set(), list: [] }; e.videos++; e.views += v.views || 0; if (v.channel) e.chans.add(v.channel); e.list.push(v); fmt.set(tag, e); }
  const formats = [...fmt.values()].map((e) => ({ tag: e.tag, videos: e.videos, channels: e.chans.size, views: e.views, examples: e.list.sort((a, b) => b.views - a.views).slice(0, 4).map(slim) })).sort((a, b) => b.channels - a.channels || b.views - a.views);
  const STOPW = new Set("the a an of to in on for and or from with by at is are was were be this that it its you your we our they their as not no so vs".split(" "));
  const grams = new Map();
  for (const v of freshAll) { const w = v.title.toLowerCase().replace(/[^\p{L}\p{N}$' ]+/gu, " ").split(/\s+/).filter(Boolean); const once = new Set(); for (let n = 2; n <= 5; n++) for (let i = 0; i + n <= w.length; i++) { const g = w.slice(i, i + n); if (STOPW.has(g[0]) || STOPW.has(g[n - 1]) || g.every((x) => /^\d+$/.test(x))) continue; once.add(g.join(" ")); } for (const g of once) { const e = grams.get(g) || { phrase: g, videos: 0, views: 0, chans: new Set(), ex: null }; e.videos++; e.views += v.views || 0; if (v.channel) e.chans.add(v.channel); if (!e.ex || (v.views || 0) > e.ex.views) e.ex = { id: v.id, title: v.title, views: v.views }; grams.set(g, e); } }
  let phrases = [...grams.values()].filter((e) => e.chans.size >= 2).sort((a, b) => b.chans.size - a.chans.size || b.phrase.split(" ").length - a.phrase.split(" ").length || b.views - a.views);
  phrases = phrases.filter((p, i) => !phrases.slice(0, i).some((q) => q.phrase.includes(p.phrase) && q.chans.size >= p.chans.size)).slice(0, 16).map((e) => ({ phrase: e.phrase, channels: e.chans.size, videos: e.videos, views: e.views, example: e.ex }));
  // how many would pass with the standard filters — shows whether this niche's own filters are too strict
  const STD = loadConfig()._filters_default;
  const stdCount = all.filter((v) => !v.dq && !v.lang && v.relevant && small(v) && v.days != null && v.days <= STD.timeframe_days && (v.views || 0) >= STD.views_min).length;
  const report = {
    niche: NICHE, name: cfg.name, handle: cfg.handle, date: DATE, generated_at: new Date().toISOString(), duration_sec: Math.round((Date.now() - T0) / 1000), quick: QUICK, filters: F, compared_with: prevFile ? prevFile.slice(9, 19) : null,
    summary: { videos_seen: all.length, fresh_outliers: freshAll.length, new_today: freshAll.filter((v) => v.is_new).length, open: breakouts.filter((b) => b.deep?.saturation?.status === "OPEN").length, new_channels: newChannels.length, disqualified, errors: errors.length, breaking_names: news ? news.names.filter((n) => n.breaking).length : null, with_standard_filters: stdCount, standard_filters: { timeframe_days: STD.timeframe_days, views_min: STD.views_min } },
    own: { name: cfg.name, url: `https://www.youtube.com/channel/${cfg.channel_id}/videos`, subs: own.subs ?? null, subs_delta: own.subs_delta ?? null, total_videos: own.total_videos ?? null, ctr_baseline: cfg.ctr_baseline ?? null, uploads: ownUploads.map((v) => ({ id: v.id, url: v.url, title: v.title, views: v.views, age: v.age, days: v.days, duration: v.duration, delta_views: v.delta_views ?? null, analytics: v.analytics || null })) },
    breakouts: breakouts.map((b) => ({ ...slim(b), score: b.score, deep: b.deep || null, gate: b.gate, proof: b.proof })),
    formats, phrases,
    wall: freshAll.sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 72).map(slim),
    outside: outside.map(slim), niche_words: [...vocab.seed, ...vocab.words].slice(0, 80), skipped_big_channels: tooBig,
    watchlist: snapshot.channels.filter((c) => !c.ours).map((c) => { const st = channelStats(c); const fr = (c.latest || []).filter((v) => v.days != null && v.days <= F.timeframe_days).sort((a, b) => (b.views || 0) - (a.views || 0)); return { name: c.name, handle: c.handle, url: c.url, subs: c.subs ?? null, subs_delta: c.subs_delta ?? null, total_videos: c.total_videos ?? null, oldest_age: c.oldest?.age || null, ...st, fresh_uploads: fr.length, best_fresh: fr[0] ? { id: fr[0].id, title: fr[0].title, views: fr[0].views, age: fr[0].age } : null, error: c.error || (!(c.latest || []).length ? "no videos read" : null) }; }),
    new_channels: newChannels, swaps,
    languages: Object.fromEntries(Object.entries(langs).map(([L, rows]) => [L, [...new Map(rows.map((r) => [r.id, r])).values()].filter((r) => r.days != null && r.days <= 30).sort((a, b) => b.views - a.views).slice(0, 12).map((r) => ({ ...r, tags: tagsOf(r.title, cfg.formats) }))])),
    sidebar_finds: [...sidebarFinds.values()].sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 15),
    auto: !!process.env.NICHE_RADAR_AUTO, news, style: cfg.style || null, famous, title_phrases: titlePhrases ? titlePhrases.slice(0, 30) : null, my_phrases: myPhrases, subscriptions_read: subsChannels.length, ...K,
    errors, not_checked: notChecked,
  };
  fs.writeFileSync(path.join(D, `report_${DATE}.json`), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(D, "report_latest.json"), JSON.stringify(report, null, 1));

  // short digest (what Claude / the terminal reads — keeps tokens low)
  const dg = [];
  dg.push(`# ${cfg.name} (${NICHE}) — ${DATE} — ${report.duration_sec}s${QUICK ? " (quick)" : ""}`);
  dg.push(`seen ${all.length} videos | fresh outliers ${freshAll.length} (new today ${report.summary.new_today}) | OPEN ${report.summary.open} | new channels ${newChannels.length} | errors ${errors.length}`);
  if (stdCount > freshAll.length) dg.push(`with the standard filters (${STD.timeframe_days} days, ${k(STD.views_min)} views) there would be ${stdCount} instead of ${freshAll.length}`);
  dg.push(`own: ${k(own.subs)} subs${own.subs_delta ? ` (${own.subs_delta > 0 ? "+" : ""}${own.subs_delta})` : ""}; ` + ownUploads.slice(0, 3).map((v) => `${k(v.views)}@${v.age} ${v.analytics?.ctr ? "CTR " + v.analytics.ctr + " " : ""}"${v.title.slice(0, 40)}"`).join(" | "));
  if (news) { dg.push(`\n## In the news (last ${news.days} days; BREAKING = ${news.min_outlets}+ big outlets)`); if (!news.names.length) dg.push("no names found"); for (const n of news.names.slice(0, 12)) dg.push(`- ${n.breaking ? "BREAKING" : "watch"} | ${n.name} | ${n.kinds.slice(0, 2).join(", ") || "-"} | outlets ${n.outlets.length} (${n.outlets.slice(0, 5).join(", ")}), sources ${n.sources_total} | YouTube: ${n.youtube ? `${n.youtube.videos} videos this week, ${n.youtube.creator_videos} from creators, ${k(n.youtube.views)} views` : "not checked"}${n.in_feed?.videos ? ` | in your feed: ${n.in_feed.videos}` : ""}\n    ${(n.headlines[0]?.title || "").slice(0, 110)} — ${n.headlines[0]?.source || ""} ${n.headlines[0]?.url || ""}`); }
  if (news?.left_out?.length) dg.push("left out (not a killer): " + news.left_out.map((x) => x.name).join(", "));
  if (news) for (const n of news.names.filter((x) => x.youtube?.channels?.length)) dg.push("  channels on " + n.name + " [" + (n.verdict || "-") + "]: " + n.youtube.channels.map((c) => c.name + " (" + k(c.subs) + " subs, " + (c.total_videos ?? "?") + " videos, median " + k(c.median_views) + ") → " + k(c.video.views) + " in " + c.video.age + " " + c.url).join(" | "));
  if (famous) { dg.push("\n## Famous killers (most-viewed videos of watchlist + subscriptions)"); if (!famous.length) dg.push("none found"); famous.slice(0, 15).forEach((x) => dg.push("- " + x.name + (x.in_news ? " [IN NEWS]" : "") + " | " + x.channels + " channels, " + x.videos_count + " videos, best " + k(x.max_views) + " | " + (x.videos[0]?.title || "").slice(0, 80) + " — " + (x.videos[0]?.channel || "") + " " + (x.videos[0]?.url || ""))); }
  if (K.power_words) {
    for (const x of (famous || []).filter((y) => y.all_time || y.recent).slice(0, 16)) dg.push("  famous check " + x.name + (x.active_now ? " [ACTIVE NOW]" : x.untouched ? " [NOBODY NOW]" : "") + ": best ever " + k(x.best_ever) + (x.all_time ? " (" + x.all_time.over_1m + " videos over 1M)" : "") + " | this month " + (x.recent?.videos ?? "?") + " videos, " + (x.recent?.over_min ?? "?") + " over " + k(F.views_min) + ", best " + k(x.recent?.best_views) + " | this week " + (x.recent?.this_week ?? "?") + (x.recent?.top?.[0] ? " | " + x.recent.top[0].title.slice(0, 70) + " — " + x.recent.top[0].channel + " " + k(x.recent.top[0].views) + " " + x.recent.top[0].age + " " + x.recent.top[0].url : "") + (x.suggest ? " | length " + x.suggest.minutes.join("–") + " min" : ""));
    dg.push("\n## Power words (channels/videos/usual views/× the niche usual of " + k(K.overall_median) + ")"); dg.push(K.power_words.slice(0, 30).map((p) => p.phrase + " " + p.channels + "/" + p.videos + "/" + k(p.median_views) + "/" + (p.lift ?? "?") + "×").join(" · "));
    dg.push("\n## Hook phrases (same columns)"); dg.push((K.hook_phrases || []).slice(0, 24).map((p) => '"' + p.phrase + '" ' + p.channels + "/" + p.videos + "/" + k(p.median_views) + "/" + (p.lift ?? "?") + "×").join(" · "));
    if (K.phrase_checks?.length) { dg.push("\n## Phrases searched on YouTube, this month (videos/channels/usual views/over " + k(F.views_min) + ")"); K.phrase_checks.forEach((p) => dg.push("- " + p.phrase + ": " + p.videos + "/" + p.channels + "/" + k(p.median_views) + "/" + p.over_min + (p.top[0] ? " | " + p.top[0].title.slice(0, 70) + " — " + p.top[0].channel + " " + k(p.top[0].views) + " " + p.top[0].url : ""))); }
    if (K.own_titles) { dg.push("\n## Your titles (usual " + k(K.own_titles.median_views) + ")"); K.own_titles.videos.slice(0, 8).forEach((v) => dg.push("- " + k(v.views) + " (" + v.x + "×) " + v.age + " | " + v.title.slice(0, 80) + " | " + v.words.join(", "))); }
    if (K.thumb_templates) { dg.push("\n## Thumbnail layouts (channels/videos/usual views)"); K.thumb_templates.slice(0, 8).forEach((t) => dg.push("- " + t.layout + ": " + t.channels + "/" + t.videos + "/" + k(t.median_views) + " | " + t.examples.slice(0, 4).map((v) => v.channel + ' "' + (v.text || "").slice(0, 40) + '" ' + k(v.views) + " " + v.id).join(" ; "))); dg.push("thumbnail words on 2+ channels: " + (K.thumb_phrases || []).slice(0, 30).map((p) => p.phrase + " " + p.channels + "/" + k(p.median_views)).join(" · ")); if (K.thumb_shifts?.length) dg.push("thumbnail change that worked: " + K.thumb_shifts.slice(0, 5).map((s) => s.channel + ": " + s.layout + ' "' + (s.video.text || "").slice(0, 30) + '" ' + k(s.video.views) + " vs usual " + k(s.median_views) + " (" + s.usual_layout + "), used again " + s.used_again + " " + s.video.id).join(" ; ")); }
    if (K.thumb_final?.length) { dg.push("\n## Thumbnail templates to use"); K.thumb_final.forEach((t) => dg.push("- " + t.key + ": " + t.layout + " | " + t.note + " | face box " + JSON.stringify(t.geo.face) + " text box " + JSON.stringify(t.geo.text) + " lines " + t.geo.lines + " | words seen: " + (t.sample_texts || []).join(" ; ") + " | " + t.examples.map((v) => v.id).join(","))); if (K.own_thumbs) dg.push("your thumbnails (usual layout: " + K.own_thumbs.usual_layout + "): " + K.own_thumbs.videos.slice(0, 8).map((v) => k(v.views) + " " + v.x + "× " + v.layout + ' "' + (v.text || "").slice(0, 30) + '"').join(" ; ")); }
    if (K.ideas?.length) { dg.push("\n## New and booming (kept between runs; " + (K.ideas_new || 0) + " new in this run)"); K.ideas.slice(0, 20).forEach((c) => dg.push("- " + (c.is_new ? "[NEW] " : "") + c.name + ": " + k(c.subs) + " subs, " + (c.total_videos ?? "?") + " videos, first upload " + (c.oldest_age || "?") + ", usual " + k(c.median_views) + " | boomed: " + (c.best?.title || "").slice(0, 80) + " " + k(c.best?.views) + " " + (c.best?.age || "") + " " + (c.best?.url || "") + " | first seen " + String(c.first_seen).slice(0, 10))); }
    if (K.copy_dropped?.length) dg.push("small channels left out: " + K.copy_dropped.join(", "));
    if (K.copy_channels?.length) { dg.push("\n## Channels to copy"); K.copy_channels.forEach((c) => dg.push("- " + c.name + (c.is_new ? " [NEW]" : "") + ": " + k(c.subs) + " subs, " + (c.total_videos ?? "?") + " videos, first upload " + (c.oldest_age || "?") + ", usual " + k(c.median_views) + ", " + (c.hits ?? "?") + " of the last " + (c.checked || "?") + " videos over " + k(F.views_min) + ", " + c.fresh_hits + " fresh hits (" + k(c.fresh_views) + ")" + (c.style ? ' | style "' + c.style.phrase + '" in ' + c.style.in_titles + " titles" : "") + " | " + (c.best?.title || "").slice(0, 70) + " " + k(c.best?.views) + " " + c.url)); }
    if (K.lang_summary?.length) { dg.push("\n## Languages this week, native videos only (videos over " + k(F.views_min) + " / channels / usual views / small channels; month; English videos with a translated title)"); K.lang_summary.forEach((l) => dg.push("- " + l.language + ": " + l.week_videos + "/" + l.week_channels + "/" + k(l.week_median) + "/" + l.week_small + "; month " + l.month_videos + "; translated " + l.translated_week + (l.top[0] ? " | " + l.top.slice(0, 3).map((v) => v.title.slice(0, 50) + " — " + v.channel + " (" + k(v.subs) + " subs) " + k(v.views) + " " + v.age + " " + v.url).join(" ; ") : ""))); if (K.lang_conclusion?.length) dg.push("  MAKE IT IN: " + K.lang_conclusion.map((c) => c.rank + ". " + c.language + " (" + c.week_videos + " native videos this week, " + c.week_small + " small channels, usual " + k(c.week_median) + ")").join(" · ")); for (const a2 of K.lang_advice || []) dg.push("  convert " + a2.name + " into: " + (a2.language ? a2.language + (a2.proven_on_name ? " (a native video on this name already has " + k(a2.name_best) + " views)" : a2.name_checked ? " (" + a2.name_videos + " native videos on this name; " + a2.name_translated + " translated English ones)" : " (name not searched in this script)") + "; second choice " + (a2.second || "none") : "no language has native proof this week")); for (const n of K.lang_names || []) dg.push("  " + n.name + " in other languages this week (native/translated): " + n.by.map((b) => b.language + " " + b.videos + "/" + b.translated + (b.videos ? " best " + k(b.best_views) : "")).join(", ")); }
  }
  if (titlePhrases) { dg.push("\n## Title phrases on 3+ channels (channels / videos / median views)"); dg.push(titlePhrases.slice(0, 24).map((p) => '"' + p.phrase + '" ' + p.channels + "/" + p.videos + "/" + k(p.median_views)).join(" · ") || "none"); dg.push("your phrases: " + (myPhrases || []).map((p) => '"' + p.phrase + '" ' + p.channels + "/" + p.videos + "/" + k(p.median_views)).join(" · ")); }
  dg.push("\n## Breakouts");
  for (const b of breakouts) dg.push(`- ${b.deep?.saturation?.status || "-"} | ${k(b.views)} in ${b.age} | ${k(b.subs)} subs | ${b.is_new ? "NEW " : ""}${b.title.slice(0, 90)} — ${b.channel} | ${b.tags.slice(0, 2).join(", ")} | ${b.url}` + (b.deep ? `\n    ${b.deep.length_min ?? "?"} min; channel ${b.deep.channel ? `${b.deep.channel.total_videos ?? "?"} videos, oldest ${b.deep.channel.oldest_age ?? "?"}, median ${k(b.deep.channel.median_views)}` : "not opened"}; gate ${b.gate.map((g) => g.status[0].toUpperCase()).join("")}` : ""));
  dg.push("\n## Formats (fresh, by channels)"); formats.slice(0, 8).forEach((f) => dg.push(`- ${f.tag}: ${f.videos} videos, ${f.channels} channels, ${k(f.views)} views`));
  dg.push("\n## Phrases on 2+ channels"); dg.push(phrases.slice(0, 10).map((p) => `"${p.phrase}" (${p.channels})`).join(" · ") || "none");
  if (swaps.length) { dg.push("\n## Title swaps"); swaps.slice(0, 6).forEach((s) => dg.push(`- ${s.channel}: "${s.old.slice(0, 60)}" → "${s.now.slice(0, 60)}" (${k(s.views_then)} → ${k(s.views_now)}) ${s.url}`)); }
  if (newChannels.length) { dg.push("\n## New channels"); newChannels.forEach((n) => dg.push(`- ${n.name}: ${k(n.subs)} subs, ${n.total_videos ?? "?"} videos, oldest ${n.oldest_age ?? "?"}${n.incubator ? " — incubator" : ""} ${n.url}`)); }
  if (errors.length) { dg.push("\n## Errors"); errors.forEach((e) => dg.push("- " + e)); }
  if (notChecked.length) { dg.push("\n## Not checked"); notChecked.slice(0, 12).forEach((e) => dg.push("- " + e)); }
  dg.push(`\nReport: ${path.join(D, "report_latest.json")}`);
  fs.writeFileSync(path.join(D, `digest_${DATE}.txt`), dg.join("\n"));
  console.log(dg.join("\n"));
  status("done", `finished in ${report.duration_sec}s`);
} catch (e) {
  fail("run", e); status("failed", e.message); console.error("FAILED:", e.message);
  process.exitCode = 1;
} finally {
  try { cdp && cdp.close(); } catch (e) {}
  if (!wasOpen && cdp && cfg.close_after_run !== false) { try { await api("profile-close", { profile_id: cfg.profile_id }); } catch (e) {} }
  process.exit(process.exitCode || 0);
}
