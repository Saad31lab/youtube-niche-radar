#!/usr/bin/env node
/*
 * Automatic research run.   node research/auto.mjs <niche> [<niche> ...] [--check]
 *
 * Meant for a scheduler (macOS launchd, see scripts/com.nicheradar.daily.plist and docs/SCHEDULING.md; or Windows Task Scheduler).
 * It runs daily.mjs for each niche named on the command line, one after the other, and shows a Mac notification when a run ends.
 * It does nothing when a research run is already going, and it stops with a notification when ixBrowser is closed or logged out
 * (it opens the ixBrowser app once and waits; it never logs in).
 *   --check   say what would happen, start nothing
 * Writes research/data/<niche>/auto.json (last automatic run) and auto.log.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { ROOT, nicheKeys, dataDir, readJson, api, sleep } from "./lib.mjs";

const CHECK = process.argv.includes("--check");
const niches = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const stamp = () => new Date().toISOString();
const notify = (title, text) => new Promise((res) => { if (process.platform !== "darwin" || CHECK) return res(); execFile("osascript", ["-e", `display notification ${JSON.stringify(String(text).slice(0, 200))} with title ${JSON.stringify(title)}`], () => res()); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
const runningNiche = () => nicheKeys().find((n) => { const s = readJson(path.join(dataDir(n), "status.json")); return s && s.state === "running" && alive(s.pid); }) || null;

async function ixReady(log) {
  const ask = async () => { try { return await api("profile-list", { page: 1, limit: 1 }); } catch (e) { return null; } };
  let r = await ask();
  if (!r) {
    log("ixBrowser is not answering — opening the app");
    if (CHECK) return "ixBrowser is closed (a real run would open the app and wait)";
    if (process.platform === "darwin") spawn("open", ["-g", "-a", "ixBrowser"], { stdio: "ignore", detached: true }).unref();
    for (let i = 0; i < 60 && !r; i++) { await sleep(5000); r = await ask(); }
  }
  if (!r) return "ixBrowser did not start. Open the ixBrowser app.";
  if (r.error?.code === 10002) return "ixBrowser is logged out. Log in to the ixBrowser app.";
  if (r.error?.code !== 0) return "ixBrowser answered with an error: " + (r.error?.message || "unknown");
  return null;
}

if (!niches.length) { console.error("Usage: node research/auto.mjs <niche> [<niche> ...] [--check]"); process.exit(1); }
for (const niche of niches) {
  if (!nicheKeys().includes(niche)) { console.error(`Unknown niche "${niche}"`); continue; }
  const D = dataDir(niche); const log = (m) => { const line = `[${stamp()}] ${m}`; console.log(line); if (!CHECK) fs.appendFileSync(path.join(D, "auto.log"), line + "\n"); };
  const save = (o) => { if (!CHECK) fs.writeFileSync(path.join(D, "auto.json"), JSON.stringify({ niche, ...o }, null, 1)); };
  const busy = runningNiche();
  if (busy) { log(`skipped: research is already running for "${busy}"`); save({ last_start: stamp(), last_end: stamp(), ok: false, message: `Skipped: research was already running for "${busy}".` }); continue; }
  const problem = await ixReady(log);
  if (problem) { log("stopped: " + problem); save({ last_start: stamp(), last_end: stamp(), ok: false, message: problem }); await notify("Niche Radar: automatic run did not start", problem); continue; }
  if (CHECK) { log(`check only: would start research for "${niche}" now`); continue; }
  const started = stamp(); log(`starting research for "${niche}"`);
  save({ last_start: started, last_end: null, ok: null, message: "running" });
  const out = fs.openSync(path.join(D, "stdout.log"), "w");
  const code = await new Promise((res) => { const child = spawn(process.execPath, [path.join(ROOT, "daily.mjs"), niche], { cwd: path.dirname(ROOT), env: { ...process.env, NICHE_RADAR_AUTO: "1" }, stdio: ["ignore", out, out] }); child.on("exit", (c) => res(c)); child.on("error", () => res(-1)); });
  const R = readJson(path.join(D, "report_latest.json")); const fresh = R && R.generated_at >= started;
  if (code === 0 && fresh) {
    const br = (R.news?.names || []).filter((n) => n.breaking).map((n) => n.name);
    const msg = [br.length ? "Breaking: " + br.slice(0, 3).join(", ") : "No breaking name", R.ideas_new != null ? R.ideas_new + " new booming channel" + (R.ideas_new === 1 ? "" : "s") : null, (R.copy_channels || []).length ? R.copy_channels.length + " channels to copy" : null, R.errors?.length ? R.errors.length + " errors" : null].filter(Boolean).join(" · ");
    log("finished: " + msg); save({ last_start: started, last_end: stamp(), ok: true, message: msg }); await notify(`Niche Radar: ${R.niche_name || niche} research finished`, msg);
  } else {
    const s = readJson(path.join(D, "status.json")); const msg = "The run stopped (exit " + code + "). " + (s?.message || "See run.log.");
    log("failed: " + msg); save({ last_start: started, last_end: stamp(), ok: false, message: msg }); await notify("Niche Radar: automatic run failed", msg);
  }
}
