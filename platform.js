// Operating-system specific bits, so server.js stays the same on Windows, macOS and Linux.
const fs = require('fs');
const { spawn } = require('child_process');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

// Runs a command and resolves with its stdout ('' if it fails or isn't installed)
function run(cmd, args, opts = {}) {
  return new Promise(resolve => {
    let out = '';
    let p;
    try { p = spawn(cmd, args, { windowsHide: true, ...opts }); } catch { return resolve(''); }
    p.stdout.on('data', c => (out += c.toString('utf8')));
    p.on('error', () => resolve(''));
    p.on('close', () => resolve(out));
  });
}

// { onBattery, percent } or null if there's no battery / it can't be read
async function battery() {
  if (isWin) {
    const out = await run('powershell.exe', ['-NoProfile', '-Command',
      '$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { "$($b.BatteryStatus) $($b.EstimatedChargeRemaining)" }']);
    const [status, pct] = out.trim().split(/\s+/).map(Number);
    return status ? { onBattery: status === 1, percent: Number.isFinite(pct) ? pct : null } : null; // 1 = discharging
  }
  if (isMac) {
    // e.g. "Now drawing from 'Battery Power'" ... "-InternalBattery-0 ... 87%; discharging"
    const out = await run('pmset', ['-g', 'batt']);
    if (!/InternalBattery/.test(out)) return null;
    const pct = out.match(/(\d+)%/);
    return { onBattery: /Battery Power/.test(out), percent: pct ? +pct[1] : null };
  }
  // Linux: /sys/class/power_supply/BAT*/
  try {
    const bat = fs.readdirSync('/sys/class/power_supply').find(d => /^BAT/.test(d));
    if (!bat) return null;
    const read = f => fs.readFileSync(`/sys/class/power_supply/${bat}/${f}`, 'utf8').trim();
    return { onBattery: read('status') === 'Discharging', percent: +read('capacity') };
  } catch { return null; }
}

// RAM in use, in bytes. On macOS os.freemem() leaves out cached files, so the Mac would always look
// full: count what Activity Monitor calls Memory Used (app memory + wired + compressed) instead.
async function ramUsed() {
  const os = require('os');
  if (isMac) {
    const out = await run('vm_stat', []);
    const page = +(out.match(/page size of (\d+)/) || [])[1];
    const n = name => +((out.match(new RegExp(`${name}:\\s+(\\d+)`)) || [])[1] || 0);
    if (page) return (n('Anonymous pages') - n('Pages purgeable') + n('Pages wired down') + n('Pages occupied by compressor')) * page;
  }
  return os.totalmem() - os.freemem();
}

// What sizes and formats of model this computer can run, for the model library.
// Windows/Linux values are the tested PC's (32 GB RAM + RTX 4060 8 GB); nvfp4/mxfp8 need newer
// NVIDIA GPUs and MLX is Apple-only. On a Mac they come from its own memory: Apple Silicon runs
// GGUF and MLX models on the GPU through Metal, out of the share of RAM macOS lets the GPU use.
// Ollama cloud models run on ollama.com, not on the Mac, so the Mac library leaves them out.
const appleSilicon = isMac && /^Apple/.test(require('os').cpus()[0]?.model || '');
function gpuShare(total) { return total > 36 * 1073741824 ? 0.75 : 2 / 3; }
function modelLimits() {
  const os = require('os');
  if (isMac) {
    const total = os.totalmem(), gb = Math.round(total / 1073741824);
    if (!appleSilicon) // Intel Macs: CPU only (Ollama has no GPU support there), no MLX
      return { maxLocal: total - 6e9, gpu: 0, unsupported: /mlx|nvfp4|mxfp/i, cloud: false, label: `this Mac (${gb} GB RAM, CPU only)` };
    return {
      maxLocal: total - 5e9,                 // leave room for macOS and apps
      gpu: total * gpuShare(total) - 3e9,    // leave room on the GPU for a 32K context
      unsupported: /nvfp4|mxfp/i,            // NVIDIA-only formats
      cloud: false,                          // the Mac library lists only models that run on the Mac
      label: `this Mac (${gb} GB unified memory, Apple Silicon)`,
    };
  }
  return { maxLocal: 28e9, gpu: 7e9, unsupported: /mlx|nvfp4|mxfp/i, cloud: true, label: 'this PC (32 GB RAM, 8 GB GPU)' };
}

