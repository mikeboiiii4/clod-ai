// Local GUI for Claude Code running on local Ollama models only.
// No dependencies: run with `node server.js`, then open http://localhost:4317
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { library, TOOLS_AS_TEXT } = require('./library');
const platform = require('./platform');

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
// Where the server keeps its own files (chat backup, download queue, library cache): next to it,
// unless CLOD_DATA_DIR says otherwise (the packaged Mac app, whose own folder must not change)
const DATA_DIR = process.env.CLOD_DATA_DIR || __dirname;
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}
const STATE_FILE = path.join(DATA_DIR, PORT === 4317 ? 'chats-backup.json' : `chats-backup-${PORT}.json`);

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
    'git push', 'git pull', 'git fetch', 'git clone', 'git remote', 'npm publish', 'softwareupdate',
    'nc', 'telnet', 'ollama pull', 'ollama push',
  ].map(c => `Bash(${c}:*)`),
];
// Package installs: they download from package registries. Under Local only they are blocked
// unless "Allow installs" is on (the default), so the agent can set up what a task needs.
const INSTALLS_BLOCKED = [
  'npm install', 'npm i', 'npx', 'yarn', 'pnpm', 'bun',
  'pip install', 'pip3 install', 'pip download', 'python -m pip', 'python3 -m pip', 'pipx', 'uv',
  'gem install', 'cargo install', 'go install', 'conda install',
  'winget', 'choco', 'scoop', 'brew', 'port',
].map(c => `Bash(${c}:*)`);

