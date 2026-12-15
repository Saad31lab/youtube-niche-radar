/*
 * Thumbnail reader (Mac only): the big words on a thumbnail and where the face is.
 * Uses the text and face recognition that is built into macOS (thumbs.swift), so nothing is sent anywhere
 * except the normal download of the public thumbnail image from YouTube.
 *   analyzeThumbs(ids) → Map id → { text, words, faces, face_side, text_side, sig }
 *   sig = the layout in plain words, e.g. "face right + text left". Same sig on several channels = a template.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { ROOT } from "./lib.mjs";

const SRC = path.join(ROOT, "thumbs.swift");
const BIN = path.join(ROOT, ".cache", "thumbs_reader");
function ensureBin() {
  if (process.platform !== "darwin") throw new Error("Thumbnail reading needs a Mac (it uses the text and face recognition built into macOS).");
  if (!fs.existsSync(BIN) || fs.statSync(BIN).mtimeMs < fs.statSync(SRC).mtimeMs) { fs.mkdirSync(path.dirname(BIN), { recursive: true }); execFileSync("swiftc", ["-O", SRC, "-o", BIN], { stdio: "pipe", timeout: 240000 }); }
}
async function download(id, dir) {
  for (const name of ["hq720.jpg", "hqdefault.jpg"]) {
    try { const r = await fetch(`https://i.ytimg.com/vi/${id}/${name}`); if (!r.ok) continue; fs.writeFileSync(path.join(dir, id + ".jpg"), Buffer.from(await r.arrayBuffer())); return true; } catch (e) {}
  }
  return false;
}
export function layoutOf(t) {
  const big = (t.text || []).filter((b) => b.h >= 0.06 && b.s.replace(/[^\p{L}\p{N}]/gu, "").length >= 2).sort((a, b) => a.y - b.y || a.x - b.x);
  const faces = (t.faces || []).filter((f) => f.w >= 0.09);
  const text = big.map((b) => b.s.trim()).join(" / ");
  let textSide = null;
  if (big.length) { const area = big.reduce((a, b) => a + b.w * b.h, 0); const cx = big.reduce((a, b) => a + (b.x + b.w / 2) * b.w * b.h, 0) / area; textSide = cx < 0.42 ? "left" : cx > 0.58 ? "right" : "middle"; }
  let faceSide = null;
  if (faces.length) { const f = faces.slice().sort((a, b) => b.w * b.h - a.w * a.h)[0]; const cx = f.x + f.w / 2; faceSide = faces.length >= 3 ? "many" : cx < 0.4 ? "left" : cx > 0.6 ? "right" : "middle"; }
  const sig = !faces.length && !big.length ? "picture only" : !faces.length ? "text only (" + textSide + ")" : !big.length ? "face only" : faceSide === "many" ? "3+ faces + text" : "face " + faceSide + " + text " + textSide;
  const r2 = (x) => Math.round(x * 100) / 100; const fbig = faces.slice().sort((a, b) => b.w * b.h - a.w * a.h)[0];
  const tb = big.length ? { x: Math.min(...big.map((b) => b.x)), y: Math.min(...big.map((b) => b.y)), x2: Math.max(...big.map((b) => b.x + b.w)), y2: Math.max(...big.map((b) => b.y + b.h)) } : null;
  const geo = { face: fbig ? { x: r2(fbig.x), y: r2(fbig.y), w: r2(fbig.w), h: r2(fbig.h) } : null, text: tb ? { x: r2(tb.x), y: r2(tb.y), w: r2(tb.x2 - tb.x), h: r2(tb.y2 - tb.y) } : null, lines: big.length };
  return { geo, text, words: text.toUpperCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean), faces: faces.length, face_side: faceSide, text_side: textSide, sig };
}
export async function analyzeThumbs(ids, { log = () => {} } = {}) {
  ensureBin();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "niche-thumbs-")); const out = new Map();
  try {
    const todo = [...new Set(ids)]; let got = 0;
    await Promise.all(Array.from({ length: 8 }, async () => { while (todo.length) { const id = todo.pop(); if (/^[\w-]{11}$/.test(id) && (await download(id, dir))) got++; } }));
    const raw = execFileSync(BIN, [dir], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 600000 });
    for (const line of raw.split("\n")) { if (!line.trim()) continue; try { const t = JSON.parse(line); out.set(t.id, layoutOf(t)); } catch (e) {} }
    log(`  thumbnails: ${got} downloaded, ${out.size} read`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return out;
}