// GPU stats. Windows and Linux: NVIDIA GPUs via nvidia-smi.
// Apple Silicon: the GPU shares RAM with the CPU, so "GPU memory" is what Ollama's loaded models
// have on the GPU (from `ollama ps`), out of the share macOS lets Metal use (about 2/3 of RAM up
// to 36 GB, 3/4 above). Utilization comes from ioreg; temperature and power need sudo, so they're left out.
async function gpu(loaded = []) {
  if (isMac) {
    const os = require('os');
    const io = await run('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator']);
    const util = io.match(/"Device Utilization %"=(\d+)/);
    if (!util) return null; // Intel Mac or unreadable
    const total = os.totalmem();
    const limitMb = +(await run('sysctl', ['-n', 'iogpu.wired_limit_mb'])).trim();
    const memTotal = limitMb > 0 ? limitMb * 1048576 : Math.round(total * gpuShare(total));
    const cores = io.match(/"gpu-core-count"=(\d+)/);
    const chip = (os.cpus()[0]?.model || 'Apple').trim();
    return {
      name: `${chip} GPU${cores ? ` (${cores[1]} cores)` : ''}`, unified: true,
      util: +util[1], memUsed: loaded.reduce((a, m) => a + (m.vram || 0), 0), memTotal,
    };
  }
  const out = await run('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
    '--format=csv,noheader,nounits']);
  const [name, util, used, total, temp, watts] = out.trim().split(',').map(s => s.trim());
  return name ? { name, util: +util, memUsed: +used * 1048576, memTotal: +total * 1048576, temp: +temp, watts: +watts } : null;
}

// Shows the system's folder picker on this computer; resolves with the chosen path, or null if cancelled
async function pickFolder(start) {
  if (isWin) {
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
    const out = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { env: { ...process.env, PICK_START: start || '' } });
    return out.trim() || null;
  }
  if (isMac) {
    // the start folder goes in through an argument, never into the script text
    const script = [
      'on run argv',
      '  set startFolder to item 1 of argv',
      '  tell application (path to frontmost application as text)',
      '    try',
      '      set f to choose folder with prompt "Choose a working folder for Clod AI" default location (POSIX file startFolder)',
      '    on error',
      '      try',
      '        set f to choose folder with prompt "Choose a working folder for Clod AI"',
      '      on error',
      '        return ""',
      '      end try',
      '    end try',
      '  end tell',
      '  return POSIX path of f',
      'end run',
    ];
    const args = script.flatMap(l => ['-e', l]).concat([start && fs.existsSync(start) ? start : require('os').homedir()]);
    const out = await run('osascript', args);
    return out.trim().replace(/\/$/, '') || null;
  }
  // Linux: zenity or kdialog, whichever is installed
  let out = await run('zenity', ['--file-selection', '--directory', '--title=Choose a working folder for Clod AI', ...(start ? [`--filename=${start}/`] : [])]);
  if (!out.trim()) out = await run('kdialog', ['--getexistingdirectory', start || require('os').homedir()]);
  return out.trim() || null;
}

// Options for spawning the agent, so a whole run (with the commands it started) can be stopped
const agentSpawnOptions = isWin ? { windowsHide: true } : { detached: true }; // detached: its own process group

// Every process started by pid, children first found by walking `ps` (Claude Code runs shell
// commands in their own process groups, so killing the run's group alone would miss them)
async function descendants(pid) {
  const out = await run('ps', ['-A', '-o', 'pid=,ppid=']);
  const kids = new Map();
  for (const line of out.trim().split('\n')) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (!kids.has(pp)) kids.set(pp, []);
    kids.get(pp).push(p);
  }
  const all = [], todo = [pid];
  while (todo.length) for (const k of kids.get(todo.pop()) || []) { all.push(k); todo.push(k); }
  return all;
}

// Stops a run and every process it started
async function killTree(child) {
  if (!child || !child.pid) return;
  if (isWin) {
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch { child.kill(); }
    return;
  }
  const pids = await descendants(child.pid); // found before anything dies and loses its parent
  const kill = sig => {
    for (const p of [child.pid, ...pids]) {
      try { process.kill(-p, sig); } catch {}  // its process group, if it leads one
      try { process.kill(p, sig); } catch {}
    }
  };
  kill('SIGTERM');
  // anything still alive after 3 s is forced
  setTimeout(() => kill('SIGKILL'), 3000).unref();
}

