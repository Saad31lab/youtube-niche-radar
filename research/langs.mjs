/*
 * Language check for the killer style (true crime): where does the niche get views THIS WEEK in other languages,
 * on what size of channel, and is a breaking name already covered there.
 *
 * YouTube shows English videos with a translated title when you search in another language (auto-dubbed videos).
 * Those are not proof that a language works, so they are marked `translated` and counted apart:
 *   - the same video comes up in 2 or more languages, or
 *   - the channel is known from the English part of the run, or is a news outlet.
 */
import { median } from "./lib.mjs";

// word added to a name search · how a title in that language is recognised · the niche's own search words
export const LOCAL = {
  Spanish: { word: "asesino", detect: /\b(el|la|los|las|del|que|por|fue|con|una|caso|asesin[oa]s?|ejecutad[oa]|historia|muerte|crimen|en|de|un|su|serie|documental|más|años|mujer|mató|nadie)\b/i, query: "asesino en serie", queries: ["asesino en serie","crimen real documental","caso de asesinato"] },
  German: { word: "Mörder", detect: /\b(der|die|das|und|wurde|hingerichtet|mörder|serienmörder|fall|ein|nach|mit|doku|mord|im|von|den|dem|ist|dokumentation|jahre|frau|tötete|serienmorde?|morde)\b/i, query: "Serienmörder Doku", queries: ["Serienmörder Doku","True Crime Mordfall","Mörder Dokumentation"] },
  Portuguese: { word: "assassino", detect: /\b(o|os|do|da|que|foi|assassin[oa]s?|executado|caso|uma|história|não|crime|morte|em|de|um|sua|série|documentário|mais|anos|mulher|matou)\b/i, query: "assassino em série", queries: ["assassino em série","crime real documentário","caso de assassinato"] },
  French: { word: "tueur", detect: /\b(le|les|du|des|est|été|tueur|tueuse|exécuté|affaire|une|histoire|qui|meurtre|en|de|un|sa|série|documentaire|ans|femme|tué|criminelle)\b/i, query: "tueur en série", queries: ["tueur en série","affaire criminelle documentaire","meurtre enquête"] },
  Italian: { word: "assassino", detect: /\b(il|di|che|è|stato|giustiziato|assassin[oi]|caso|una|storia|della|omicidio|un|del|per|serie|documentario|anni|donna|ucciso|cronaca|nera|la|al|lo|gli|delitto|notizia)\b/i, query: "serial killer storia vera", queries: ["serial killer storia vera","cronaca nera documentario","omicidio caso"] },
  Indonesian: { word: "pembunuh", detect: /\b(yang|dan|di|dieksekusi|pembunuh|pembunuhan|kasus|ini|dari|dengan|kisah|berantai|seorang|oleh|tahun|wanita|dibunuh|kejam|paling|kriminal|pasal|keluarga|berencana|pelaku|korban|tewas)\b/i, plain: true, query: "pembunuh berantai", queries: ["pembunuh berantai","kasus pembunuhan","kisah kriminal nyata"] },
  Japanese: { word: null, detect: /[぀-ヿ一-鿿]/, query: "連続殺人犯", queries: ["連続殺人犯","殺人事件 ドキュメンタリー","死刑囚"] },
  Russian: { word: null, detect: /[Ѐ-ӿ]/, query: "серийный убийца", queries: ["серийный убийца","тру крайм","маньяк документальный"] },
};
const CRIME_L = /asesin|homicid|crimen|criminal|muert|mat[oó]\b|c[aá]rcel|pris[ií]|ejecut|juicio|secuestr|mörder|mord\b|morde\b|verbrechen|krimi|täter|hingerichtet|gefängnis|leiche|assassin|crime|homic[ií]d|matou|morte|pris[aã]o|julgamento|tueur|meurtr|affaire|prison|condamn|omicid|delitt|killer|uccis|carcere|pembunuh|kriminal|penjara|dieksekusi|mayat|殺人|事件|死刑|犯人|убий|маньяк|преступ|казн|тюрьм|murder|true crime/i;
const FILM_L = /pel[ií]culas?|\bfilme?s?\b|\bfilm\b|\bmovie\b|ganzer film|film complet|фильм|сериал|триллер|детектив|все серии|映画|ドラマ|thriller|drakor|\bGTA\b|gameplay|trailer/i;
const OUTLET = /news|\b(today|now|times|post|cnn|fox|nbc|abc\d*|cbs|bbc|tribune|herald|live|tv)\b|^[KW][A-Z]{2,3}\d*\b/i; // news outlets and local stations, in any language: not proof for a documentary channel
// A title counts as written in a language when it has 2+ of that language's common words and more of them than English ones
// (or 1 word plus an accented letter and no English word). Script languages (Japanese, Russian) are recognised by their letters.
const ENG = /\b(the|and|of|with|his|her|she|he|they|who|what|why|how|was|were|this|that|after|from|for|is|did|documentary|murder(?:s|ed|er|ers)?|death|inmates?|police|story|years|finally|caught|found|killed|woman|girl|killers?|on|a|an|to|by|at|most)\b/gi;
const PLACES = /\b(Los Angeles|Las Vegas|Los Alamos|El Paso|La Crosse|Del Rio|Des Moines|De [A-Z]\w+|San [A-Z]\w+)\b|\bLA\b/g;
const count = (re, t) => (String(t || "").match(new RegExp(re.source, "gi")) || []).length;
export const isLang = (L, title) => {
  const d = LOCAL[L]?.detect; if (!d) return false; const t = String(title || "").replace(PLACES, " ");
  if (!LOCAL[L].word) return d.test(t);
  const loc = count(d, t), eng = count(ENG, t);
  return (loc >= 2 && eng < loc) || (loc >= 1 && eng === 0 && (LOCAL[L].plain || /[à-öø-ÿ]/i.test(t)));
};
const asciiName = (c) => !!c && !/[^\x00-\x7f]/.test(c);
const toNum = (t) => { const m = String(t || "").replace(/,/g, "").match(/([\d.]+)\s*([KMB]?)/i); return m ? Math.round(parseFloat(m[1]) * ({ K: 1e3, M: 1e6, B: 1e9 }[(m[2] || "").toUpperCase()] || 1)) : null; };
const lite = (r) => ({ id: r.id, url: r.url || "https://www.youtube.com/watch?v=" + r.id, title: r.title, channel: r.channel || "", views: r.views ?? null, age: r.age || null, days: r.days ?? null, duration: r.duration || null, subs: r.subs ?? null });

