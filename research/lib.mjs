/*
 * Shared pieces for the niche research tool: config, ixBrowser Local API, CDP connection,
 * page-text scraper (pierces shadow DOM, emits @@<videoId> markers) and the card parsers.
 * Everything niche-specific lives in niche_config.json — nothing in here knows about a niche.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const CONFIG_FILE = path.join(ROOT, "niche_config.json");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const today = () => new Date().toLocaleDateString("en-CA"); // local YYYY-MM-DD
export const k = (n) => (n == null ? "?" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(n));

export const EXAMPLE_CONFIG_FILE = path.join(ROOT, "niche_config.example.json");
// First start: niche_config.json is your own file (not in git). Create it from the example.
export const loadConfig = () => {
  if (!fs.existsSync(CONFIG_FILE)) fs.copyFileSync(EXAMPLE_CONFIG_FILE, CONFIG_FILE);
  return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
};
export const saveConfig = (all) => fs.writeFileSync(CONFIG_FILE, JSON.stringify(all, null, 2) + "\n");
export const nicheKeys = (all = loadConfig()) => Object.keys(all).filter((x) => !x.startsWith("_"));
export function nicheCfg(niche) {
  const all = loadConfig(); const c = all[niche];
  if (!c || niche.startsWith("_")) throw new Error(`Unknown niche "${niche}". Known: ${nicheKeys(all).join(", ")}`);
  return { seed_keywords: [], languages: ["English"], watchlist: [], formats: [], disqualify: {}, ...c, filters: { ...all._filters_default, ...(c.filters || {}) } };
}
export function dataDir(niche) { const d = path.join(ROOT, "data", niche); fs.mkdirSync(d, { recursive: true }); return d; }
export const readJson = (f, fallback = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return fallback; } };

// ---------- ixBrowser Local API + CDP ----------
const API = process.env.IXB_API || "http://127.0.0.1:53200/api/v2";
export async function api(ep, body) {
  try { return await fetch(`${API}/${ep}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json()); }
  catch (e) { throw new Error("ixBrowser Local API is not reachable (127.0.0.1:53200). Open the ixBrowser app and log in."); }
}
export async function openProfile(id) {
  let wasOpen = false;
  // keep pages rendering when the window is behind another app (YouTube only draws the first row in a hidden window)
  const body = { profile_id: id, args: ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-features=MacWebContentsOcclusion,CalculateNativeWinOcclusion,IntensiveWakeUpThrottling"] };
  // Close first: opening a profile that is already open makes ixBrowser wait about 2 minutes before it restarts it.
  const c = await api("profile-close", { profile_id: id });
  if (c.error && c.error.code === 10002) throw new Error("ixBrowser app is logged out — log in to ixBrowser, then run again.");
  if (c.error && c.error.code === 0) { wasOpen = true; await sleep(3500); }
  let r = await api("profile-open", body);
  if (r.error && r.error.code === 111003) { wasOpen = true; await api("profile-close", { profile_id: id }); await sleep(4000); r = await api("profile-open", body); }
  if (r.error && r.error.code === 10002) throw new Error("ixBrowser app is logged out — log in to ixBrowser, then run again.");
  if (!r.data || !r.data.debugging_port) throw new Error("Could not open ixBrowser profile " + id + ": " + JSON.stringify(r.error || r));
  return { port: r.data.debugging_port, wasOpen };
}
export async function connect(port) {
  let page = null;
  for (let i = 0; i < 20 && !page; i++) { try { page = (await fetch(`http://127.0.0.1:${port}/json/list`).then((x) => x.json())).find((t) => t.type === "page"); } catch (e) {} if (!page) await sleep(1000); }
  if (!page) throw new Error("Browser opened but no page tab appeared after 20s");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", () => rej(new Error("CDP websocket failed"))); });
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => { const i = ++id; ws.send(JSON.stringify({ id: i, method, params })); return new Promise((res) => pend.set(i, res)); };
  const ev = (expr, ms = 45000) => Promise.race([send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }).then((m) => m.result?.result?.value ?? null), sleep(ms).then(() => null)]);
  const state = { hiddenNavs: 0, navs: 0 };
  const REAL = "(window.__realVis ? window.__realVis() : document.visibilityState)";
  /** Un-minimise / raise the window if the page is hidden. Returns false if it stays hidden. */
  const ensureVisible = async () => {
    if ((await ev(REAL, 5000)) !== "hidden") return true;
    try { const w = await send("Browser.getWindowForTarget"); if (w.result?.bounds?.windowState === "minimized") await send("Browser.setWindowBounds", { windowId: w.result.windowId, bounds: { windowState: "normal" } }); } catch (e) {}
    await send("Page.bringToFront"); await sleep(1200);
    return (await ev(REAL, 5000)) !== "hidden";
  };
  const nav = async (url, wait = 7000) => { state.navs++; if (!(await ensureVisible())) state.hiddenNavs++; await send("Page.navigate", { url }); await sleep(wait); };
  await send("Page.enable"); await send("Runtime.enable"); await send("Page.bringToFront");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: SPOOF });
  return { send, ev, nav, ensureVisible, state, close: () => ws.close() };
}

