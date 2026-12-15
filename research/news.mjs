#!/usr/bin/env node
/*
 * "In the news" check — only for niches that have a `news` block in niche_config.json (e.g. the truecrime example).
 *
 * Finds people whose name came back into the news this week (execution date, verdict, arrest, cold case
 * solved, parole, confession, new documentary …) and counts which big news outlets cover them.
 *   pass 1: one news search per keyword  →  headlines  →  names that appear in them
 *   pass 2: one news search per name     →  every outlet that wrote about that name this week
 * A name is BREAKING when at least `min_outlets` big outlets covered it.
 * No browser is used here. daily.mjs then checks the same names on YouTube inside the browser profile.
 *
 *   node research/news.mjs <niche>      → runs only this check and prints the result (no browser)
 *
 * Source: Bing News RSS (public feed, generic search words only — nothing about the user is sent).
 */
import { pathToFileURL } from "node:url";
import { sleep, nicheCfg } from "./lib.mjs";

/** What kind of news a headline is. First match wins, so order matters. */
const KIND_RE = [
  ["Death penalty", /execut|death sentence|sentenced to death|death row|lethal injection|clemency|death penalty|last meal|firing squad|final words|last words/i],
  ["Cold case", /cold case|\bdna\b|genealog|new evidence|identified|remains|reopen|exhum|decades later|years later|unsolved/i],
  ["Arrest", /arrest|charged|suspect|extradit|indict|caught|captur|manhunt|in custody/i],
  ["Court", /trial|guilty|verdict|sentenc|appeal|convict|jury|\bplea|hearing|testif|\bcourt\b|jailed/i],
  ["Prison", /parole|released|dies|died|dead at|death of|prison|inmate|behind bars/i],
  ["Confession", /confess|admits|admitted|new victims|more victims|interview|letters/i],
  ["Media", /documentary|netflix|hulu|bodycam|footage|docuseries|podcast|series/i],
];
const CRIME = /killer|murder|slay|slain|homicide|execut|death row|death sentence|strangl|victim|killed|killing|manslaughter|stabb|shooting|gunman|dismember|remains|cold case/i;
/** Words that are capitalised in headlines but are never part of a person's name. */
const GENERIC = new Set(("court supreme police county department sheriff attorney district news prison row death killer serial state states united university high school netflix hulu amazon hbo fbi doj us usa uk america american british canadian mexican german french russian chinese indian "
  + "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december christmas thanksgiving "
  + "alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada hampshire jersey mexico york carolina dakota ohio oklahoma oregon pennsylvania rhode tennessee texas utah vermont virginia washington wisconsin wyoming "
  + "england scotland ireland wales australia canada germany france russia china japan india pakistan uganda kenya nigeria africa europe asia london paris houston dallas chicago miami boston seattle denver atlanta phoenix detroit vegas angeles francisco diego orleans "
  + "live breaking update updates recap watch video exclusive report opinion review inside who what when where why how the a an and of to in on for with after before over from by at as is was be new old first last "
  + "dr mr mrs ms judge justice officer detective sergeant governor gov president senator rep mayor chief general pope king queen prince princess saint god jesus bible "
  + "case files crime true story stories family mother father son daughter wife husband girl boy woman man men women teen child children student nurse doctor victim victims suspect "
  + "rapist murderer gunman shooter inmate convicted accused alleged notorious infamous former late disgraced shamed actor actress star singer rapper comedian "
  + "dexter gta times post daily mail guardian tribune herald gazette journal press wire today tonight morning night").split(/\s+/));
const PLACE_FIRST = new Set("fort port san los las el new north south east west saint st mount mt lake long cape santa palm upper lower great little grand".split(" "));
const PLACE_LAST = new Set("beach island islands city county hood river valley park heights springs falls bay creek hills ridge town village coast shore lake mountains mountain".split(" "));
const PARTICLE = new Set("de la del van von bin al el di da le".split(" "));