// A reply that hands the user shell commands (a bash/sh code block) instead of running them
const COMMANDS_FOR_USER = /```(?:bash|sh|zsh|shell|console|terminal)\b|\b(?:to run (?:it|this|the (?:app|program|script|code))|you can (?:now )?run|run (?:it|this) (?:with|using|by)|(?:in|open) (?:your|a|the) terminal|save (?:it|this|the code) (?:as|to|in))\b/i;
const RUN_IT_YOURSELF = "Don't give me commands to run: I won't run them. Run them yourself now with your Bash tool (write files with your Write tool), fix any errors and keep going until the task is done. Start apps with windows, and servers, in the background with a log: `python app.py > app.log 2>&1 &`, then `sleep 3; cat app.log` to check it really started, and fix any error you find (install what's missing). Then tell me what you did and what you checked.";
// ...unless the user asked to be shown how (then commands in the reply are the answer)
const ASKED_FOR_COMMANDS = /\b(how (do|can|would|should) i|what('s| is)? the command|which command|show me (the|how)|explain|teach me|don'?t run)\b/i;
// Some models write a tool call as plain JSON text, which Claude Code can't run
const TOOL_CALL_AS_TEXT = /\{\s*"name"\s*:\s*"(?:Bash|Write|Edit|Read|Glob|Grep|TodoWrite)"\s*,\s*"(?:arguments|parameters|input)"/;
// Models that do that every time are listed in library.js (TOOLS_AS_TEXT)

const capsCache = new Map(); // "name@digest" -> supports tools
async function supportsTools(m) {
  const key = `${m.name}@${m.digest}`;
  if (capsCache.has(key)) return capsCache.get(key);
  let ok = true; // if Ollama can't say, let the model try
  try {
    const r = await fetch(`${OLLAMA}/api/show`, { method: 'POST', body: JSON.stringify({ model: m.name }), signal: AbortSignal.timeout(4000) });
    const caps = (await r.json()).capabilities;
    if (Array.isArray(caps)) ok = caps.includes('tools');
    if (TOOLS_AS_TEXT.test(m.name)) ok = false;
  } catch {}
  capsCache.set(key, ok);
  return ok;
}

// Model downloads run one at a time on the server, so they keep going if the page is closed
// Unfinished downloads are saved to a file and resumed when the server restarts
const QUEUE_FILE = path.join(DATA_DIR, 'downloads-queue.json');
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
  platform.battery().then(b => { if (b) power = { ...b, at: power.at }; });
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
  const gpu = (!power.onBattery || gpuInUse || platform.isMac) ? await platform.gpu(loaded) : null;
  return {
    cpu: cpuPercent(),
    cpuName: os.cpus()[0]?.model.replace(/\s+/g, ' ').trim(),
    ramUsed: await platform.ramUsed(), ramTotal: os.totalmem(),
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
    return json(res, 200, { models, home, claude: CLAUDE, ollamaUp: models.length > 0, os: process.platform });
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

  // Opens the system folder picker on this computer and returns the chosen path (or null if cancelled)
  if (req.method === 'POST' && url.pathname === '/api/pickfolder') {
    const { start } = await readBody(req);
    return json(res, 200, { path: await platform.pickFolder(start || DEFAULT_CWD) });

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
    if (child) { run.stopped = true; platform.killTree(child); }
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
    const allowInstalls = body.allowInstalls !== false; // on unless the page turns it off
    if (localOnly && isCloud(String(model))) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ type: 'gui', event: 'error', message: 'This is a cloud model. Turn off Local only to use it.' }) + '\n');
      return res.end(JSON.stringify({ type: 'gui', event: 'end', code: 1 }) + '\n');
    }
    const dir = cwd && fs.existsSync(cwd) ? cwd : (fs.existsSync(DEFAULT_CWD) ? DEFAULT_CWD : os.homedir());

    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--model', model, '--permission-mode', permissionMode || 'bypassPermissions'];
    // The agent never changes Claude Code's own settings (that's how a blocked command would be unblocked)
    args.push('--disallowedTools', 'Skill(update-config)');
    if (localOnly) args.push(...LOCAL_ONLY_BLOCKED, ...(allowInstalls ? [] : INSTALLS_BLOCKED));
    const notes = platform.agentNotes({ localOnly, allowInstalls });
    if (notes) args.push('--append-system-prompt', notes);

    // The run belongs to the server: closing the window does not stop it
    const run = { runId, chatId, started: Date.now(), events: [], listeners: new Set(), done: false, child: null, stopped: false };
    runs.set(runId, run);
    const emit = line => { run.events.push(line); for (const l of run.listeners) l.write(line + '\n'); };
    emit(JSON.stringify({ type: 'gui', event: 'start', cwd: dir }));
    const env = await platform.agentEnv(cleanEnv(model));
    let nudges = 0; // follow-ups sent this run (at most 2)

    // One pass of the agent. When its last message hands the user commands to run, it's sent back
    // (up to twice) to run them itself: the user shouldn't have to do the work.
    const startAgent = (text, resumeId) => {
      const child = spawn(CLAUDE, resumeId ? [...args, '--resume', resumeId] : args, { cwd: dir, env, ...platform.agentSpawnOptions });
      run.child = child;
      child.stdin.end(text);
      let buf = '', errText = '', session = resumeId, toolCalls = 0, reply = '', lastReply = '';
      const look = line => {
        try {
          const ev = JSON.parse(line);
          if (ev.session_id) session = ev.session_id;
          if (ev.type === 'assistant') {
            const said = (ev.message?.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
            for (const b of ev.message?.content || []) if (b.type === 'tool_use') toolCalls++;
            if (said.trim()) { reply += said + '\n'; lastReply = said; }
          }
        } catch {}
      };
      child.stdout.on('data', chunk => {
        buf += chunk.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) { look(line); emit(line); }
        }
      });
      child.stderr.on('data', c => (errText += c.toString('utf8')));
      child.on('error', e => emit(JSON.stringify({ type: 'gui', event: 'error', message: `Could not start Claude: ${e.message}` })));
      child.on('close', code => {
        if (buf.trim()) { look(buf.trim()); emit(buf.trim()); }
        if (code && errText.trim()) emit(JSON.stringify({ type: 'gui', event: 'error', message: errText.trim().slice(-2000) }));
        const finished = code === 0 && !run.stopped && permissionMode !== 'plan';
        if (finished && toolCalls === 0 && TOOL_CALL_AS_TEXT.test(reply)) {
          emit(JSON.stringify({ type: 'gui', event: 'error', message: `${model} wrote its tool calls as text instead of making them, so nothing ran. This model can't run commands through Claude Code: switch to another model (qwen3:8b works) and send your message again.` }));
        } else if (finished && nudges < 2 && session && COMMANDS_FOR_USER.test(lastReply) && !ASKED_FOR_COMMANDS.test(String(prompt))) {
          nudges++;
          emit(JSON.stringify({ type: 'gui', event: 'nudge', message: 'It gave you commands instead of running them: asked it to run them itself.' }));
          return startAgent(RUN_IT_YOURSELF, session);
        }
        emit(JSON.stringify({ type: 'gui', event: 'end', code }));
        run.done = true;
        for (const l of run.listeners) l.end();
        run.listeners.clear();
        // keep finished runs a while so a reopened window can still pick up the ending
        setTimeout(() => runs.delete(runId), 30 * 60 * 1000);
      });
    };
    startAgent(prompt, sessionId);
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
  platform.ensurePythonEnv(); // made once, in the background, before the first chat needs it
  if (downloads.length) runQueue(); // resume downloads left from last time
  console.log(`Clod AI running at http://localhost:${PORT}  (claude: ${CLAUDE}, ollama: ${OLLAMA})`);
});