// ---------- in-page snippets ----------
/** Fallback for a window that is hidden anyway: tell the page it is visible and keep its render loop ticking. */
const SPOOF = `(()=>{ try{ if(window.__realVis) return;
  const d=Object.getOwnPropertyDescriptor(Document.prototype,'visibilityState'); const real=()=>d.get.call(document); window.__realVis=real;
  Object.defineProperty(Document.prototype,'visibilityState',{get(){return 'visible'},configurable:true});
  Object.defineProperty(Document.prototype,'hidden',{get(){return false},configurable:true});
  const stop=e=>{ e.stopImmediatePropagation(); }; document.addEventListener('visibilitychange',stop,true); window.addEventListener('visibilitychange',stop,true);
  const raf=window.requestAnimationFrame.bind(window), caf=window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame=cb=>real()==='hidden' ? -setTimeout(()=>{ try{ cb(performance.now()); }catch(e){} },16) : raf(cb);
  window.cancelAnimationFrame=id=>id<0 ? clearTimeout(-id) : caf(id);
  document.hasFocus=()=>true; }catch(e){} })()`;
const WALK = `const seen=new Set(); let txt='';
  function walk(node){ node.childNodes.forEach(c=>{
    if(c.nodeType===3){ txt+=c.nodeValue+'\\n'; }
    else if(c.nodeType===1){ try{ var s=c.getAttribute?((c.getAttribute('src')||'')+' '+(c.getAttribute('href')||'')):''; var m=s.match(/\\/vi(?:_webp)?\\/([A-Za-z0-9_-]{11})\\/|[?&]v=([A-Za-z0-9_-]{11})/); var v=m&&(m[1]||m[2]); if(v&&!seen.has(v)){ seen.add(v); txt+='@@'+v+'\\n'; } }catch(e){} if(c.shadowRoot) walk(c.shadowRoot); walk(c); }
  }); }
  walk(document.body);`;
/** Page text with @@videoId markers. rounds = scroll steps; inner = also scroll inner panes (Studio). */
export const TEXT = (rounds = 0, inner = false) => `(async()=>{ const S=ms=>new Promise(r=>setTimeout(r,ms));
  function scrollInner(){ function w(root){ for(const el of root.querySelectorAll('*')){ try{ if(el.scrollHeight>el.clientHeight+80) el.scrollTop=el.scrollHeight; }catch(e){} if(el.shadowRoot) w(el.shadowRoot);} } w(document); window.scrollTo(0,document.documentElement.scrollHeight); }
  for(let i=0;i<${rounds};i++){ ${inner ? "scrollInner();" : "window.scrollBy(0,1600);"} await S(800); }
  ${WALK}
  ${inner ? "" : "window.scrollTo(0,0);"}
  return { url: location.href, text: txt.split('\\n').map(x=>x.trim()).filter(Boolean).join('\\n').slice(0,120000) }; })()`;
/** Click the visible element whose text is exactly `t` (searches shadow roots too). */
export const CLICK = (t) => `(()=>{ let f=null; const want=${JSON.stringify(t)};
  function w(root){ for(const el of root.querySelectorAll('*')){ const s=(el.innerText||'').trim(); if(s===want && el.offsetParent!==null && el.children.length<=3) f=el; if(el.shadowRoot) w(el.shadowRoot); } }
  w(document); if(f){ (f.closest('button')||f).click(); return true; } return false; })()`;