// ---- the agent's working environment (macOS and Linux; Windows is left as it was) ----
const os_ = require('os');
const path_ = require('path');
// A shared Python virtual environment, so `python`, `pip` and `pip install` just work: macOS has no
// `python`, and Homebrew's Python refuses pip installs outside a virtual environment (PEP 668).
// No spaces in the path: they break the scripts pip writes.
const PY_ENV = path_.join(os_.homedir(), '.clodai', 'python-env');
let pyEnvReady = null;
function ensurePythonEnv() {
  if (isWin) return Promise.resolve(null);
  if (pyEnvReady) return pyEnvReady;
  pyEnvReady = (async () => {
    if (fs.existsSync(path_.join(PY_ENV, 'bin', 'python'))) return PY_ENV;
    // Homebrew's Python first; Apple's /usr/bin/python3 only when the command line tools are
    // installed (otherwise it pops up an installer instead of running)
    const candidates = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'];
    let py = candidates.find(p => fs.existsSync(p) && (p !== '/usr/bin/python3' || !isMac));
    if (!py && isMac && fs.existsSync('/usr/bin/python3') && (await run('xcode-select', ['-p'])).trim()) py = '/usr/bin/python3';
    if (!py) return null;
    fs.mkdirSync(path_.dirname(PY_ENV), { recursive: true });
    await run(py, ['-m', 'venv', PY_ENV]); // offline: pip comes bundled with Python
    return fs.existsSync(path_.join(PY_ENV, 'bin', 'python')) ? PY_ENV : null;
  })();
  return pyEnvReady;
}

// major.minor of the shared Python environment, e.g. "3.15" (from its pyvenv.cfg)
function pyVersion() {
  try { return (fs.readFileSync(path_.join(PY_ENV, 'pyvenv.cfg'), 'utf8').match(/^version(?:_info)?\s*=\s*(\d+\.\d+)/m) || [])[1] || null; }
  catch { return null; }
}

// Changes to the agent's environment: Python env and Homebrew first on PATH, no interactive prompts
async function agentEnv(env) {
  if (isWin) return env;
  const home = os_.homedir();
  const py = await ensurePythonEnv();
  const extra = [py && path_.join(py, 'bin'), '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', path_.join(home, '.local', 'bin')].filter(Boolean);
  const rest = (env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(p => p && !extra.includes(p));
  env.PATH = [...extra, ...rest].join(':');
  if (py) env.VIRTUAL_ENV = py;
  Object.assign(env, {
    HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ENV_HINTS: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1', NONINTERACTIVE: '1',
    PIP_DISABLE_PIP_VERSION_CHECK: '1', GIT_TERMINAL_PROMPT: '0',
  });
  return env;
}

// A short briefing on this computer, added to Claude Code's system prompt, so a local model does
// the work itself instead of stalling on things that can never work here (sudo, `python`, blocked commands)
function agentNotes({ localOnly, allowInstalls }) {
  if (isWin) return '';
  const lines = [
    `You are running on ${isMac ? `macOS (${appleSilicon ? 'Apple Silicon' : 'Intel'})` : 'Linux'} inside Clod AI. Do the work yourself with your tools: run the commands, fix errors and retry. Only ask the user when a decision is theirs.`,
    '- Never give the user commands to run or code to paste: the user will not run anything. Run commands yourself with the Bash tool and create files with the Write tool, then report what you did.',
    `- Python: \`python\` and \`pip\` are a ready virtual environment (${PY_ENV.replace(os_.homedir(), '~')}). Install packages with \`pip install <name>\`. Never use --user, --break-system-packages or sudo with pip. Run scripts with \`python file.py\`, not \`./file.py\`.`,
    isMac ? '- Homebrew: `brew install <name>` works without sudo. Python libraries come from pip, not brew.' : '',
    isMac && pyVersion() ? `- tkinter (Python GUIs) is not included with this Python: if \`import tkinter\` fails, run \`brew install python-tk@${pyVersion()}\`, then retry.` : '',
    '- After starting a program in the background, run it with its output going to a log file (e.g. `python app.py > app.log 2>&1 &`), wait 3 seconds, then check that it is still running and read the log. Only say it works once you have checked.',
    '- sudo never works here: nobody can type a password. Never run sudo, and never chown or chmod system folders such as /opt/homebrew or /usr. If something truly needs admin rights, stop and give the user the exact command to run.',
    '- Commands must not wait for input: use -y / --yes / non-interactive flags. Start servers and other long-running programs in the background.',
  ];
  if (localOnly) {
    lines.push('- Local only mode is on: web tools and network commands (curl, wget, ssh, git clone/pull/push, ollama pull) are blocked on purpose. A "Permission to use Bash ... has been denied" message means this rule, not a file permission problem: do not try to work around it. Do the task without the network, or tell the user that turning off Local only would allow it.');
    lines.push(allowInstalls
      ? '- Package installs (pip, brew, npm) are allowed.'
      : '- Package installs (pip, brew, npm) are blocked. If a package is missing, do not look for a way around it and do not change any settings: finish what you can without it, then end your reply with: "To install <package>, turn on 📦 Allow installs in the sidebar and send this again."');
  }
  return lines.filter(Boolean).join('\n');
}

module.exports = { isWin, isMac, appleSilicon, modelLimits, ensurePythonEnv, agentEnv, agentNotes, battery, ramUsed, gpu, pickFolder, agentSpawnOptions, killTree };
