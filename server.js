// Local GUI for Claude Code running on local Ollama models only.
// No dependencies: run with `node server.js`, then open http://localhost:4317
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { library } = require('./library');

const PORT = Number(process.env.GUI_PORT || 4317);
const OLLAMA = process.env.OLLAMA_URL || 'http://localhost:11434';
const CLAUDE = process.env.CLAUDE_BIN ||
  [path.join(os.homedir(), '.local', 'bin', 'claude.exe'), path.join(os.homedir(), '.local', 'bin', 'claude')]
    .find(p => fs.existsSync(p)) || 'claude';

// Working folder for new chats: GUI_CWD if set, else Documents, else the home folder
const DEFAULT_CWD = process.env.GUI_CWD || [path.join(os.homedir(), 'Documents'), os.homedir()].find(p => fs.existsSync(p));
// Agent runs, kept by the server so they outlive the browser window
const runs = new Map(); // runId -> { chatId, events[], listeners, done, child }
function attach(run, res) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache' });
  for (const line of run.events) res.write(line + '\n');
  if (run.done) return res.end();
  run.listeners.add(res);
  res.on('close', () => run.listeners.delete(res)); // window closed: stop sending, keep working
}
// one backup per port, so a test copy on another port never overwrites the real chats
const STATE_FILE = path.join(__dirname, PORT === 4317 ? 'chats-backup.json' : `chats-backup-${PORT}.json`);

// Local only: every chat runs on a model in the local Ollama
function cleanEnv(model) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Drop anything inherited from another Claude session or a real Anthropic config
    if (/^(ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK)/.test(k)) continue;
    env[k] = v;
  }
  // Same setup `ollama launch claude` uses: point Claude Code at Ollama's Anthropic-compatible API
  env.ANTHROPIC_BASE_URL = OLLAMA;
  env.ANTHROPIC_AUTH_TOKEN = 'ollama';
  env.ANTHROPIC_API_KEY = '';
  env.ANTHROPIC_MODEL = model;
  env.ANTHROPIC_DEFAULT_HAIKU_MODEL = model;
  env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
  env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
  env.CLAUDE_CODE_SUBAGENT_MODEL = model;
  // Privacy: no telemetry, error reports, update checks or feedback uploads
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  env.DISABLE_TELEMETRY = '1';
  env.DISABLE_ERROR_REPORTING = '1';
  env.DISABLE_AUTOUPDATER = '1';
  env.DISABLE_BUG_COMMAND = '1';
  return env;
}

const isCloud = m => !!m.remote_host || /cloud/i.test(m.name || m);

// Local only: block the web tools, and network commands as a best-effort guard
// (a command could still reach the internet some other way, e.g. a script it writes)
const LOCAL_ONLY_BLOCKED = [
  'WebFetch', 'WebSearch',
  ...['curl', 'wget', 'Invoke-WebRequest', 'Invoke-RestMethod', 'iwr', 'irm', 'ssh', 'scp', 'sftp', 'ftp',
    'git push', 'git pull', 'git fetch', 'git clone', 'git remote', 'npm install', 'npm i', 'npm publish', 'npx',
    'pip install', 'pip download', 'yarn', 'pnpm', 'winget', 'choco', 'scoop', 'nc', 'telnet', 'ollama pull', 'ollama push',
  ].map(c => `Bash(${c}:*)`),
];

const capsCache = new Map(); // "name@digest" -> supports tools
async function supportsTools(m) {
  const key = `${m.name}@${m.digest}`;
  if (capsCache.has(key)) return capsCache.get(key);
  let ok = true; // if Ollama can't say, let the model try
  try {
    const r = await fetch(`${OLLAMA}/api/show`, { method: 'POST', body: JSON.stringify({ model: m.name }), signal: AbortSignal.timeout(4000) });
    const caps = (await r.json()).capabilities;
    if (Array.isArray(caps)) ok = caps.includes('tools');
  } catch {}
  capsCache.set(key, ok);
  return ok;
}