/** Watch page: details + opening transcript. */
export const PROBE = `(async()=>{ const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const v=document.querySelector('video'); if(v){ try{ v.pause(); }catch(e){} }
  const d=(window.ytInitialPlayerResponse||{}).videoDetails||{};
  const subs=(document.querySelector('#owner-sub-count')||{}).innerText||null;
  const out={ title:d.title, author:d.author, channelId:d.channelId, lengthSeconds:+d.lengthSeconds||null, viewCount:+d.viewCount||null, subs, steps:[] };
  const exp=document.querySelector('ytd-text-inline-expander #expand, #description-inline-expander #expand, tp-yt-paper-button#expand'); if(exp){ exp.click(); out.steps.push('expanded'); } await sleep(1500);
  const btn=[...document.querySelectorAll('button')].find(b=>/transcript/i.test((b.innerText||'')+' '+(b.getAttribute('aria-label')||'')));
  if(!btn){ out.steps.push('no transcript button'); return out; }
  btn.click(); out.steps.push('clicked transcript');
  let text='';
  for(let i=0;i<14;i++){ await sleep(1000);
    const segs=[...document.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model')];
    if(segs.length>5){ text=segs.slice(0,22).map(s=>s.innerText.replace(/\\s+/g,' ').trim()).join(' | '); break; }
    const panel=document.querySelector('ytd-engagement-panel-section-list-renderer[target-id*="transcript"]');
    if(panel && panel.innerText && panel.innerText.length>400){ text=panel.innerText.replace(/\\s+/g,' ').slice(0,1600); break; }
  }
  out.transcript=text||null; if(!text) out.steps.push('transcript empty');
  return out; })()`;

// ---------- parsers ----------
const DUR = /^\d{1,2}:\d{2}(?::\d{2})?$/;
const NUM = /^[\d.,]+\s?[kKmM]?(\s+views)?$/;
export const toNum = (s) => { if (s == null) return null; s = String(s).toLowerCase().replace(/,/g, "").replace("views", "").trim(); if (/^no$/.test(s)) return 0; let n = parseFloat(s); if (isNaN(n)) return null; if (s.includes("m")) n *= 1e6; else if (s.includes("k")) n *= 1e3; return Math.round(n); };
export const toDays = (s) => { // "3 days ago", "4w ago", "7mo ago", "5h ago", "2 yr ago"
  const m = (s || "").match(/(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mo|years?|yrs?|[hdwy]|m)\b/i); if (!m) return null;
  const u = m[2].toLowerCase(); const f = u === "m" || u.startsWith("min") ? 0.0007 : u.startsWith("h") ? 0.042 : u.startsWith("d") ? 1 : u.startsWith("w") ? 7 : u.startsWith("mo") ? 30 : 365;
  return Math.round(f * (+m[1]) * 100) / 100; };