/**
 * o: { cdp, searchYT(q, sp) → {url, rows}, cfg, F, langs: {Language: rows from Studio}, names: breaking names [{name}],
 *      english: Set of lower-case channel names known from the English part, skipRe, subsCache, QUICK, status, fail }
 * Returns { lang_summary, lang_names, lang_advice }.
 */
export async function languageCheck(o) {
  const { cdp, searchYT, cfg, F, langs = {}, names = [], english = new Set(), skipRe = null, subsCache = {}, QUICK = false, status = () => {}, fail = () => {} } = o;
  const ok = (r) => CRIME_L.test(r.title || "") && !FILM_L.test(r.title || "") && !(skipRe && skipRe.test(r.title || ""));
  const isEnglish = (r) => { const c = (r.channel || "").toLowerCase(); return english.has(c) || OUTLET.test(r.channel || ""); };
  const list = cfg.languages.filter((L) => LOCAL[L]).slice(0, QUICK ? 1 : 12);

  // 1. this week's search in each language, plus what Studio found for that language
  const per = {};
  for (const L of list) {
    status("running", "this week on YouTube in " + L);
    let url = null, yt = [];
    for (const q of (LOCAL[L].queries || [LOCAL[L].query]).slice(0, QUICK ? 1 : 3)) { try { const s = await searchYT(q, "EgQIAxAB"); url = url || s.url; yt.push(...s.rows); } catch (e) { fail("language search " + L, e); } }
    per[L] = { url, rows: [...new Map([...(langs[L] || []), ...yt].filter((r) => ok(r) && isLang(L, r.title)).map((r) => [r.id, { ...r, subs: r.subs ?? subsCache[(r.channel || "").toLowerCase()] ?? null }])).values()] };
  }
  // 2. translated English videos: the same video in 2+ languages, or a channel known as English
  const seen = new Map(); for (const L of list) for (const r of per[L].rows) seen.set(r.id, (seen.get(r.id) || 0) + 1);
  for (const L of list) for (const r of per[L].rows) r.translated = seen.get(r.id) >= 2 || isEnglish(r) || (!LOCAL[L].word && asciiName(r.channel));
  // 3. numbers on native videos only
  const summary = list.map((L) => {
    const nat = per[L].rows.filter((r) => !r.translated), tr = per[L].rows.filter((r) => r.translated);
    const wk = nat.filter((r) => r.days != null && r.days <= F.timeframe_days && (r.views || 0) >= F.views_min).sort((a, b) => (b.views || 0) - (a.views || 0));
    const mo = nat.filter((r) => r.days != null && r.days <= 30 && (r.views || 0) >= F.views_min);
    const trw = tr.filter((r) => r.days != null && r.days <= F.timeframe_days && (r.views || 0) >= F.views_min).sort((a, b) => (b.views || 0) - (a.views || 0));
    return { language: L, search_url: per[L].url, read: per[L].rows.length, week_videos: wk.length, week_channels: new Set(wk.map((r) => (r.channel || "").toLowerCase())).size, week_median: median(wk.map((r) => r.views)), week_best: wk[0]?.views || 0, week_small: 0, month_videos: mo.length, month_median: median(mo.map((r) => r.views)), top: wk.slice(0, 6).map(lite), translated_week: trw.length, translated_top: trw.slice(0, 2).map(lite) };
  }).sort((a, b) => b.week_videos - a.week_videos || b.month_videos - a.month_videos);
  // 4. channel size of the top native videos (the search page does not show it)
  if (!QUICK) for (const l of summary.filter((x) => x.week_videos >= 1).slice(0, 6)) for (const v of l.top.slice(0, 6)) {
    if (v.subs != null) continue;
    try { status("running", "channel size in " + l.language + ": " + v.channel); await cdp.nav(v.url, 6000); v.subs = toNum(await cdp.ev("(()=>{const e=document.querySelector('#owner-sub-count');return e?e.textContent.trim():null})()")); if (v.subs != null && v.channel) subsCache[v.channel.toLowerCase()] = v.subs; } catch (e) { fail("channel size " + v.channel, e); }
  }
  for (const l of summary) { l.week_small = l.top.filter((v) => v.subs != null && v.subs <= F.subs_max * 5).length; l.subs_checked = l.top.filter((v) => v.subs != null).length; }

  // 5. the breaking names in each language (Latin-script languages only: the name is written the same way)
  const lang_names = [];
  if (!QUICK) for (const n of names.slice(0, 2)) {
    const last = n.name.split(" ").pop().toLowerCase(); const by = [];
    for (const L of list.filter((x) => LOCAL[x].word)) {
      status("running", n.name + " in " + L);
      try {
        const s = await searchYT(n.name + " " + LOCAL[L].word, "EgQIAxAB");
        const hit = s.rows.filter((r) => r.days != null && r.days <= F.timeframe_days && (r.title || "").toLowerCase().includes(last) && isLang(L, r.title)).map((r) => ({ ...r, translated: isEnglish(r) })).sort((a, b) => (b.views || 0) - (a.views || 0));
        const nat = hit.filter((r) => !r.translated);
        by.push({ language: L, search_url: s.url, videos: nat.length, best_views: nat[0]?.views || 0, top: nat.slice(0, 2).map(lite), translated: hit.length - nat.length, translated_best: hit.find((r) => r.translated)?.views || 0 });
      } catch (e) { fail(n.name + " in " + L, e); }
    }
    lang_names.push({ name: n.name, by });
  }
  // 6. one piece of advice per name: a language with native proof this week, small channels first
  const strong = summary.filter((l) => l.week_videos >= 2).sort((a, b) => (b.week_small > 0) - (a.week_small > 0) || b.week_videos - a.week_videos || b.week_small - a.week_small || (b.week_median || 0) - (a.week_median || 0));
  const lang_advice = lang_names.map((n) => {
    const cov = new Map(n.by.map((b) => [b.language, b]));
    const proven = n.by.filter((b) => b.best_views >= F.views_min).sort((a, b) => b.best_views - a.best_views)[0];
    const pick = proven ? summary.find((l) => l.language === proven.language) : strong[0];
    if (!pick) return { name: n.name, language: null };
    const c = cov.get(pick.language);
    return { name: n.name, language: pick.language, proven_on_name: !!proven, name_checked: !!c, name_videos: c ? c.videos : null, name_best: c ? c.best_views : null, name_translated: c ? c.translated : null, niche_week_videos: pick.week_videos, niche_week_median: pick.week_median, niche_week_small: pick.week_small, example: (proven && proven.top[0]) || pick.top.find((v) => v.subs != null && v.subs <= F.subs_max * 5) || pick.top[0] || null, second: strong.find((l) => l.language !== pick.language)?.language || null };
  });
  // the plain answer first: the languages to make videos in, best first
  const lang_conclusion = strong.slice(0, 5).map((l, i) => ({ rank: i + 1, language: l.language, week_videos: l.week_videos, week_channels: l.week_channels, week_small: l.week_small, subs_checked: l.subs_checked, week_median: l.week_median, week_best: l.week_best, example: l.top.find((v) => v.subs != null && v.subs <= F.subs_max * 5) || l.top[0] || null }));
  return { lang_summary: summary, lang_names, lang_advice, lang_conclusion };
}