// Model downloads run one at a time on the server, so they keep going if the page is closed
// Unfinished downloads are saved to a file and resumed when the server restarts
const QUEUE_FILE = path.join(__dirname, 'downloads-queue.json');
const downloads = [];
function saveQueue() {
  try { fs.writeFileSync(QUEUE_FILE, JSON.stringify(downloads.filter(d => !d.done).map(d => d.name))); } catch {}
}
try {
  for (const name of JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')))
    downloads.push({ name, status: 'queued', completed: 0, total: 0, done: false, error: null, started: null });
} catch {}
let pulling = false;
async function runQueue() {
  if (pulling) return;
  pulling = true;
  saveQueue();
  let d;
  while ((d = downloads.find(x => !x.done))) {
    d.status = 'starting'; d.started = Date.now();
    const layers = {}; // digest -> { total, completed }
    try {
      const r = await fetch(`${OLLAMA}/api/pull`, { method: 'POST', body: JSON.stringify({ name: d.name, stream: true }) });
      let buf = '';
      for await (const chunk of r.body) {
        buf += Buffer.from(chunk).toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const p = JSON.parse(line);
          if (p.error) throw new Error(p.error);
          d.status = p.status || d.status;
          if (p.digest && p.total) layers[p.digest] = { total: p.total, completed: p.completed || 0 };
          const ls = Object.values(layers);
          d.total = ls.reduce((s, l) => s + l.total, 0);
          d.completed = ls.reduce((s, l) => s + l.completed, 0);
        }
      }
      d.status = d.status === 'success' ? 'done' : d.status;
      if (d.total) d.completed = d.total;
    } catch (e) { d.error = e.message; d.status = 'failed'; }
    d.done = true;
    saveQueue();
  }
  pulling = false;
}

// ---- Resource monitor: CPU, RAM, NVIDIA GPU, and what Ollama has loaded ----
let lastCpu = os.cpus();
function cpuPercent() {
  const now = os.cpus();
  let idle = 0, total = 0;
  now.forEach((c, i) => {
    const p = lastCpu[i]?.times || c.times;
    const t = k => c.times[k] - p[k];
    const all = t('user') + t('nice') + t('sys') + t('idle') + t('irq');
    idle += t('idle'); total += all;
  });
  lastCpu = now;
  return total > 0 ? Math.round(100 * (1 - idle / total)) : 0;
}

// Plugged in or on battery, checked every 30 s
let power = { onBattery: false, percent: null, at: 0 };
function refreshPower() {
  if (Date.now() - power.at < 30000) return;
  power.at = Date.now();
  const p = spawn('powershell.exe', ['-NoProfile', '-Command',
    '$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { "$($b.BatteryStatus) $($b.EstimatedChargeRemaining)" }'], { windowsHide: true });
  let out = '';
  p.stdout.on('data', c => (out += c));
  p.on('close', () => {
    const [status, pct] = out.trim().split(/\s+/).map(Number);
    if (status) power = { onBattery: status === 1, percent: pct ?? null, at: power.at };
  });
  p.on('error', () => {});
}

function nvidia() {
  return new Promise(resolve => {
    const p = spawn('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
      '--format=csv,noheader,nounits'], { windowsHide: true });
    let out = '';
    p.stdout.on('data', c => (out += c));
    p.on('error', () => resolve(null));
    p.on('close', () => {
      const [name, util, used, total, temp, watts] = out.trim().split(',').map(s => s.trim());
      resolve(name ? { name, util: +util, memUsed: +used * 1048576, memTotal: +total * 1048576, temp: +temp, watts: +watts } : null);
    });
  });
}

