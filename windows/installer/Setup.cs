// Clod AI installer. Built by installer\build.ps1 with the C# compiler that ships with Windows.
// The app files travel inside this exe as an embedded zip ("payload.zip").
//
//   (no arguments)        show the setup window
//   /S                    install silently with the defaults
//   /D=<folder>           install to <folder>
//   /NoShortcuts          leave shortcuts alone        /NoRegistry   don't register in Settings > Apps
//   /NoStop               don't close a running copy   /NoLaunch     don't open the app when done
//   /uninstall [/S] [/NoStop]  remove (Uninstall.exe in the install folder runs this)
//   /InstallDeps          install missing Node.js, Ollama and Claude Code (the window has a checkbox for each)
//   /Model=<name>         queue a starter model download in Clod AI after installing
//   /DryRun               for testing: log what would be installed or downloaded, without doing it
//   /PretendMissing       for testing: act as if Node.js, Ollama and Claude Code were not installed
// Everything setup does is logged to %TEMP%\ClodAI-setup.log
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

class Options
{
    public string Dir;
    public string OldDir;      // an earlier install (Cerebrix AI / Synapse AI) to replace; found automatically if not given
    public bool Shortcuts = true, Desktop = true, Menu = true, Login = true, Launch = true, Registry = true, Stop = true;
    public bool DepNode, DepOllama, DepClaude;   // install these if missing
    public string Model;                          // starter model to queue, or null
    public bool DryRun;
}

static class Setup
{
    public const string AppName = "Clod AI";
    public const string Version = "1.0.0";
    const string ExeName = "Clod AI.exe";
    const string RegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\ClodAI";
    const string FileList = "installed-files.txt";
    // files the app writes while running; removed on uninstall (the chat backup is kept)
    static readonly string[] Generated = { "server.log", "server-errors.log", "library-cache.json", "downloads-queue.json", "chats-backup.json.tmp", "Uninstall.exe", FileList };

