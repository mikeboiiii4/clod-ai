// Clod AI tray launcher: runs the local Claude Code agent GUI.
// Starts the GUI server (node server.js) hidden, opens the GUI in a Chrome app window,
// and keeps a tray icon with Open / Restart / Start at login / Quit.
// Run with --background to only start the server (used at Windows login).
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Threading;
using System.Windows.Forms;

static class ClaudeGui
{
    const string Url = "http://localhost:4317";
    const int Port = 4317;
    static string dir;
    static Process server;           // the server this app started (null if started elsewhere)
    static NotifyIcon tray;
    static ToolStripMenuItem loginItem;
    static readonly string startupLink = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Clod AI (background).lnk");

    [STAThread]
    static void Main(string[] args)
    {
        // Show any unexpected error instead of closing silently
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (s, e) => MessageBox.Show(e.Exception.Message, "Clod AI - error");
        AppDomain.CurrentDomain.UnhandledException += (s, e) => MessageBox.Show(e.ExceptionObject.ToString(), "Clod AI - error");
        try { Run(args); }
        catch (Exception ex) { MessageBox.Show(ex.ToString(), "Clod AI - error"); }
    }

    static void Run(string[] args)
    {
        dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        bool background = args.Any(a => a.Equals("--background", StringComparison.OrdinalIgnoreCase));

        // One tray icon only: a second launch just opens the GUI window
        bool first;
        var mutex = new Mutex(true, "Local\\ClodAITray", out first);
        if (!first)
        {
            if (!background) { EnsureServer(); OpenGui(); }
            return;
        }

        Application.EnableVisualStyles();
        if (!File.Exists(Path.Combine(dir, "server.js")))
        {
            MessageBox.Show("server.js was not found next to this program:\n" + dir, "Clod AI");
            return;
        }

        BuildTray();
        StartOllama();
        if (!EnsureServer())
        {
            MessageBox.Show("The GUI server didn't start. See server-errors.log in:\n" + dir, "Clod AI");
        }
        else if (!background) OpenGui();

        Application.Run();
        GC.KeepAlive(mutex);
    }

    // ---- tray ----
    static void BuildTray()
    {
        var menu = new ContextMenuStrip();
        var open = new ToolStripMenuItem("Open GUI", null, (s, e) => { EnsureServer(); OpenGui(); });
        open.Font = new Font(open.Font, FontStyle.Bold);
        menu.Items.Add(open);
        menu.Items.Add(new ToolStripMenuItem("Restart server", null, (s, e) => RestartServer()));
        menu.Items.Add(new ToolStripSeparator());
        loginItem = new ToolStripMenuItem("Start at login", null, (s, e) => ToggleLogin());
        loginItem.Checked = File.Exists(startupLink);
        menu.Items.Add(loginItem);
        menu.Items.Add(new ToolStripMenuItem("Open project folder", null, (s, e) => Process.Start("explorer.exe", "\"" + dir + "\"")));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("Quit (stops the server)", null, (s, e) => Quit()));

