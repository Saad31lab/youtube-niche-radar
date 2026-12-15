#!/usr/bin/env node
/*
 * Niche Radar dashboard — local only (127.0.0.1).   node research/ui/server.mjs   → http://localhost:4747
 * Reads research/data/<niche>/report_*.json, starts research/daily.mjs, edits research/niche_config.json.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ROOT, loadConfig, saveConfig, nicheKeys, dataDir, readJson, api } from "../lib.mjs";

const UI = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 4747;
const send = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((res) => { let b = ""; req.on("data", (c) => { b += c; if (b.length > 2e6) req.destroy(); }); req.on("end", () => { try { res(JSON.parse(b || "{}")); } catch (e) { res({}); } }); });
const known = (n) => typeof n === "string" && nicheKeys().includes(n);

function statusOf(niche) {
  const s = readJson(path.join(dataDir(niche), "status.json"));
  if (s && s.state === "running") { try { process.kill(s.pid, 0); } catch (e) { s.state = "failed"; s.message = "The run stopped unexpectedly. See run.log."; } }
  return s;
}
const running = () => nicheKeys().find((n) => statusOf(n)?.state === "running") || null;
const dates = (niche) => fs.readdirSync(dataDir(niche)).filter((f) => /^report_\d{4}-\d\d-\d\d\.json$/.test(f)).map((f) => f.slice(7, 17)).sort().reverse();
const list = (v) => (Array.isArray(v) ? v : String(v || "").split(/[\n,]/)).map((x) => String(x).trim()).filter(Boolean);

const routes = {
  "GET /api/niches": () => {
    const all = loadConfig();
    return nicheKeys(all).map((key) => { const r = readJson(path.join(dataDir(key), "report_latest.json")); const s = statusOf(key); return { key, name: all[key].name, handle: all[key].handle, last_run: r?.generated_at || null, state: s?.state || "idle", fresh: r?.summary?.fresh_outliers ?? null }; });
  },
  "GET /api/report": (q) => {
    if (!known(q.niche)) return { error: "unknown niche" }; const d = dates(q.niche); const date = d.includes(q.date) ? q.date : d[0];
    const report = date ? readJson(path.join(dataDir(q.niche), `report_${date}.json`)) : null;
    const ig = new Set((loadConfig()[q.niche].ignore_channels || []).map((x) => x.toLowerCase()));
    if (report && ig.size) { const keep = (v) => !ig.has((v.channel || v.name || "").toLowerCase()); for (const key of ["breakouts", "wall", "new_channels", "sidebar_finds", "outside"]) if (report[key]) report[key] = report[key].filter(keep); for (const f of report.formats || []) f.examples = f.examples.filter(keep); }
    const hid = new Set((loadConfig()[q.niche].news?.ignore_names || []).map((x) => x.toLowerCase()));
    if (report?.news && hid.size) report.news.names = report.news.names.filter((n) => !hid.has(n.name.toLowerCase()));
    return { dates: d, report, picks: readJson(path.join(dataDir(q.niche), "picks.json"), []) };
  },
  "POST /api/news-ignore": (q, b) => {
    if (!known(b.niche)) return { error: "unknown niche" }; const name = String(b.name || "").trim().slice(0, 80); if (!name) return { error: "no name" };
    const all = loadConfig(); if (!all[b.niche].news) return { error: "This niche has no news check." };
    const l = (all[b.niche].news.ignore_names ||= []); if (!l.some((x) => x.toLowerCase() === name.toLowerCase())) l.push(name);
    saveConfig(all); return { ok: true };
  },
  "POST /api/ignore": (q, b) => {
    if (!known(b.niche)) return { error: "unknown niche" }; const ch = String(b.channel || "").trim().slice(0, 100); if (!ch) return { error: "no channel" };
    const all = loadConfig(); const list = (all[b.niche].ignore_channels ||= []); if (!list.some((x) => x.toLowerCase() === ch.toLowerCase())) list.push(ch);
    saveConfig(all); return { ok: true };
  },
  "GET /api/status": (q) => (known(q.niche) ? statusOf(q.niche) || { state: "idle" } : { error: "unknown niche" }),
  "GET /api/config": (q) => { if (!known(q.niche)) return { error: "unknown niche" }; const all = loadConfig(); return { key: q.niche, entry: all[q.niche], defaults: all._filters_default }; },
  "GET /api/health": async (q) => {
    const out = { node: process.version, profile: null, problems: [] };
    if (typeof WebSocket === "undefined") out.problems.push(`Node.js ${process.version} is too old for this tool. Install Node.js 22 or newer from nodejs.org, then start the tool again.`);
    let r; try { r = await api("profile-list", { page: 1, limit: 100 }); } catch (e) { out.problems.push("ixBrowser is not answering. Open the ixBrowser app on this computer (the paid plan is needed: the free plan has no Local API)."); return out; }
    if (r.error?.code === 10002) { out.problems.push("The ixBrowser app is logged out. Log in to ixBrowser."); return out; }
    if (r.error?.code !== 0) { out.problems.push("ixBrowser answered with an error: " + (r.error?.message || "unknown")); return out; }
    if (known(q.niche)) { const c = loadConfig()[q.niche]; const p = (r.data?.data || []).find((x) => x.profile_id === c.profile_id); if (p) out.profile = p.name; else out.problems.push(`This niche is set to ixBrowser profile #${c.profile_id}, which does not exist on this computer. Open Settings, choose the profile that is logged in to this channel, and save.`); }
    return out;
  },
  "GET /api/profiles": async () => { try { const r = await api("profile-list", { page: 1, limit: 100 }); return { profiles: (r.data?.data || []).map((p) => ({ id: p.profile_id, name: p.name })) }; } catch (e) { return { profiles: [], error: e.message }; } },
  "POST /api/run": (q, b) => {
    if (!known(b.niche)) return { error: "unknown niche" };
    const busy = running(); if (busy) return { error: `Research is already running for "${busy}". Wait for it to finish.` };
    const d = dataDir(b.niche); const out = fs.openSync(path.join(d, "stdout.log"), "w");
    const child = spawn(process.execPath, [path.join(ROOT, "daily.mjs"), b.niche, ...(b.quick ? ["--quick"] : [])], { cwd: path.dirname(ROOT), detached: true, stdio: ["ignore", out, out] });
    fs.writeFileSync(path.join(d, "status.json"), JSON.stringify({ niche: b.niche, state: "running", stage: "Starting", stage_index: 0, stages: [], message: "starting", pid: child.pid, started_at: new Date().toISOString(), updated_at: new Date().toISOString() }));
    child.unref(); return { ok: true, pid: child.pid };
  },
  "POST /api/stop": (q, b) => { if (!known(b.niche)) return { error: "unknown niche" }; const s = statusOf(b.niche); if (s?.state !== "running") return { ok: true }; try { process.kill(s.pid); } catch (e) {} fs.writeFileSync(path.join(dataDir(b.niche), "status.json"), JSON.stringify({ ...s, state: "failed", message: "Stopped by you." })); return { ok: true }; },
  "POST /api/config": (q, b) => {
    const key = String(b.key || "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,29}$/.test(key)) return { error: "Short name must be 2–30 characters: a–z, 0–9, dash." };
    const e = b.entry || {}; const all = loadConfig(); const old = all[key] || {};
    const hm = String(e.handle || "").match(/@[\w.-]+/); if (hm) e.handle = hm[0]; // a pasted channel link is fine
    if (!String(e.name || "").trim()) return { error: "Channel name is required." };
    if (!/^@[\w.-]+$/.test(String(e.handle || "").trim())) return { error: "Handle must look like @yourchannel." };
    if (e.channel_id && !/^UC[\w-]{22}$/.test(e.channel_id)) return { error: "Channel id must start with UC and be 24 characters (or leave it empty)." };
    if (!Number.isInteger(+e.profile_id)) return { error: "Pick the ixBrowser profile that is logged in to this channel." };
    const num = (v, dflt) => (v === "" || v == null || isNaN(+v) ? dflt : +v);
    const D = all._filters_default;
    all[key] = { ...old, name: String(e.name).trim(), handle: String(e.handle).trim(), profile_id: +e.profile_id, channel_id: e.channel_id || old.channel_id || "",
      ctr_baseline: num(e.ctr_baseline, old.ctr_baseline ?? null), seed_keywords: list(e.seed_keywords), languages: list(e.languages).length ? list(e.languages) : ["English"],
      watchlist: list(e.watchlist).map((h) => { const prev = (old.watchlist || []).find((w) => w.handle === h); return prev || { name: h.replace(/^@/, ""), handle: h }; }),
      filters: { timeframe_days: num(e.filters?.timeframe_days, D.timeframe_days), views_min: num(e.filters?.views_min, D.views_min), views_max: num(e.filters?.views_max, D.views_max), subs_max: num(e.filters?.subs_max, D.subs_max) },
      formats: old.formats || [], ignore_channels: e.ignore_channels != null ? list(e.ignore_channels) : old.ignore_channels || [], disqualify: { ...(old.disqualify || {}), ...(e.skip_words != null ? { skip_words: list(e.skip_words).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") } : {}) } };
    if (!all[key].disqualify.skip_words) delete all[key].disqualify.skip_words;
    saveConfig(all); dataDir(key); return { ok: true, key };
  },
  "POST /api/watchlist": (q, b) => {
    if (!known(b.niche)) return { error: "unknown niche" }; const handle = String(b.handle || "").trim();
    if (!/^(@[\w.-]+|UC[\w-]{22})$/.test(handle)) return { error: "Need an @handle or a channel id." };
    const all = loadConfig(); const w = (all[b.niche].watchlist ||= []);
    if (!w.some((x) => x.handle === handle)) w.push({ name: String(b.name || handle).slice(0, 60), handle });
    saveConfig(all); return { ok: true, count: w.length };
  },
};

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    if (req.method === "GET" && (u.pathname === "/" || u.pathname === "/index.html")) { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); return res.end(fs.readFileSync(path.join(UI, "index.html"))); }
    const h = routes[`${req.method} ${u.pathname}`];
    if (!h) return send(res, 404, { error: "not found" });
    const out = await h(Object.fromEntries(u.searchParams), req.method === "POST" ? await readBody(req) : {});
    send(res, out && out.error ? 400 : 200, out);
  } catch (e) { send(res, 500, { error: e.message }); }
}).listen(PORT, "127.0.0.1", () => console.log(`Niche Radar dashboard: http://localhost:${PORT}`));