    public static string DefaultDir() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Clod AI"); }
    static string DesktopLnk() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Clod AI.lnk"); }
    static string MenuLnk() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Clod AI.lnk"); }
    static string StartupLnk() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Clod AI (background).lnk"); }
    // shortcuts made by earlier versions: the script-based "Claude GUI", and the "Synapse AI" and "Cerebrix AI" installs
    static string[] LegacyLinks()
    {
        return new[] {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Cerebrix AI.lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Cerebrix AI.lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Cerebrix AI (background).lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Synapse AI.lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Synapse AI.lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Synapse AI (background).lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Claude GUI (Local).lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Stop Claude GUI.lnk"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Claude GUI server (Local).lnk"),
        };
    }

    static bool Has(string[] args, string flag) { return args.Any(a => a.Equals(flag, StringComparison.OrdinalIgnoreCase)); }

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        bool silent = Has(args, "/S");
        try
        {
            if (Has(args, "/uninstall")) return BeginUninstall(silent, Has(args, "/NoStop"));
            int i = Array.FindIndex(args, a => a.Equals("/uninstall-run", StringComparison.OrdinalIgnoreCase));
            if (i >= 0 && i + 1 < args.Length) return Uninstall(args[i + 1], silent, !Has(args, "/NoStop"));

            var o = new Options();
            o.Dir = DefaultDir();
            foreach (var a in args) if (a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase)) o.Dir = a.Substring(3).Trim('"');
            foreach (var a in args) if (a.StartsWith("/OldDir=", StringComparison.OrdinalIgnoreCase)) o.OldDir = a.Substring(8).Trim('"');
            if (Has(args, "/NoShortcuts")) o.Shortcuts = false;
            if (Has(args, "/NoRegistry")) o.Registry = false;
            if (Has(args, "/NoStop")) o.Stop = false;
            if (Has(args, "/NoLaunch") || silent) o.Launch = false;
            o.DryRun = Has(args, "/DryRun");
            PretendMissing = Has(args, "/PretendMissing");
            if (Has(args, "/InstallDeps")) o.DepNode = o.DepOllama = o.DepClaude = true;
            foreach (var a in args) if (a.StartsWith("/Model=", StringComparison.OrdinalIgnoreCase)) o.Model = a.Substring(7).Trim('"');
            Log("---- setup " + Version + " started: " + string.Join(" ", args));
            if (silent) { InstallAll(o, null); return 0; }
            Application.Run(new SetupForm(o));
            return 0;
        }
        catch (Exception ex)
        {
            Log("ERROR: " + ex);
            if (silent) Console.Error.WriteLine(ex.ToString());
            else MessageBox.Show(ex.Message, AppName + " Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    // ---------------- requirements ----------------
    public static string FindOnPath(string exe)
    {
        foreach (var p in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try { var f = Path.Combine(p.Trim().Trim('"'), exe); if (File.Exists(f)) return f; } catch { }
        }
        return null;
    }
    public static bool PretendMissing;   // testing only
    public static bool HasNode()
    {
        if (PretendMissing) return false;
        return FindOnPath("node.exe") != null ||
            File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"));
    }
    public static bool HasOllama()
    {
        if (PretendMissing) return false;
        return FindOnPath("ollama.exe") != null ||
            File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Ollama", "ollama.exe"));
    }
    public static bool HasClaudeCode()
    {
        if (PretendMissing) return false;
        // the server runs Claude Code from here
        return File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".local", "bin", "claude.exe"));
    }
    public static string Winget()
    {
        var p = FindOnPath("winget.exe");
        if (p != null) return p;
        var w = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WindowsApps", "winget.exe");
        return File.Exists(w) ? w : null;
    }

    static readonly string LogPath = Path.Combine(Path.GetTempPath(), "ClodAI-setup.log");
    public static void Log(string s) { try { File.AppendAllText(LogPath, DateTime.Now.ToString("HH:mm:ss ") + s + Environment.NewLine); } catch { } }

    // ---------------- starter models ----------------
    public class ModelChoice { public string Id, Label; public override string ToString() { return Label; } }
    public static readonly ModelChoice[] Models = {
        new ModelChoice { Id = "qwen3-coder:30b", Label = "qwen3-coder:30b  (~18 GB)  best for coding, needs 32 GB RAM" },
        new ModelChoice { Id = "gpt-oss:20b",     Label = "gpt-oss:20b  (~13 GB)  good all-round, 16 GB+ RAM" },
        new ModelChoice { Id = "qwen3:8b",        Label = "qwen3:8b  (~5 GB)  for PCs with less memory" },
    };
    // the best fit for this PC's memory
    public static int SuggestedModel()
    {
        double gb = 0;
        try { gb = new Microsoft.VisualBasic.Devices.ComputerInfo().TotalPhysicalMemory / 1073741824.0; } catch { }
        return gb >= 28 ? 0 : gb >= 15 ? 1 : 2;
    }
    // installed model names, or null if Ollama isn't reachable
    public static string[] OllamaModels()
    {
        if (PretendMissing) return null;
        try
        {
            using (var wc = new System.Net.WebClient { Proxy = null })
            {
                string json = wc.DownloadString("http://127.0.0.1:11434/api/tags");
                return System.Text.RegularExpressions.Regex.Matches(json, "\"name\"\\s*:\\s*\"([^\"]+)\"").Cast<System.Text.RegularExpressions.Match>().Select(m => m.Groups[1].Value).ToArray();
            }
        }
        catch { return null; }
    }

    // ---------------- install: requirements, app, starter model ----------------
    public static void InstallAll(Options o, Action<string, int> progress)
    {
        bool deps = InstallDeps(o, progress);
        Install(o, progress == null ? null : (Action<string, int>)((m, p) => progress(m, deps ? 35 + p * 60 / 100 : p * 95 / 100)));
        QueueModel(o, progress);
        if (progress != null) progress("Done", 100);
        if (o.Launch && !o.DryRun) Process.Start(new ProcessStartInfo(Path.Combine(o.Dir, ExeName)) { WorkingDirectory = o.Dir, UseShellExecute = true });
    }

    // Installs the requirements that are missing and ticked. Returns whether anything was installed.
    static bool InstallDeps(Options o, Action<string, int> progress)
    {
        bool any = false;
        string agree = " -e --silent --accept-package-agreements --accept-source-agreements --disable-interactivity";
        if (o.DepNode && !HasNode())
        {
            any = true;
            var wg = Winget();
            if (wg == null) throw new Exception("Windows' package installer (winget) isn't available, so Node.js can't be installed automatically. Install it from nodejs.org, then run setup again.");
            RunWait(wg, "install --id OpenJS.NodeJS.LTS" + agree, o, progress, "Installing Node.js (Windows may ask for permission)", 5);
            RefreshPath();
            if (!o.DryRun && !HasNode()) throw new Exception("Node.js didn't install. Install it from nodejs.org, then run setup again.");
        }
        if (o.DepOllama && !HasOllama())
        {
            any = true;
            var wg = Winget();
            if (wg == null) throw new Exception("Windows' package installer (winget) isn't available, so Ollama can't be installed automatically. Install it from ollama.com, then run setup again.");
            // Claude Code needs a longer context than Ollama's default; set it before Ollama first starts
            if (Environment.GetEnvironmentVariable("OLLAMA_CONTEXT_LENGTH", EnvironmentVariableTarget.User) == null)
            {
                Log("set user OLLAMA_CONTEXT_LENGTH=32768");
                if (!o.DryRun) Environment.SetEnvironmentVariable("OLLAMA_CONTEXT_LENGTH", "32768", EnvironmentVariableTarget.User);
            }
            RunWait(wg, "install --id Ollama.Ollama" + agree, o, progress, "Installing Ollama", 15);
            RefreshPath();
            if (!o.DryRun && !HasOllama()) throw new Exception("Ollama didn't install. Install it from ollama.com, then run setup again.");
        }
        if (o.DepClaude && !HasClaudeCode())
        {
            any = true;
            // Anthropic's official installer for Windows
            RunWait("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -Command \"irm https://claude.ai/install.ps1 | iex\"", o, progress, "Installing Claude Code", 25);
            if (!o.DryRun && !HasClaudeCode()) throw new Exception("Claude Code didn't install. See https://docs.claude.com/en/docs/claude-code/setup, then run setup again.");
        }
        return any;
    }

    // Hands the model download to Clod AI's own download queue (progress bar in the app, resumes after restarts)
    static void QueueModel(Options o, Action<string, int> progress)
    {
        if (o.Model == null) return;
        var have = OllamaModels();
        if (have != null && have.Any(n => n.Equals(o.Model, StringComparison.OrdinalIgnoreCase))) { Log("model already installed: " + o.Model); return; }
        if (progress != null) progress("Starting the " + o.Model + " download in Clod AI", 97);
        Log("queue model: " + o.Model);
        if (o.DryRun) return;
        // start Clod AI in the background (it starts Ollama too), then wait for both
        if (!UrlUp("http://127.0.0.1:4317/")) Process.Start(new ProcessStartInfo(Path.Combine(o.Dir, ExeName), "--background") { WorkingDirectory = o.Dir, UseShellExecute = true });
        for (int i = 0; i < 120 && !(UrlUp("http://127.0.0.1:4317/") && UrlUp("http://127.0.0.1:11434/api/version")); i++) { Wait(progress, 500); }
        try
        {
            using (var wc = new System.Net.WebClient { Proxy = null })
            {
                wc.Headers[System.Net.HttpRequestHeader.ContentType] = "application/json";
                wc.UploadString("http://127.0.0.1:4317/api/pull", "{\"name\":\"" + o.Model + "\",\"localOnly\":true}");
            }
        }
        catch (Exception ex)
        {
            Log("queue failed: " + ex.Message);
            throw new Exception("Clod AI is installed, but the " + o.Model + " download couldn't be started. Open Clod AI's Model library to download it.");
        }
    }

    static bool UrlUp(string url)
    {
        try
        {
            var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
            req.Timeout = 1500; req.Proxy = null;
            using (req.GetResponse()) return true;
        }
        catch { return false; }
    }

    static void Wait(Action<string, int> progress, int ms)
    {
        var until = DateTime.Now.AddMilliseconds(ms);
        while (DateTime.Now < until) { Application.DoEvents(); Thread.Sleep(50); }
    }

    // Runs a program and waits, keeping the setup window responsive
    static int RunWait(string exe, string args, Options o, Action<string, int> progress, string what, int pct)
    {
        Log((o.DryRun ? "would run: " : "run: ") + exe + " " + args);
        if (progress != null) progress(what, pct);
        if (o.DryRun) return 0;
        var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true };
        using (var p = Process.Start(psi))
        {
            while (!p.WaitForExit(100)) Application.DoEvents();
            Log("exit code " + p.ExitCode);
            return p.ExitCode;
        }
    }

    // New installs add to PATH; pick that up without restarting setup
    static void RefreshPath()
    {
        string m = Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.Machine) ?? "";
        string u = Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.User) ?? "";
        Environment.SetEnvironmentVariable("PATH", m + ";" + u);
    }

    // ---------------- install the app ----------------
    public static void Install(Options o, Action<string, int> progress)
    {
        if (o.Stop) StopRunning();
        string dir = Path.GetFullPath(o.Dir).TrimEnd('\\') + "\\";
        Directory.CreateDirectory(dir);
        var written = new List<string>();

        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
        {
            int n = 0, total = zip.Entries.Count;
            foreach (var e in zip.Entries)
            {
                n++;
                string rel = e.FullName.Replace('/', '\\');
                string path = Path.GetFullPath(Path.Combine(dir, rel));
                if (!path.StartsWith(dir, StringComparison.OrdinalIgnoreCase)) continue;
                if (e.Name.Length == 0) { Directory.CreateDirectory(path); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                Retry(() => { using (var src = e.Open()) using (var f = File.Create(path)) src.CopyTo(f); });
                written.Add(rel);
                if (progress != null) progress("Copying " + rel, n * 85 / Math.Max(1, total));
            }
        }
        File.WriteAllLines(Path.Combine(dir, FileList), written);
        if (progress != null) progress("Removing the earlier version", 87);
        RemoveOldInstall(o, dir);

        string self = Path.GetFullPath(Application.ExecutablePath);
        string uninst = Path.Combine(dir, "Uninstall.exe");
        if (!self.Equals(uninst, StringComparison.OrdinalIgnoreCase)) Retry(() => File.Copy(self, uninst, true));

        string exe = Path.Combine(dir, ExeName);
        if (o.Shortcuts)
        {
            if (progress != null) progress("Creating shortcuts", 90);
            foreach (var l in LegacyLinks()) if (File.Exists(l)) File.Delete(l);
            SetLink(DesktopLnk(), o.Desktop, exe, "", dir, "Clod AI - local agent on your own models");
            SetLink(MenuLnk(), o.Menu, exe, "", dir, "Clod AI - local agent on your own models");
            SetLink(StartupLnk(), o.Login, exe, "--background", dir, "Starts Clod AI in the background at login");
        }
        if (o.Registry)
        {
            if (progress != null) progress("Registering in Settings > Apps", 95);
            using (var k = Registry.CurrentUser.CreateSubKey(RegPath))
            {
                k.SetValue("DisplayName", AppName);
                k.SetValue("DisplayVersion", Version);
                k.SetValue("DisplayIcon", exe);
                k.SetValue("InstallLocation", dir.TrimEnd('\\'));
                k.SetValue("UninstallString", "\"" + uninst + "\" /uninstall");
                k.SetValue("QuietUninstallString", "\"" + uninst + "\" /uninstall /S");
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                long bytes = Directory.GetFiles(dir, "*", SearchOption.AllDirectories).Sum(f => new FileInfo(f).Length);
                k.SetValue("EstimatedSize", (int)(bytes / 1024), RegistryValueKind.DWord);
            }
        }
        if (progress != null) progress("Installed", 100);
        Log("app installed to " + dir);
    }

    static void SetLink(string path, bool want, string target, string args, string dir, string desc)
    {
        if (!want) { if (File.Exists(path)) File.Delete(path); return; }
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic lnk = shell.CreateShortcut(path);
        lnk.TargetPath = target;
        lnk.Arguments = args;
        lnk.WorkingDirectory = dir;
        lnk.IconLocation = target + ",0";
        lnk.Description = desc;
        lnk.Save();
    }

    static string LinkTarget(string path)
    {
        try
        {
            if (!File.Exists(path)) return "";
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            return (string)shell.CreateShortcut(path).TargetPath;
        }
        catch { return ""; }
    }

    // ---------------- running copies ----------------
    public static bool IsRunning()
    {
        return new[] { "Clod AI", "Cerebrix AI", "Synapse AI", "Claude GUI" }.Any(n => Process.GetProcessesByName(n).Length > 0) || ServerPid() > 0;
    }

    // Closes the tray app (this version or the earlier "Claude GUI") and the server with its agent runs
    public static void StopRunning()
    {
        foreach (var name in new[] { "Clod AI", "Cerebrix AI", "Synapse AI", "Claude GUI" })
            foreach (var p in Process.GetProcessesByName(name))
            {
                try { p.Kill(); p.WaitForExit(3000); } catch { }
            }
        int pid = ServerPid();
        if (pid > 0) RunHidden("taskkill.exe", "/PID " + pid + " /T /F");
        Thread.Sleep(600);
    }

    // node.exe listening on the app's port
    static int ServerPid()
    {
        foreach (var line in RunHidden("netstat.exe", "-ano -p TCP").Split('\n'))
        {
            var parts = line.Split(new[] { ' ', '\t', '\r' }, StringSplitOptions.RemoveEmptyEntries);
            int pid;
            if (parts.Length >= 5 && parts[1].EndsWith(":4317") && parts[3] == "LISTENING" && int.TryParse(parts[4], out pid))
            {
                try { if (Process.GetProcessById(pid).ProcessName.Equals("node", StringComparison.OrdinalIgnoreCase)) return pid; } catch { }
            }
        }
        return 0;
    }

    static string RunHidden(string exe, string args)
    {
        try
        {
            var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
            using (var p = Process.Start(psi)) { string o = p.StandardOutput.ReadToEnd(); p.WaitForExit(5000); return o; }
        }
        catch { return ""; }
    }

    static void Retry(Action a)
    {
        for (int i = 0; ; i++)
        {
            try { a(); return; }
            catch (IOException) { if (i >= 15) throw; Thread.Sleep(300); }
            catch (UnauthorizedAccessException) { if (i >= 15) throw; Thread.Sleep(300); }
        }
    }

    // ---------------- replace earlier installs under the app's previous names ----------------
    static readonly string[] OldNames = { "Cerebrix AI", "Synapse AI" };
    static void RemoveOldInstall(Options o, string newDir)
    {
        foreach (var name in OldNames)
        {
            string reg = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + name.Replace(" ", "");
            string old = null;
            if (o.OldDir != null) { if (File.Exists(Path.Combine(o.OldDir, name + ".exe"))) old = o.OldDir; }
            else if (o.Registry)
            {
                using (var k = Registry.CurrentUser.OpenSubKey(reg))
                    if (k != null) old = k.GetValue("InstallLocation") as string;
                if (old == null)
                {
                    var guess = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", name);
                    if (File.Exists(Path.Combine(guess, FileList))) old = guess;
                }
            }
            if (o.Registry) Registry.CurrentUser.DeleteSubKeyTree(reg, false);
            if (old == null) continue;
            old = Path.GetFullPath(old).TrimEnd('\\');
            if (old.Equals(newDir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
            string list = Path.Combine(old, FileList);
            if (!File.Exists(list)) continue; // not a folder setup made: leave it alone

            // bring the chat backup along
            string backup = Path.Combine(old, "chats-backup.json"), target = Path.Combine(newDir, "chats-backup.json");
            if (File.Exists(backup) && !File.Exists(target)) { try { File.Move(backup, target); } catch { } }
            RemoveListed(old, list);
        }
    }

    // Deletes what setup put in a folder (plus the files the app writes), then the folder if it is empty
    static void RemoveListed(string dir, string list)
    {
        var files = File.ReadAllLines(list).Where(l => l.Trim().Length > 0).Concat(Generated);
        foreach (var rel in files)
        {
            string path = Path.GetFullPath(Path.Combine(dir, rel));
            if (!path.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase)) continue;
            try { if (File.Exists(path)) Retry(() => File.Delete(path)); } catch { }
        }
        foreach (var sub in Directory.GetDirectories(dir, "*", SearchOption.AllDirectories).OrderByDescending(d => d.Length))
            try { if (!Directory.EnumerateFileSystemEntries(sub).Any()) Directory.Delete(sub); } catch { }
        try { if (!Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir); } catch { }
    }

    // ---------------- uninstall ----------------
    // Uninstall.exe can't delete itself, so it runs a copy from the temp folder
    static int BeginUninstall(bool silent, bool noStop)
    {
        string dir = Path.GetDirectoryName(Path.GetFullPath(Application.ExecutablePath));
        string tmp = Path.Combine(Path.GetTempPath(), "ClodAI-uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
        File.Copy(Application.ExecutablePath, tmp, true);
        Process.Start(tmp, "/uninstall-run \"" + dir + "\"" + (silent ? " /S" : "") + (noStop ? " /NoStop" : ""));
        return 0;
    }

    static int Uninstall(string dir, bool silent, bool stop)
    {
        dir = Path.GetFullPath(dir).TrimEnd('\\');
        string list = Path.Combine(dir, FileList);
        if (!File.Exists(list))
        {
            if (!silent) MessageBox.Show("Clod AI doesn't seem to be installed in:\n" + dir, AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
        if (!silent && MessageBox.Show("Remove Clod AI from this PC?\n\nYour chats stay in Chrome, and the chat backup file is kept.",
                AppName, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 0;

        if (stop) StopRunning();
        string exe = Path.Combine(dir, ExeName);
        foreach (var l in new[] { DesktopLnk(), MenuLnk(), StartupLnk() })
            if (LinkTarget(l).Equals(exe, StringComparison.OrdinalIgnoreCase)) File.Delete(l);
        using (var k = Registry.CurrentUser.OpenSubKey(RegPath))
        {
            string loc = k == null ? null : k.GetValue("InstallLocation") as string;
            if (loc != null && loc.TrimEnd('\\').Equals(dir, StringComparison.OrdinalIgnoreCase)) { k.Close(); Registry.CurrentUser.DeleteSubKeyTree(RegPath, false); }
        }

        // only what setup installed, and the files the app itself writes; nothing else in the folder
        var files = File.ReadAllLines(list).Where(l => l.Trim().Length > 0).Concat(Generated);
        foreach (var rel in files)
        {
            string path = Path.GetFullPath(Path.Combine(dir, rel));
            if (!path.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase)) continue;
            try { if (File.Exists(path)) Retry(() => File.Delete(path)); } catch { }
        }
        foreach (var sub in Directory.GetDirectories(dir, "*", SearchOption.AllDirectories).OrderByDescending(d => d.Length))
            try { if (!Directory.EnumerateFileSystemEntries(sub).Any()) Directory.Delete(sub); } catch { }
        bool kept = File.Exists(Path.Combine(dir, "chats-backup.json"));
        try { if (!Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir); } catch { }

        if (!silent) MessageBox.Show("Clod AI was removed." + (kept ? "\n\nYour chat backup was kept in:\n" + dir : ""), AppName);
        // remove this temporary copy once it has exited
        var self = Application.ExecutablePath;
        if (Path.GetDirectoryName(self).TrimEnd('\\').Equals(Path.GetTempPath().TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
            Process.Start(new ProcessStartInfo("cmd.exe", "/c ping -n 3 127.0.0.1 >nul & del \"" + self + "\"") { CreateNoWindow = true, UseShellExecute = false });
        return 0;
    }
}

// ---------------- setup window ----------------
class SetupForm : Form
{
    readonly Options o;
    readonly TextBox dirBox;
    readonly CheckBox cDesk, cMenu, cLogin, cLaunch;
    readonly Button install, cancel, browse;
    readonly ProgressBar bar;
    readonly Label status;
    readonly List<string> missing = new List<string>();
    CheckBox depNode, depOllama, depClaude, cModel;
    ComboBox modelBox;

    public SetupForm(Options opts)
    {
        o = opts;
        Text = Setup.AppName + " Setup";
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Segoe UI", 9.5f);
        ClientSize = new Size(540, 640);

        int y = 18;
        Controls.Add(new Label { Text = Setup.AppName, Font = new Font("Segoe UI", 16f, FontStyle.Bold), AutoSize = true, Location = new Point(22, y) });
        Controls.Add(new Label { Text = "version " + Setup.Version, ForeColor = Color.Gray, AutoSize = true, Location = new Point(150, y + 12) });
        y += 42;
        Controls.Add(new Label
        {
            Text = "A local AI agent: it runs the Claude Code agent on your own Ollama models, so your code and chats stay on this PC.",
            Location = new Point(22, y), Size = new Size(496, 40)
        });
        y += 48;

        bool winget = Setup.Winget() != null;
        bool hasOllama = Setup.HasOllama();
        var req = new GroupBox { Text = "This PC needs", Location = new Point(22, y), Size = new Size(496, 196) };
        Controls.Add(req);
        depNode = AddRequirement(req, 24, "Node.js", "runs the app", Setup.HasNode(), winget, "https://nodejs.org/");
        depOllama = AddRequirement(req, 50, "Ollama", "runs the AI models", hasOllama, winget, "https://ollama.com/download");
        depClaude = AddRequirement(req, 76, "Claude Code", "the agent", Setup.HasClaudeCode(), true, "https://docs.claude.com/en/docs/claude-code/setup");

        // starter model: suggested for this PC's memory; ticked when there are no models yet
        var have = Setup.OllamaModels();
        cModel = new CheckBox { Text = "Download a starter model after installing:", Location = new Point(14, 108), AutoSize = true,
            Checked = !hasOllama || (have != null && have.Length == 0) };
        modelBox = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Location = new Point(34, 134), Size = new Size(446, 26) };
        modelBox.Items.AddRange(Setup.Models);
        modelBox.SelectedIndex = Setup.SuggestedModel();
        cModel.CheckedChanged += (s, e) => modelBox.Enabled = cModel.Checked;
        modelBox.Enabled = cModel.Checked;
        req.Controls.Add(cModel); req.Controls.Add(modelBox);
        req.Controls.Add(new Label { Text = "Installs come from their official sources and need internet; Clod AI itself then runs offline.",
            ForeColor = Color.Gray, Location = new Point(14, 166), Size = new Size(470, 20), Font = new Font("Segoe UI", 8.5f) });
        y += 210;

        Controls.Add(new Label { Text = "Install to", AutoSize = true, Location = new Point(22, y) });
        y += 22;
        dirBox = new TextBox { Text = o.Dir, Location = new Point(22, y), Size = new Size(400, 26) };
        browse = new Button { Text = "Browse\u2026", Location = new Point(430, y - 1), Size = new Size(88, 28) };
        browse.Click += (s, e) =>
        {
            using (var d = new FolderBrowserDialog { Description = "Choose where to install Clod AI", SelectedPath = Directory.Exists(dirBox.Text) ? dirBox.Text : "" })
            {
                if (d.ShowDialog(this) != DialogResult.OK) return;
                var p = d.SelectedPath;
                // its own folder, so uninstalling never touches other files
                if (!Path.GetFileName(p.TrimEnd('\\')).Equals("Clod AI", StringComparison.OrdinalIgnoreCase)) p = Path.Combine(p, "Clod AI");
                dirBox.Text = p;
            }
        };
        Controls.Add(dirBox); Controls.Add(browse);
        y += 40;

        cDesk = AddCheck("Desktop shortcut", true, ref y);
        cMenu = AddCheck("Start menu shortcut", true, ref y);
        cLogin = AddCheck("Start at login (runs quietly in the system tray)", true, ref y);
        cLaunch = AddCheck("Open Clod AI when setup finishes", true, ref y);
        y += 6;

        bar = new ProgressBar { Location = new Point(22, y), Size = new Size(496, 14), Visible = false };
        status = new Label { Location = new Point(22, y + 18), Size = new Size(496, 20), ForeColor = Color.Gray };
        Controls.Add(bar); Controls.Add(status);

        install = new Button { Text = "Install", Location = new Point(332, y + 46), Size = new Size(90, 30) };
        cancel = new Button { Text = "Cancel", Location = new Point(428, y + 46), Size = new Size(90, 30) };
        ClientSize = new Size(540, y + 92);
        install.Click += (s, e) => DoInstall();
        cancel.Click += (s, e) => Close();
        Controls.Add(install); Controls.Add(cancel);
        AcceptButton = install; CancelButton = cancel;
    }

    // A requirement row. Missing ones get an "Install it" checkbox (ticked), or a download link if setup can't install it.
    CheckBox AddRequirement(Control parent, int y, string name, string what, bool found, bool canInstall, string url)
    {
        parent.Controls.Add(new Label
        {
            Text = found ? "\u2713" : "\u2717", ForeColor = found ? Color.FromArgb(40, 140, 70) : Color.FromArgb(200, 60, 50),
            Font = new Font("Segoe UI", 10f, FontStyle.Bold), Location = new Point(14, y - 2), Size = new Size(20, 22)
        });
        parent.Controls.Add(new Label { Text = name + " (" + what + ")" + (found ? " - found" : " - not found"), Location = new Point(36, y), AutoSize = true });
        if (found) return null;
        missing.Add(name);
        if (canInstall)
        {
            var c = new CheckBox { Text = "Install it", Checked = true, Location = new Point(390, y - 2), AutoSize = true };
            parent.Controls.Add(c);
            return c;
        }
        var link = new LinkLabel { Text = "Download", Location = new Point(400, y), AutoSize = true };
        link.LinkClicked += (s, e) => Process.Start(url);
        parent.Controls.Add(link);
        return null;
    }

    CheckBox AddCheck(string text, bool on, ref int y)
    {
        var c = new CheckBox { Text = text, Checked = on, Location = new Point(22, y), AutoSize = true };
        Controls.Add(c);
        y += 26;
        return c;
    }

    void DoInstall()
    {
        string dir = dirBox.Text.Trim();
        if (dir.Length == 0 || !Path.IsPathRooted(dir)) { MessageBox.Show(this, "Choose a full folder path, like C:\\Apps\\Clod AI.", Text); return; }
        o.DepNode = depNode != null && depNode.Checked;
        o.DepOllama = depOllama != null && depOllama.Checked;
        o.DepClaude = depClaude != null && depClaude.Checked;
        o.Model = cModel.Checked ? ((Setup.ModelChoice)modelBox.SelectedItem).Id : null;
        var skipped = missing.Where(n => !(n == "Node.js" && o.DepNode) && !(n == "Ollama" && o.DepOllama) && !(n == "Claude Code" && o.DepClaude)).ToList();
        if (skipped.Count > 0 && MessageBox.Show(this,
                "Not installed: " + string.Join(", ", skipped) + ".\n\nClod AI won't work until they're installed. Continue anyway?",
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        if (o.Model != null && skipped.Contains("Ollama"))
        {
            MessageBox.Show(this, "The starter model needs Ollama. Tick \"Install it\" for Ollama, or untick the model.", Text);
            return;
        }
        if (Setup.IsRunning() && MessageBox.Show(this,
                "Clod AI or an earlier version of it (Cerebrix AI, Synapse AI, Claude GUI) is running. Setup will close it.\n\nA chat that is working right now stops; you can press Continue in it afterwards.",
                Text, MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return;

        o.Dir = dir; o.Desktop = cDesk.Checked; o.Menu = cMenu.Checked; o.Login = cLogin.Checked; o.Launch = cLaunch.Checked;
        foreach (Control c in Controls) if (c != bar && c != status) c.Enabled = false;
        bar.Visible = true;
        try
        {
            Setup.InstallAll(o, (msg, pct) => { status.Text = msg; bar.Value = Math.Max(0, Math.Min(100, pct)); Application.DoEvents(); });
            if (!o.Launch || o.Model != null)
                MessageBox.Show(this, "Clod AI is installed in:\n" + dir +
                    (o.Model != null ? "\n\nThe " + o.Model + " download has started. Its progress shows in Clod AI under Downloads." : ""), Text);
            Close();
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, "Setup couldn't finish:\n" + ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            foreach (Control c in Controls) c.Enabled = true;
            bar.Visible = false; status.Text = "";
        }
    }
}