export const durMin = (d) => { if (!d) return null; const p = d.split(":").map(Number); return Math.round((p.length === 3 ? p[0] * 60 + p[1] + p[2] / 60 : p[0] + p[1] / 60) * 10) / 10; };
function blocks(text, max = 18) {
  const L = (text || "").split("\n"); const out = [];
  for (let i = 0; i < L.length; i++) {
    if (!L[i].startsWith("@@")) continue;
    const blk = []; let j = i + 1;
    while (j < L.length && !L[j].startsWith("@@") && blk.length < max) { blk.push(L[j]); j++; }
    out.push({ id: L[i].slice(2), blk });
  }
  return out;
}
export function parseHeader(text) {
  const subs = (text.match(/([\d.,]+\s?[KMkm]?)\s+subscribers?/) || [])[1];
  const vids = (text.match(/([\d.,]+\s?[KMkm]?)\s+videos?/) || [])[1];
  return { subs: subs ? toNum(subs) : null, total_videos: vids ? toNum(vids) : null };
}
/** A channel's /videos tab. */
export function parseChannelCards(text) {
  const out = [];
  for (const { id, blk } of blocks(text, 14)) {
    const duration = blk.find((x) => DUR.test(x)) || null;
    const body = blk.filter((x) => !DUR.test(x) && !/^now playing$/i.test(x));
    const title = body.find((x) => x.length > 8 && !/ago$/i.test(x) && !NUM.test(x));
    if (!title) continue;
    const after = body.slice(body.indexOf(title) + 1);
    const vline = after.find((x) => NUM.test(x) || /^no views$/i.test(x));
    const aline = after.find((x) => /ago$/i.test(x));
    if (!vline && !aline) continue;
    out.push({ id, url: "https://www.youtube.com/watch?v=" + id, title, duration, views: vline ? toNum(vline.replace(/^no views$/i, "0")) : null, age: aline || null, days: toDays(aline) });
  }
  return out;
}
/** Home feed, search results, watch-page sidebar. */
export function parseCards(text) {
  const out = [];
  for (const { id, blk } of blocks(text, 18)) {
    const body = blk.filter((x) => !DUR.test(x) && !/^(now playing|new|4k|cc|live|•|subtitles|fundraiser)$/i.test(x));
    const ai = body.findIndex((x) => /ago$/i.test(x)); if (ai < 0) continue;
    let age = body[ai], views = null; const comb = age.match(/^(.+?)\s*•\s*(.+ago)$/i);
    if (comb) { views = toNum(comb[1]); age = comb[2]; }
    else for (let q = ai - 1; q >= Math.max(0, ai - 3); q--) if (NUM.test(body[q])) { views = toNum(body[q]); break; }
    const title = body.find((x) => x.length > 10 && !/ago$/i.test(x) && !NUM.test(x)); if (!title) continue;
    const channel = (body.slice(body.indexOf(title) + 1).find((x) => x !== title && !NUM.test(x) && !/ago$/i.test(x) && x.length > 1) || "").replace(/ and \d+ more$/, "");
    out.push({ id, url: "https://www.youtube.com/watch?v=" + id, title, channel, views, age: age.replace(/^streamed\s+/i, ""), days: toDays(age), duration: blk.find((x) => DUR.test(x)) || null });
  }
  return out;
}
/** YouTube Studio → Research cards (duration, title, channel, subs, Nx, views, age). */
export function parseStudio(text) {
  const out = [];
  for (const { id, blk } of blocks(text, 14)) {
    const ti = blk.findIndex((x) => DUR.test(x)); if (ti < 0 || ti + 1 >= blk.length) continue;
    const title = blk[ti + 1]; const channel = (blk[ti + 2] || "").replace(/ and \d+ more$/, "");
    const subs = toNum((blk.find((x) => /subscribers?$/i.test(x)) || "").match(/([\d.]+[kmKM]?)/)?.[1]);
    const mult = parseFloat((blk.find((x) => /^\d+(\.\d+)?x$/.test(x)) || "0").replace("x", "")) || 0;
    const views = toNum((blk.find((x) => /\bviews$/i.test(x)) || "").match(/([\d.]+[kmKM]?)/)?.[1]);
    const age = blk.find((x) => /ago$/i.test(x)) || "";
    if (title && views) out.push({ id, url: "https://www.youtube.com/watch?v=" + id, title, channel, subs, mult, views, age, days: toDays(age), duration: blk[ti] });
  }
  return out;
}

// ---------- title helpers ----------
const STOP = new Set("the a an of to in on for and or from with by at is are was were be been this that these those it its you your we our they their i my me he she his her as not no do does did will just than then so".split(" "));
const stem = (w) => (w.length > 3 && /[^su]s$/.test(w) && !/(is|ss)$/.test(w) ? w.slice(0, -1) : w);
export const toks = (s) => (s || "").toLowerCase().replace(/[^\p{L}\p{N}$ ]+/gu, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
export const jaccard = (a, b) => { const A = new Set(toks(a)), B = new Set(toks(b)); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); };
export const median = (arr) => { const a = arr.filter((x) => x != null).sort((x, y) => x - y); if (!a.length) return null; const m = a.length >> 1; return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2); };

// ---------- is a title in the niche? ----------
const NSTOP = new Set(`the a an of to in on for and or from with by at is are was were be been this that these those it its you your we our they their i my me he she his her as not no do does did will just than then so
every why top best worst ranked ranking rank explained explain real reason never most new first year used made make how what when one two three four five six seven ten all ever still today here full more only over into about after before which who where there would could should them being but can have has had get got out off up down now even much many some any other another back again away around between through under until while because without against during each few both own same such too very also yet may might must shall
time minute hour day week month said say tell told know known find found actually already good bad great big small little long short high low last next early late right wrong thing things way people life live look looks see saw seen watch want need take took give gave come came go went going put keep kept let try tried turn start started stop end ended happen happened change changed work works worked call called show shows open close run running really simply literally finally almost nearly exactly whole complete total kind part piece number name word place case point side line
video channel subscribe official episode trailer review shorts insane crazy shocking shocked amazing incredible unbelievable ultimate sell selling sold buy buying bought owner owners`.split(/\s+/));
/** Title words for niche matching. Money amounts ("$200M", "£10B") become one token, because in some niches the amount itself is the pattern. */
const ntoks = (s) => (s || "").toLowerCase().replace(/[$£€]\s?\d[\d.,]*\s?(k|m|b|bn|million|billion|trillion)?\b/g, " $money ").replace(/[^\p{L}\p{N}$ ]+/gu, " ").split(/\s+/).filter((w) => w.length > 1 && !NSTOP.has(w) && !/^\d+$/.test(w)).map(stem);
/**
 * Niche vocabulary, learned from the reference titles (own channel + watchlist) and the search keywords.
 * A title is in the niche when it has
 *   - a core word: a one-word keyword, or a word shared by 2+ keywords ("billionaire" in "billionaire yacht", "billionaire mansion"), or
 *   - every word of one multi-word keyword ("private" + "jet"), or
 *   - a niche score as high as a typical reference title. Each word weighs as much as the share of reference titles that use it,
 *     so "inside" + "$200M" + "empire" scores high in a luxury niche and nothing in a gun niche. No hand-made word lists.
 */
