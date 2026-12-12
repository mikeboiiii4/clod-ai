// Reads the public model library on ollama.com so the GUI can browse it.
// Only plain page requests are sent: no prompts, files or anything about this PC.
const fs = require('fs');
const path = require('path');

const SITE = 'https://ollama.com';
const CACHE_FILE = path.join(__dirname, 'library-cache.json');
const MAX_AGE = 12 * 60 * 60 * 1000; // refresh the list twice a day at most

const decode = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

async function get(url) {
  const r = await fetch(url, { headers: { 'HX-Request': 'true' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`ollama.com returned ${r.status}`);
  return r.text();
}

// One search results page -> models
function parseList(html) {
  const out = [];
  for (const li of html.split(/<li\b/).slice(1)) {
    const name = (li.match(/href="\/library\/([^"]+)"/) || [])[1];
    if (!name) continue;
    const caps = [...li.matchAll(/bg-indigo-50[^>]*>([^<]+)</g)].map(m => m[1].trim().toLowerCase());
    out.push({
      name,
      description: decode((li.match(/<p class="mt-1[^>]*>([\s\S]*?)<\/p>/) || [])[1] || ''),
      caps,
      cloud: /bg-cyan-50[^>]*>\s*cloud\s*</.test(li),
      updated: decode((li.match(/title="Updated ([^"]+)"/) || [])[1] || ''),
      updatedAgo: decode((li.match(/title="Updated [^"]+"[^>]*>([^<]+)</) || [])[1] || ''),
      context: decode((li.match(/title="Context window"[\s\S]*?<span\s*>([^<]+)<\/span>/) || [])[1] || ''),
    });
  }
  return out;
}

// What this GUI can run. Claude Code needs tool calling and ~13K tokens just for its instructions.
const MIN_CONTEXT = 32000;
const MAX_LOCAL_BYTES = 28e9;  // 32 GB RAM + 8 GB VRAM, minus room for Windows and apps
const GPU_BYTES = 7e9;         // model fits in the RTX 4060's 8 GB (a long context can still spill to RAM)
// Formats this Windows PC can't use: MLX is Apple-only; nvfp4/mxfp8 need newer GPUs than an RTX 4060
const UNSUPPORTED = /mlx|nvfp4|mxfp/i;
const ctxNum = s => { const m = String(s || '').match(/([\d.]+)\s*([KM]?)/i); return m ? parseFloat(m[1]) * ({ K: 1e3, M: 1e6 }[m[2].toUpperCase()] || 1) : 0; };

// Keep only the sizes this GUI can use, and mark where each one runs
function usableVariants(all) {
  const byDigest = new Map();
  for (const t of all) {
    if (ctxNum(t.context) < MIN_CONTEXT || UNSUPPORTED.test(t.tag)) continue;
    if (!t.cloud && (!t.bytes || t.bytes > MAX_LOCAL_BYTES)) continue;
    const short = t.tag.split(':')[1] || 'latest';
    // "latest" is an alias of another size: keep the named one
    const prev = byDigest.get(t.digest);
    if (prev && (short === 'latest' || !prev.tag.endsWith(':latest'))) continue;
    byDigest.set(t.digest, { ...t, fit: t.cloud ? 'cloud' : t.bytes <= GPU_BYTES ? 'gpu' : 'gpu+ram' });
  }
  // plain sizes (8b, 30b) before quantization variants (8b-q8_0)
  return [...byDigest.values()].sort((a, b) =>
    (a.tag.split(':')[1] || '').includes('-') - (b.tag.split(':')[1] || '').includes('-') || (a.bytes || 0) - (b.bytes || 0));
}

let listCache = null, listLoading = null;
async function fetchList() {
  const seen = new Map();
  for (let page = 1; page <= 60; page++) {
    const html = await get(`${SITE}/search?o=popular${page > 1 ? `&page=${page}` : ''}`);
    const models = parseList(html);
    let added = 0;
    for (const m of models) if (!seen.has(m.name)) { m.rank = seen.size + 1; seen.set(m.name, m); added++; }
    if (!added) break;
  }
  // Only tool-capable models can run Claude Code; read their sizes, a few at a time
  const tools = [...seen.values()].filter(m => m.caps.includes('tools'));
  for (let i = 0; i < tools.length; i += 4) {
    await Promise.all(tools.slice(i, i + 4).map(async m => {
      try { m.variants = usableVariants(await tags(m.name)); } catch { m.variants = []; }
    }));
  }
  return tools.filter(m => m.variants.length);
}

async function library(force = false) {
  if (!listCache) try { listCache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch {}
  const fresh = listCache && Date.now() - listCache.at < MAX_AGE;
  if (fresh && !force) return listCache;
  if (!listLoading) {
    listLoading = fetchList()
      .then(models => {
        listCache = { at: Date.now(), models };
        try { fs.writeFileSync(CACHE_FILE, JSON.stringify(listCache)); } catch {}
        return listCache;
      })
      .finally(() => { listLoading = null; });
  }
  // Serve an old copy right away if there is one; otherwise wait for the first load
  if (listCache && !force) return listCache;
  return listLoading;
}

// A model's tags page -> each size/variant with its download size and context window
const tagCache = new Map();
async function tags(name) {
  const hit = tagCache.get(name);
  if (hit && Date.now() - hit.at < MAX_AGE) return hit.tags;
  const html = await get(`${SITE}/library/${encodeURIComponent(name)}/tags`);
  const out = [];
  const re = /<a href="\/library\/([^"]+)" class="md:hidden[\s\S]*?<span class="font-mono">\s*([0-9a-f]+)\s*<\/span>([\s\S]*?)<\/span>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[1];
    const info = decode(m[3].replace(/<[^>]+>/g, ' '));
    const size = (info.match(/([\d.]+)\s*(GB|MB|TB)/i) || []);
    const bytes = size[1] ? parseFloat(size[1]) * { MB: 1e6, GB: 1e9, TB: 1e12 }[size[2].toUpperCase()] : null;
    out.push({
      tag,
      digest: m[2],
      size: size[0] ? size[0].replace(/\s+/, '') : null,
      bytes,
      context: (info.match(/([\d.]+[KM]?) context window/i) || [])[1] || null,
      input: (info.match(/([A-Za-z, ]+) input/) || [])[1]?.trim() || null,
      cloud: /cloud/i.test(tag),
    });
  }
  tagCache.set(name, { at: Date.now(), tags: out });
  return out;
}

module.exports = { library };