const decode = (s) => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const tag = (block, name) => decode((block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)) || [])[1]);
const kindOf = (title, fallback = null) => (KIND_RE.find(([, re]) => re.test(title)) || [fallback])[0];
const hkey = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 90);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One news search. Returns [{ title, source, url, date }] from the last `days` days. */
export async function searchNews(query, days = 7) {
  const interval = days <= 1 ? 7 : days <= 7 ? 8 : 9; // Bing: 7 = past day, 8 = past week, 9 = past month
  const url = `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss&qft=${encodeURIComponent(`interval="${interval}"`)}&count=50&setlang=en&cc=US`;
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 20000);
  let xml;
  try { const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (rss reader)", "Accept-Language": "en-US,en;q=0.9" }, signal: ctl.signal }); if (!r.ok) throw new Error("news search answered " + r.status); xml = await r.text(); }
  finally { clearTimeout(timer); }
  const cutoff = Date.now() - days * 864e5;
  return xml.split("<item>").slice(1).map((b) => {
    const link = tag(b, "link"); let real = link; const m = link.match(/[?&]url=([^&]+)/); if (m) { try { real = decodeURIComponent(m[1]); } catch (e) {} }
    const d = new Date(tag(b, "pubDate"));
    return { title: tag(b, "title"), source: tag(b, "News:Source").replace(/\s+on MSN$/i, ""), url: real, date: isNaN(d) ? null : d.toISOString() };
  }).filter((x) => x.title && /^https?:\/\//.test(x.url) && (!x.date || new Date(x.date).getTime() >= cutoff));
}

/** Big-outlet matcher from the config list: "CNN", "Fox", "ABC" (also matches ABC7, "ABC News") … */
export function outletMatcher(outlets = []) {
  const fam = outlets.map((o) => { try { return [o.split("|")[0], new RegExp(`(^|[^a-z])(?:${o.split("|").map(reEsc).join("|")})(?:\\s?\\d+)?($|[^a-z])`, "i")]; } catch (e) { return null; } }).filter(Boolean);
  return (source) => (fam.find(([, re]) => re.test(source || "")) || [null])[0];
}

/** Person names in a set of headlines: 2–3 capitalised words in a row that are not places, outlets or ordinary words. */
export function extractNames(headlines) {
  // words that also show up in lower case somewhere are ordinary words, not names ("Accused", "Convicted" at the start of a headline)
  const lower = new Map();
  for (const h of headlines) for (const w of h.title.split(/\s+/)) { const c = w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""); if (/^\p{Ll}/u.test(c)) lower.set(c.toLowerCase(), (lower.get(c.toLowerCase()) || 0) + 1); }
  const isName = (w) => /^\p{Lu}[\p{L}'’.-]*\p{Ll}[\p{L}'’.-]*$/u.test(w) && w.length >= 3 && !GENERIC.has(w.toLowerCase()) && (lower.get(w.toLowerCase()) || 0) < 2;
  const found = new Map();
  for (const h of headlines) {
    const words = h.title.split(/\s+/).filter(Boolean);
    const caps = words.filter((w) => /^\p{Lu}/u.test(w.replace(/^[^\p{L}]+/u, ""))).length;
    if (words.length >= 5 && caps / words.length > 0.6) continue; // Title Case Headline: every word looks like a name, so skip it here
    let run = [];
    const flush = () => {
      while (run.length && PARTICLE.has(run[run.length - 1].toLowerCase())) run.pop();
      if (run.length >= 2 && run.length <= 3 && !PLACE_FIRST.has(run[0].toLowerCase()) && !PLACE_LAST.has(run[run.length - 1].toLowerCase())) { const n = run.join(" "); found.set(n, (found.get(n) || 0) + 1); }
      run = [];
    };
    for (const raw of words) {
      const ends = /[.,:;!?|)\]"”]$|['’]s$/.test(raw); // sentence break or possessive after this word
      const w = raw.replace(/['’]s$/, "").replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
      if (isName(w)) run.push(w); else if (run.length && PARTICLE.has(w.toLowerCase())) run.push(w); else flush();
      if (ends) flush();
    }
    flush();
  }
  return found;
}

// ---------- is this name a killer? ----------
const WIKI_KILLER = /serial killer|murderer|spree killer|mass murder|mass shoot|convicted of (?:the )?(?:[\w-]+ ){0,3}(?:murder|killing)|who (?:murdered|killed|shot and killed|fatally)|(?:killed|murdered|shot) (?:at least )?[\w-]+ (?:people|women|men|children|girls|boys|soldiers|victims|persons)|cannibal|was executed|death row|sentenced to death|perpetrat|gunman|shooter/i;
const WIKI_CASE = /^(murders?|killings?|death|deaths|disappearance|shooting|stabbing|kidnapping|lynching|assassination) of /i;
/**
 * Wikipedia pages for a list of names, 20 names per request (the API is rate limited, so never one request per name).
 * Returns Map name → { title, description, url, killer, victim }. A name without its own page is not in the map.
 */
export async function wikiBatch(names) {
  const out = new Map(); const UA = { "User-Agent": "NicheRadar/1.0 (local research tool)" };
  for (let i = 0; i < names.length; i += 20) {
    const chunk = names.slice(i, i + 20);
    const url = "https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=description|extracts&exintro=1&explaintext=1&exsentences=3&exlimit=20&titles=" + encodeURIComponent(chunk.join("|"));
    let j = null;
    for (let t = 0; t < 4 && !j; t++) {
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 15000);
      try { const r = await fetch(url, { headers: UA, signal: ctl.signal }); if (r.ok) j = await r.json(); else await sleep(3000 * (t + 1)); } catch (e) { await sleep(2000); } finally { clearTimeout(timer); }
    }
    if (!j) continue;
    const hop = new Map(); for (const x of [...(j.query?.normalized || []), ...(j.query?.redirects || [])]) hop.set(x.from, x.to);
    const pages = new Map(Object.values(j.query?.pages || {}).filter((p) => !("missing" in p) && !("invalid" in p)).map((p) => [p.title, p]));
    for (const name of chunk) {
      let t = name; for (let n = 0; n < 4 && hop.has(t); n++) t = hop.get(t);
      const p = pages.get(t); if (!p) continue;
      const text = `${p.description || ""}. ${p.extract || ""}`; if (/may refer to|disambiguation/i.test(text)) continue;
      const parts = name.toLowerCase().split(" "); const own = p.title.toLowerCase().includes(parts[parts.length - 1]) && p.title.toLowerCase().includes(parts[0]);
      const victim = WIKI_CASE.test(p.title);
      // page about the event, not the person (the name redirects there): a killer only if the text says this person did the killing
      const did = new RegExp(`\\b${reEsc(name.split(" ")[0])}\\w*\\b[^.]{0,90}\\b(?:murder(?:ed|ing)|kill(?:ed|ing)|shot|strangl|stabb)`, "i").test(text);
      out.set(name, { title: p.title, description: p.description || (p.extract || "").slice(0, 140), url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(p.title.replace(/ /g, "_")), killer: !victim && (own ? WIKI_KILLER.test(text) || did : did), victim: victim && !did, person_page: own });
    }
    if (i + 20 < names.length) await sleep(1200);
  }
  return out;
}
/** How headlines talk about a name: as the one who killed (k) or as the one who was killed (v). */
export function headlineRole(name, titles) {
  const N = reEsc(name) + "(?:['’]s)?"; let k = 0, v = 0;
  const K = [new RegExp(`(?:killer|murderer|gunman|shooter|strangler|inmate|suspect|defendant)\\s+${N}`, "i"), new RegExp(`${N},?\\s+(?:is |was |to be |has been |will be |set to be |now |who )?(?:executed|sentenced|convicted|found guilty|pleads? guilty|pleaded guilty|charged|arrested|indicted|faces|gets |confess|admits|declined|dies|dead|denied|appeals?|applies|moved|can leave|update)`, "i"), new RegExp(`execut(?:es|ed|ion of|ing)\\s+(?:[\\w-]+\\s){0,4}${N}`, "i"), new RegExp(`${reEsc(name)}['’]s\\s+(?:execution|trial|sentenc|appeal|conviction|victims|crimes|confession|parole|firing squad|death sentence|last meal|final|isolation|attorneys|lawyers)`, "i")];
  const V = [new RegExp(`(?:murder|killing|death|slaying|stabbing|shooting|disappearance|body|remains|killer|murderer) of\\s+(?:[\\w-]+\\s){0,4}${N}`, "i"), new RegExp(`(?:killed|murdered|stabbed|strangled|shot|who killed|killing)\\s+(?:[\\w-]+\\s){0,4}${N}`, "i"), new RegExp(`${reEsc(name)}(?:['’]s)?\\s+(?:murder|killer|death|family|mother|father|body|remains|disappearance|slaying)`, "i")];
  for (const t of titles) { if (K.some((re) => re.test(t))) k++; if (V.some((re) => re.test(t))) v++; }
  return { k, v };
}
/** Words that fill true-crime video titles but are never a person's name. */
const TITLE_VOCAB = new Set(("evil here true crime documentary documentaries serial killer killers murder murders murderer murderers case cases story stories disturbing chilling twisted monster monsters demonic brutal hours hour netflix interrogation interrogations confession confessions detective detectives police solved unsolved mystery mysteries dark darker darkest horrifying terrifying shocking sinister most ever never inside real full episode part season compilation marathon investigation crimes criminal criminals deadly deadliest notorious infamous psychopath psychopaths sadistic cannibal ripper strangler butcher stalker house horror horrors secret secrets truth final hunt catching caught killed murdered dead missing vanished disappearance cold file justice trial life sentence docs explained exposed revealed unmasked horrific gruesome savage heinous wicked vile twist ending body bodies cops cop footage bodycam caught camera reaction moment moments realizes realize too worst creepy creepiest scary scariest insane psycho mind minds darkness nightmare nightmares america americas world worlds history untold unknown forgotten hidden behind scenes bars years year days day decades hunted hunting manhunt trapped lured tortured kidnapped survivor survived survive escape escaped monster next door neighbor small town towns city suburban perfect happy normal innocent guilty verdict sentenced executed execution row teen teens kid kids parents couple couples mom dad sister brother twin twins girlfriend boyfriend wives lover lovers love obsession obsessed jealous revenge betrayal greed money insurance deadly women female male youngest oldest first second third two three four five six seven ten top best list ranked every all one this that these those them they their his her him she he it its was were are is be been will would could should did does not with without from into over under after before until while when then than more less very just only even still also again").split(/\s+/));
/** 2–3 capitalised words in a row inside video titles (Title Case safe) that could be a person's name. Returns Map name → [video]. */
export function extractTitleNames(videos) {
  const lower = new Map();
  for (const v of videos) for (const w of v.title.split(/\s+/)) { const c = w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""); if (/^\p{Ll}/u.test(c)) lower.set(c.toLowerCase(), (lower.get(c.toLowerCase()) || 0) + 1); }
  const ok = (w) => /^\p{Lu}[\p{L}'’-]*\p{Ll}[\p{L}'’-]*$/u.test(w) && w.length >= 3 && !GENERIC.has(w.toLowerCase()) && !TITLE_VOCAB.has(w.toLowerCase()) && (lower.get(w.toLowerCase()) || 0) < 2;
  const found = new Map(); const put = (n, v) => { const l = found.get(n) || []; if (!l.includes(v)) l.push(v); found.set(n, l); };
  for (const v of videos) {
    let run = [];
    const flush = () => { if (run.length >= 2 && run.length <= 3 && !PLACE_FIRST.has(run[0].toLowerCase()) && !PLACE_LAST.has(run[run.length - 1].toLowerCase())) put(run.join(" "), v); else if (run.length > 3) for (let i = 0; i + 2 <= run.length; i++) put(run.slice(i, i + 2).join(" "), v); run = []; };
    for (const raw of v.title.split(/\s+/).filter(Boolean)) {
      const ends = /[.,:;!?|)\]"”&]$|['’]s$/.test(raw) || /^[-–—|&(]/.test(raw);
      const w = raw.replace(/['’]s$/, "").replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
      if (/^[-–—|&]$/.test(raw)) { flush(); continue; }
      if (ok(w)) run.push(w); else flush();
      if (ends) flush();
    }
    flush();
  }
  return found;
}
/**
 * Famous killers = names in the most-viewed videos of the niche's big channels that Wikipedia describes as a killer.
 * videos: [{ id, title, channel, views, age }].  Returns [{ name, wiki, channels, videos_count, max_views, total_views, videos }].
 */