export function buildVocab(titles, seedKeywords = []) {
  const N = Math.max(titles.length, 1);
  const df = new Map(); for (const t of titles) for (const w of new Set(ntoks(t))) df.set(w, (df.get(w) || 0) + 1);
  const weight = new Map([...df].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([w, n]) => [w, Math.min(0.2, n / N)]));
  const score = (t) => { let sum = 0, hits = 0; for (const w of new Set(ntoks(t))) { const x = weight.get(w); if (x) { sum += x; hits++; } } return { sum, hits }; };
  const ref = titles.map((t) => score(t).sum).sort((a, b) => a - b);
  const threshold = ref.length >= 20 ? ref[Math.floor(ref.length * 0.5)] : Infinity; // too few reference titles: rely on keywords only
  const phrases = seedKeywords.map((k) => [...new Set(ntoks(k))]).filter((p) => p.length);
  const uses = new Map(); for (const p of phrases) for (const w of p) uses.set(w, (uses.get(w) || 0) + 1);
  const seed = new Set(phrases.flatMap((p) => (p.length === 1 ? (seedKeywords.some((k) => k.trim().split(/\s+/).length === 1 && ntoks(k).includes(p[0])) ? p : []) : p.filter((w) => uses.get(w) >= 2))));
  return { seed, phrases, weight, threshold, score, words: [...weight.keys()] };
}
export function relevantTitle(title, vocab) {
  const T = new Set(ntoks(title));
  for (const x of T) if (vocab.seed.has(x)) return true;
  if (vocab.phrases.some((p) => p.every((w) => T.has(w)))) return true;
  const { sum, hits } = vocab.score(title);
  return hits >= 2 && sum >= vocab.threshold;
}

/** Title skeletons that work in any niche. A niche can add its own in config.formats. */
export const GENERIC_FORMATS = [
  ["Ranked worst → best", /rank(ed|ing)?\b.*\b(worst|best)|worst to best|best to worst/i],
  ["Every X explained", /^every\b.*\bexplained|every type of/i],
  ["Every X …", /^every\b(?!.*\bexplained)/i],
  ["X vs Y", /\bvs\.?\b|\bversus\b/i],
  ["Compared", /\bcompared\b|\bcomparison\b/i],
  ["Top N list", /^(the\s+)?(top\s*)?\d+\s/i],
  ["Why …", /^why\b|the real reason/i],
  ["The lie / the truth", /\bthe lie\b|\bthe truth\b|was a lie|nobody tells|don.?t want you/i],
  ["Buying the wrong / stop buying", /buying the wrong|the wrong one|stop buying|don.?t buy|before you buy/i],
  ["If X starts tomorrow", /\bif\b.*\btomorrow\b/i],
  ["Explained in N minutes", /in \d+ minutes|entire (story|history)|explained in/i],
  ["Price / money", /\$\s?\d/],
  ["News / breaking", /just in\b|breaking|going out of business|breaks silence|just announced|is over\b/i],
  ["What happened / what they found", /^what\b.*\b(happened|found|did)\b/i],
  ["How X works / how they", /^how\b/i],
];
export function tagsOf(title, cfgFormats = []) {
  const t = [];
  for (const f of cfgFormats) { try { if (f.match && new RegExp(f.match, "i").test(title)) t.push(f.name); } catch (e) {} }
  for (const [name, re] of GENERIC_FORMATS) if (re.test(title)) t.push(name);
  return [...new Set(t)];
}