async function stats() {
  refreshPower();
  let loaded = [];
  try {
    const r = await fetch(`${OLLAMA}/api/ps`, { signal: AbortSignal.timeout(2000) });
    loaded = (await r.json()).models.map(m => ({ name: m.name, size: m.size, vram: m.size_vram, context: m.context_length }));
  } catch {}
  // Asking the NVIDIA GPU for stats wakes it up. On battery, only ask when a model is
  // already on it, so the monitor itself doesn't drain the battery.
  const gpuInUse = loaded.some(m => m.vram > 0);
  const gpu = (!power.onBattery || gpuInUse) ? await nvidia() : null;
  return {
    cpu: cpuPercent(),
    cpuName: os.cpus()[0]?.model.replace(/\s+/g, ' ').trim(),
    ramUsed: os.totalmem() - os.freemem(), ramTotal: os.totalmem(),
    gpu, gpuAsleep: !gpu && power.onBattery,
    power, loaded,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => (data += c));
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }

  // App icon (window, taskbar) and manifest, so Chrome shows the GUI as its own app
  const icons = { '/favicon.ico': ['favicon.ico', 'image/x-icon'], '/icon-192.png': ['icon-192.png', 'image/png'], '/icon-512.png': ['icon-512.png', 'image/png'] };
  if (req.method === 'GET' && icons[url.pathname]) {
    const [file, type] = icons[url.pathname];
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'max-age=86400' });
    return fs.createReadStream(path.join(__dirname, 'icons', file)).on('error', () => res.end()).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') {
    res.writeHead(200, { 'Content-Type': 'application/manifest+json' });
    return res.end(JSON.stringify({
      name: 'Clod AI', short_name: 'Clod AI', start_url: '/', display: 'standalone',
      background_color: '#1f1e1d', theme_color: '#262624',
      icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    }));
  }

  if (req.method === 'GET' && url.pathname === '/api/info') {
    let ollama = [];
    try {
      const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(4000) });
      ollama = (await r.json()).models;
    } catch { /* Ollama not running */ }
    // Cloud models are flagged; the page hides them while Local only is on.
    // Claude Code always sends tools, so a model without tool support can't be used.
    const models = await Promise.all(ollama.map(async m => ({
      id: m.name, label: m.name, provider: 'ollama', size: m.size, cloud: isCloud(m), tools: await supportsTools(m),
    })));
    const home = fs.existsSync(DEFAULT_CWD) ? DEFAULT_CWD : os.homedir();
    return json(res, 200, { models, home, claude: CLAUDE, ollamaUp: models.length > 0 });
  }

  // Queues an Ollama model download; progress is read from /api/downloads
  if (req.method === 'POST' && url.pathname === '/api/pull') {
    const { name, localOnly } = await readBody(req);
    const n = String(name || '').trim();
    if (!n) return json(res, 400, { error: 'no model name' });
    if (localOnly !== false && /cloud/i.test(n)) return json(res, 400, { error: 'cloud models are blocked while Local only is on' });
    if (!downloads.some(d => d.name === n && !d.done))
      downloads.push({ name: n, status: 'queued', completed: 0, total: 0, done: false, error: null, started: null });
    runQueue();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/downloads') return json(res, 200, downloads);

  if (req.method === 'GET' && url.pathname === '/api/stats') return json(res, 200, await stats());

  // Model library from ollama.com, already filtered to what this GUI and PC can run
  if (req.method === 'GET' && url.pathname === '/api/library') {
    try { return json(res, 200, await library(url.searchParams.get('refresh') === '1')); }
    catch (e) { return json(res, 502, { error: `Couldn't reach ollama.com: ${e.message}` }); }
  }

  // Opens the Windows folder picker on this PC and returns the chosen path (or null if cancelled)
  if (req.method === 'POST' && url.pathname === '/api/pickfolder') {
    const { start } = await readBody(req);
    const ps = [
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$d.Description = "Choose a working folder for Clod AI"',
      '$d.ShowNewFolderButton = $true',
      'if ($env:PICK_START -and (Test-Path -LiteralPath $env:PICK_START)) { $d.SelectedPath = $env:PICK_START }',
      'if ($d.ShowDialog($owner) -eq "OK") { $d.SelectedPath }',
    ].join('; ');
    const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', ps],
      { env: { ...process.env, PICK_START: start || DEFAULT_CWD }, windowsHide: true });
    let out = '';
    p.stdout.on('data', c => (out += c.toString('utf8')));
    p.on('error', e => json(res, 500, { error: e.message }));
    p.on('close', () => { const path = out.trim(); json(res, 200, { path: path || null }); });
    return;
  }

  // Checks that a typed folder exists
  if (req.method === 'POST' && url.pathname === '/api/checkdir') {
    const { path: p } = await readBody(req);
    let ok = false;
    try { ok = fs.statSync(p).isDirectory(); } catch {}
    return json(res, 200, { ok, path: ok ? path.resolve(p) : p });
  }

  if (req.method === 'POST' && url.pathname === '/api/downloads/clear') {
    for (let i = downloads.length - 1; i >= 0; i--) if (downloads[i].done) downloads.splice(i, 1);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/stop') {
    const { runId } = await readBody(req);
    const run = runs.get(runId);
    const child = run && !run.done ? run.child : null;
    if (child) { try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']); } catch { child.kill(); } }
    return json(res, 200, { ok: !!child });
  }

  // Runs that are still working (the page reconnects to these after it is reopened)
  if (req.method === 'GET' && url.pathname === '/api/runs')
    return json(res, 200, [...runs.values()].map(r => ({ runId: r.runId, chatId: r.chatId, done: r.done, started: r.started, events: r.events.length })));

  // Replays a run's events from the start, then follows it live until it ends
  if (req.method === 'GET' && url.pathname === '/api/run') {
    const run = runs.get(url.searchParams.get('id'));
    if (!run) return json(res, 404, { error: 'This run is no longer on the server.' });
    return attach(run, res);
  }

  if (req.method === 'POST' && url.pathname === '/api/chat') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'bad json' }); }
    const { prompt, sessionId, model, cwd, permissionMode, runId, chatId } = body;
    const localOnly = body.localOnly !== false; // on unless the page turns it off
    if (localOnly && isCloud(String(model))) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ type: 'gui', event: 'error', message: 'This is a cloud model. Turn off Local only to use it.' }) + '\n');
      return res.end(JSON.stringify({ type: 'gui', event: 'end', code: 1 }) + '\n');
    }
    const dir = cwd && fs.existsSync(cwd) ? cwd : (fs.existsSync(DEFAULT_CWD) ? DEFAULT_CWD : os.homedir());

    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--model', model, '--permission-mode', permissionMode || 'bypassPermissions'];
    if (localOnly) args.push('--disallowedTools', ...LOCAL_ONLY_BLOCKED);
    if (sessionId) args.push('--resume', sessionId);

    // The run belongs to the server: closing the window does not stop it
    const run = { runId, chatId, started: Date.now(), events: [], listeners: new Set(), done: false, child: null };
    runs.set(runId, run);
    const emit = line => { run.events.push(line); for (const l of run.listeners) l.write(line + '\n'); };
    emit(JSON.stringify({ type: 'gui', event: 'start', cwd: dir }));

    const child = spawn(CLAUDE, args, { cwd: dir, env: cleanEnv(model), windowsHide: true });
    run.child = child;
    child.stdin.end(prompt);

    let buf = '';
    child.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) emit(line);
      }
    });
    let errText = '';
    child.stderr.on('data', c => (errText += c.toString('utf8')));
    child.on('error', e => emit(JSON.stringify({ type: 'gui', event: 'error', message: `Could not start Claude: ${e.message}` })));
    child.on('close', code => {
      if (buf.trim()) emit(buf.trim());
      if (code && errText.trim()) emit(JSON.stringify({ type: 'gui', event: 'error', message: errText.trim().slice(-2000) }));
      emit(JSON.stringify({ type: 'gui', event: 'end', code }));
      run.done = true;
      for (const l of run.listeners) l.end();
      run.listeners.clear();
      // keep finished runs a while so a reopened window can still pick up the ending
      setTimeout(() => runs.delete(runId), 30 * 60 * 1000);
    });
    return attach(run, res);
  }

  // Chat history backup (a file next to the GUI, so it survives clearing Chrome's data)
  if (req.method === 'GET' && url.pathname === '/api/state') {
    try { res.writeHead(200, { 'Content-Type': 'application/json' }); return fs.createReadStream(STATE_FILE).on('error', () => res.end('null')).pipe(res); }
    catch { return json(res, 200, null); }
  }
  if (req.method === 'PUT' && url.pathname === '/api/state') {
    let data = '';
    req.on('data', c => (data += c));
    req.on('end', () => {
      try { JSON.parse(data); fs.writeFileSync(STATE_FILE + '.tmp', data); fs.renameSync(STATE_FILE + '.tmp', STATE_FILE); json(res, 200, { ok: true }); }
      catch (e) { json(res, 400, { error: e.message }); }
    });
    return;
  }

  res.writeHead(404); res.end();
});

server.listen(PORT, '127.0.0.1', () => {
  if (downloads.length) runQueue(); // resume downloads left from last time
  console.log(`Clod AI running at http://localhost:${PORT}  (claude: ${CLAUDE}, ollama: ${OLLAMA})`);
});