export async function famousKillers(videos, { max = 160, log = () => {}, seed = [] } = {}) {
  const cand = [...extractTitleNames(videos)].map(([name, vs]) => ({ name, vs, views: vs.reduce((a, v) => a + (v.views || 0), 0) })).sort((a, b) => b.views - a.views).slice(0, max);
  // well-known names from the settings are always on the list, even when no title in today's data has them
  for (const s of seed) if (!cand.some((c) => c.name.toLowerCase() === s.toLowerCase())) { const re = new RegExp("(^|[^\\p{L}])" + reEsc(s) + "($|[^\\p{L}])", "iu"); cand.push({ name: s, vs: videos.filter((v) => re.test(v.title)), views: 0 }); }
  const seeds = new Set(seed.map((s) => s.toLowerCase()));
  const by = new Map(); const asked = cand.length; const wikis = await wikiBatch(cand.map((c) => c.name));
  for (const c of cand) {
    const w = wikis.get(c.name);
    if (!seeds.has(c.name.toLowerCase()) && (!w || !w.killer)) continue;
    if (!w) { by.set(c.name, { name: c.name, wiki: null, seed: true, vs: new Map(c.vs.map((v) => [v.id, v])) }); continue; }
    if (seeds.has(c.name.toLowerCase()) && by.has(w.title)) by.get(w.title).seed = true;
    const e = by.get(w.title) || { seed: seeds.has(c.name.toLowerCase()), name: w.person_page ? w.title.replace(/\s*\(.*\)$/, "") : c.name, wiki: { title: w.title, description: w.description, url: w.url }, vs: new Map() };
    for (const v of c.vs) e.vs.set(v.id, v); by.set(w.title, e);
  }
  log(`  famous killers: ${cand.length} names from titles, ${asked} checked on Wikipedia, ${by.size} are killers`);
  return [...by.values()].map((e) => { const vs = [...e.vs.values()].sort((a, b) => (b.views || 0) - (a.views || 0)); return { name: e.name, wiki: e.wiki, seed: !!e.seed, channels: new Set(vs.map((v) => (v.channel || "").toLowerCase())).size, videos_count: vs.length, max_views: vs[0]?.views || 0, total_views: vs.reduce((a, v) => a + (v.views || 0), 0), videos: vs.slice(0, 6) }; })
    .sort((a, b) => b.channels - a.channels || b.max_views - a.max_views);
}