        tray = new NotifyIcon();
        tray.Icon = LoadIcon();
        tray.Text = "Clod AI - running";
        tray.ContextMenuStrip = menu;
        tray.Visible = true;
        tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) { EnsureServer(); OpenGui(); } };
    }

    static Icon LoadIcon()
    {
        try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
        catch { return SystemIcons.Application; }
    }

    // ---- server ----
    static bool ServerUp()
    {
        try
        {
            // 127.0.0.1, not localhost: localhost can resolve to IPv6 first, and the server listens on IPv4 only
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + Port + "/");
            req.Timeout = 2000;
            req.Proxy = null;
            using (var r = (HttpWebResponse)req.GetResponse()) return r.StatusCode == HttpStatusCode.OK;
        }
        catch { return false; }
    }

    static bool EnsureServer()
    {
        if (ServerUp()) return true;
        string node = FindNode();
        if (node == null)
        {
            MessageBox.Show("Node.js was not found. Install it from nodejs.org, then try again.", "Clod AI");
            return false;
        }
        var psi = new ProcessStartInfo(node, "server.js");
        psi.WorkingDirectory = dir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        server = new Process();
        server.StartInfo = psi;
        var outLog = OpenLog("server.log");
        var errLog = OpenLog("server-errors.log");
        server.OutputDataReceived += (s, e) => { if (e.Data != null && outLog != null) lock (outLog) outLog.WriteLine(e.Data); };
        server.ErrorDataReceived += (s, e) => { if (e.Data != null && errLog != null) lock (errLog) errLog.WriteLine(e.Data); };
        server.Start();
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
        for (int i = 0; i < 40; i++) { if (ServerUp()) return true; Thread.Sleep(500); }
        return false;
    }

    static void StopServer()
    {
        // Stop whatever is serving the GUI port (ours, or one started some other way), with its chats
        int pid = server != null && !server.HasExited ? server.Id : PortOwner();
        if (pid > 0) RunHidden("taskkill.exe", "/PID " + pid + " /T /F");
        server = null;
        for (int i = 0; i < 20 && ServerUp(); i++) Thread.Sleep(250);
    }

    static void RestartServer()
    {
        StopServer();
        bool ok = EnsureServer();
        tray.ShowBalloonTip(2500, "Clod AI", ok ? "Server restarted." : "Server didn't start. See server-errors.log.",
            ok ? ToolTipIcon.Info : ToolTipIcon.Error);
    }

    static void Quit()
    {
        StopServer();
        tray.Visible = false;
        tray.Dispose();
        Application.Exit();
    }

    // PID listening on the GUI port, from netstat
    static int PortOwner()
    {
        string output = RunHidden("netstat.exe", "-ano -p TCP");
        foreach (var line in output.Split('\n'))
        {
            var parts = line.Split(new[] { ' ', '\t', '\r' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length >= 5 && parts[1].EndsWith(":" + Port) && parts[3] == "LISTENING")
            {
                int pid; if (int.TryParse(parts[4], out pid)) return pid;
            }
        }
        return 0;
    }

    // ---- helpers ----
    // Log files that never block or crash the app (null if the file can't be opened)
    static StreamWriter OpenLog(string name)
    {
        try
        {
            var fs = new FileStream(Path.Combine(dir, name), FileMode.Create, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
            return new StreamWriter(fs) { AutoFlush = true };
        }
        catch { return null; }
    }

    static string FindNode()
    {
        foreach (var p in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try { var f = Path.Combine(p.Trim().Trim('"'), "node.exe"); if (File.Exists(f)) return f; } catch { }
        }
        var pf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        return File.Exists(pf) ? pf : null;
    }

    // Starts the Ollama server directly ("ollama serve", hidden) rather than Ollama's tray app:
    // the tray app can fail to bring its server up, and Clod AI only needs the server.
    // Left running on Quit, so other apps (and the next Clod AI launch) can keep using it.
    static void StartOllama()
    {
        if (Process.GetProcessesByName("ollama").Length > 0) return;
        var exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Ollama", "ollama.exe");
        if (!File.Exists(exe)) return;
        var psi = new ProcessStartInfo(exe, "serve");
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        try { Process.Start(psi); } catch { }
    }

    static void OpenGui()
    {
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string[] browsers = {
            Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(local, @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe"),
        };
        var b = browsers.FirstOrDefault(File.Exists);
        if (b != null) Process.Start(b, "--app=" + Url);
        else Process.Start(Url);
    }

    static void ToggleLogin()
    {
        if (File.Exists(startupLink)) File.Delete(startupLink);
        else
        {
            // Windows Script Host makes the .lnk; the exe starts hidden in the tray with --background
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic lnk = shell.CreateShortcut(startupLink);
            lnk.TargetPath = Application.ExecutablePath;
            lnk.Arguments = "--background";
            lnk.WorkingDirectory = dir;
            lnk.Description = "Starts Clod AI in the background at login";
            lnk.Save();
        }
        loginItem.Checked = File.Exists(startupLink);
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
}
