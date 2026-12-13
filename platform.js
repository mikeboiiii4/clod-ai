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
    if (opts.stderrToo) p.stderr.on('data', c => (out += c.toString('utf8')));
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

// NVIDIA GPU stats via nvidia-smi (Windows and Linux). Macs have no nvidia-smi: returns null.
async function gpu() {
  if (isMac) return null;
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

// Stops a run and every process it started
function killTree(child) {
  if (!child || !child.pid) return;
  if (isWin) {
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch { child.kill(); }
    return;
  }
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
  // anything still alive after 3 s is forced
  setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 3000).unref();
}

// Developer tools the agent can use, so it knows what's installed before it starts: [{ name, version }]
const TOOLS = ['python', 'pip', 'node', 'npm', 'git', 'ffmpeg', 'dotnet', 'java', 'go', 'cargo', 'uv', ...(isWin ? ['winget'] : isMac ? ['brew'] : ['apt'])];
function findOnPath(name) {
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (process.env.PATH || '').split(require('path').delimiter)) {
    for (const ext of exts) {
      const p = require('path').join(dir, name + ext.toLowerCase());
      try { if (fs.statSync(p).isFile()) return p; } catch {}
      // Windows app aliases (winget, python from the Store) are links that stat can't follow
      try { if (isWin && fs.lstatSync(p)) return p; } catch {}
    }
  }
  return null;
}
async function devTools() {
  const found = await Promise.all(TOOLS.map(async name => {
    const exe = findOnPath(name) || (name === 'python' && !isWin ? findOnPath('python3') : null);
    if (!exe) return null;
    // the first line of --version, with a time limit (some tools are slow to start)
    const flag = name === 'go' ? 'version' : name === 'ffmpeg' || name === 'java' ? '-version' : '--version';
    // .cmd files (npm on Windows) need cmd.exe to run
    const [cmd, args] = isWin && /\.(cmd|bat)$/i.test(exe) ? ['cmd.exe', ['/d', '/s', '/c', `""${exe}" ${flag}"`]] : [exe, [flag]];
    const out = await Promise.race([run(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], stderrToo: true, windowsVerbatimArguments: cmd === 'cmd.exe' }),
      new Promise(r => setTimeout(() => r(''), 10000))]);
    const version = (out.match(/\d+\.\d+(\.\d+)?/) || [''])[0];
    return version ? { name, version } : null; // no version: broken or not really installed (e.g. dotnet with no SDK)
  }));
  return found.filter(Boolean);
}

module.exports = { isWin, isMac, battery, gpu, pickFolder, agentSpawnOptions, killTree, devTools };