/**
 * The whole news check. cfgNews = the niche's `news` block. Returns { names: [...], queries, headlines_read, errors }.
 * Each name: { name, breaking, kinds, outlets (big ones), sources_total, headlines: [{title, source, url, date, kind, outlet}] }
 */
export async function collectNews(cfgNews, log = () => {}) {
  const days = cfgNews.days || 7; const minOutlets = cfgNews.min_outlets || 3; const errors = [];
  const subjects = cfgNews.subjects?.length ? cfgNews.subjects : ["serial killer"];
  const outletOf = outletMatcher(cfgNews.outlets || []);
  let skip = null; try { if (cfgNews.skip_words) skip = new RegExp(cfgNews.skip_words, "i"); } catch (e) { errors.push("skip_words is not a valid pattern"); }
  const ignore = new Set((cfgNews.ignore_names || []).map((x) => x.toLowerCase()));
  const queries = [];
  for (const [group, words] of Object.entries(cfgNews.triggers || {})) for (const w of words) {
    queries.push({ q: `"${subjects[0]}" ${w}`, group });
    if (group === "Death penalty") for (const s of subjects.slice(1)) queries.push({ q: `${s} ${w}`, group }); // executions are often reported as plain "killer"
  }
  const pool = new Map(); let failed = 0;
  const keep = (x, group) => { if (!CRIME.test(x.title) || (skip && skip.test(x.title))) return; const key = hkey(x.title); if (!pool.has(key)) pool.set(key, { ...x, kind: kindOf(x.title), outlet: outletOf(x.source) }); };
  for (const [i, { q, group }] of queries.entries()) {
    try { (await searchNews(q, days)).forEach((x) => keep(x, group)); } catch (e) { failed++; if (failed <= 3) errors.push(`news search "${q}": ${e.message}`); }
    if (i % 10 === 9) log(`  news keywords ${i + 1}/${queries.length}: ${pool.size} headlines`);
    await sleep(350);
    if (failed >= 8 && pool.size === 0) { errors.push("The news source is not answering — the news check was stopped."); break; }
  }
  const headlines = [...pool.values()];
  const counts = extractNames(headlines);
  const cand = [...counts].filter(([n]) => !ignore.has(n.toLowerCase())).map(([name, n]) => { const re = new RegExp(`(^|[^\\p{L}])${reEsc(name)}($|[^\\p{L}])`, "iu"); const hs = headlines.filter((h) => re.test(h.title)); return { name, re, n: hs.length, death: hs.some((h) => h.kind === "Death penalty") }; })
    .sort((a, b) => b.n - a.n || +b.death - +a.death).slice(0, cfgNews.max_names || 20);
  log(`  ${headlines.length} headlines read, ${counts.size} names seen, checking ${cand.length}`);
  const names = []; const leftOut = []; const wikis = await wikiBatch(cand.map((c) => c.name));
  for (const c of cand) {
    const own = new Map(headlines.filter((h) => c.re.test(h.title)).map((h) => [hkey(h.title), h]));
    try { for (const x of await searchNews(`"${c.name}"`, days)) { if (!c.re.test(x.title) || (skip && skip.test(x.title))) continue; const key = hkey(x.title); if (!own.has(key)) own.set(key, { ...x, kind: kindOf(x.title), outlet: outletOf(x.source) }); } }
    catch (e) { errors.push(`news search for ${c.name}: ${e.message}`); }
    await sleep(350);
    const hs = [...own.values()].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    const crimeShare = hs.filter((h) => CRIME.test(h.title)).length / Math.max(hs.length, 1);
    const sources = new Set(hs.map((h) => (h.source || "").toLowerCase()).filter(Boolean));
    if (sources.size < 2 || crimeShare < 0.4) continue; // one outlet is not "back in the news"; mostly non-crime headlines = another person with that name
    const big = [...new Set(hs.map((h) => h.outlet).filter(Boolean))];
    const kinds = [...hs.reduce((m, h) => (h.kind ? m.set(h.kind, (m.get(h.kind) || 0) + 1) : m), new Map())].sort((a, b) => b[1] - a[1]).map(([kd]) => kd);
    // killers only: the name must be the one who killed, not a victim or an actor playing a killer
    const { k, v } = headlineRole(c.name, hs.map((h) => h.title)); const wiki = wikis.get(c.name);
    const role = wiki?.killer ? "killer" : wiki?.victim || v > k ? "victim" : k >= 1 ? "killer" : wiki ? "other" : "unclear";
    if (role === "victim" || role === "other") { leftOut.push({ name: c.name, why: role === "victim" ? "victim / case name, not the killer" : `not a killer (${(wiki?.description || "other person").slice(0, 60)})` }); continue; }
    names.push({ name: c.name, role, wiki: wiki && wiki.killer ? { title: wiki.title, description: wiki.description, url: wiki.url } : null, breaking: big.length >= minOutlets, kinds, outlets: big, sources_total: sources.size, headlines_total: hs.length, latest: hs[0]?.date || null,
      headlines: [...hs.filter((h) => h.outlet), ...hs.filter((h) => !h.outlet)].slice(0, 8).map(({ title, source, url, date, kind, outlet }) => ({ title, source, url, date, kind, outlet })) });
  }
  names.sort((a, b) => +b.breaking - +a.breaking || b.outlets.length - a.outlets.length || b.sources_total - a.sources_total);
  // drop a shorter name that is part of a longer one with the same coverage ("Lee Boyd" inside "Lee Boyd Malvo")
  const out = names.filter((n) => !names.some((m) => m !== n && m.name.includes(n.name) && m.sources_total >= n.sources_total));
  return { source: "Bing News", days, min_outlets: minOutlets, queries: queries.length + cand.length, headlines_read: headlines.length, names: out, left_out: leftOut, errors };
}

// ---------- run alone: node research/news.mjs <niche> ----------
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const niche = process.argv[2]; if (!niche) { console.error("Usage: node research/news.mjs <niche>"); process.exit(1); }
  let cfg; try { cfg = nicheCfg(niche); } catch (e) { console.error(e.message); process.exit(1); }
  if (!cfg.news?.enabled) { console.error(`The niche "${niche}" has no news check in its settings.`); process.exit(1); }
  const r = await collectNews(cfg.news, (s) => console.error(s));
  console.log(`${r.headlines_read} headlines, ${r.queries} searches, ${r.names.length} names (${r.names.filter((n) => n.breaking).length} breaking)`);
  if (r.left_out.length) console.log("left out: " + r.left_out.map((x) => `${x.name} (${x.why})`).join("; "));
  for (const n of r.names) { console.log(`\n${n.breaking ? "BREAKING" : "watch   "} ${n.name} [${n.role}${n.wiki ? ": " + n.wiki.description : ""}] — ${n.kinds.slice(0, 2).join(", ")} — big outlets ${n.outlets.length} (${n.outlets.join(", ")}), all sources ${n.sources_total}`); n.headlines.slice(0, 3).forEach((h) => console.log(`   · ${h.title.slice(0, 110)} — ${h.source}`)); }
  if (r.errors.length) console.log("\nErrors:\n" + r.errors.map((e) => "- " + e).join("\n"));
}
