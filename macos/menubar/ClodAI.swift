// Clod AI menu bar app (the macOS equivalent of windows/tray/ClaudeGui.cs).
// Starts Ollama (with the 32K context Claude Code needs) and the GUI server (node server.js),
// opens the GUI in a Chrome app window (Safari if there's no Chrome), and keeps a menu bar icon
// with Open / Restart server / Start at login / Open project folder / Quit.
// Run with --background to only start the servers (used at login).
// Everything stays on this Mac: the only addresses used are 127.0.0.1 ports.
import AppKit

let env = ProcessInfo.processInfo.environment
let port = Int(env["GUI_PORT"] ?? "") ?? 4317          // GUI_PORT is passed on to server.js too (for tests)
let guiURL = "http://localhost:\(port)"
let ollamaURL = "http://127.0.0.1:11434"
let minContext = 32768
let home = FileManager.default.homeDirectoryForCurrentUser.path
let agentLabel = "local.clodai.menubar"
let agentPlist = "\(home)/Library/LaunchAgents/\(agentLabel).plist"
let logDir = "\(home)/Library/Logs/Clod AI"
// The packaged app keeps its chats and caches here (its own folder must not change: that breaks its signature)
let dataDir = "\(home)/Library/Application Support/Clod AI"

// Apps started from Finder get a bare PATH: add the usual places for node, ollama and claude,
// so the agent's shell commands find Homebrew tools too
let searchPath = ["/opt/homebrew/bin", "/usr/local/bin", "\(home)/.local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
let childPath = (searchPath + (env["PATH"] ?? "").split(separator: ":").map(String.init))
  .reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }.joined(separator: ":")

// The project folder with server.js: packaged apps carry it in Resources/app; a development
// build records the project folder in Info.plist (ClodProjectDir) when build.sh makes it
func findProjectDir() -> String? {
  var dirs: [String] = []
  if let r = Bundle.main.resourcePath { dirs.append("\(r)/app") }
  if let d = Bundle.main.object(forInfoDictionaryKey: "ClodProjectDir") as? String { dirs.append(d) }
  return dirs.first { FileManager.default.fileExists(atPath: "\($0)/server.js") }
}

func findTool(_ name: String, extra: [String] = []) -> String? {
  (searchPath.map { "\($0)/\(name)" } + extra).first { FileManager.default.isExecutableFile(atPath: $0) }
}

// Runs a command and returns its output ("" if it fails)
@discardableResult
func run(_ exe: String, _ args: [String]) -> String {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: exe)
  p.arguments = args
  let pipe = Pipe()
  p.standardOutput = pipe
  p.standardError = FileHandle.nullDevice
  do { try p.run() } catch { return "" }
  let data = pipe.fileHandleForReading.readDataToEndOfFile()
  p.waitUntilExit()
  return String(data: data, encoding: .utf8) ?? ""
}

// GET a local URL; nil if nothing answers
func fetch(_ url: String, timeout: TimeInterval = 2) -> Data? {
  guard let u = URL(string: url) else { return nil }
  var req = URLRequest(url: u, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
  req.httpMethod = "GET"
  var result: Data?
  let done = DispatchSemaphore(value: 0)
  URLSession.shared.dataTask(with: req) { data, resp, _ in
    if (resp as? HTTPURLResponse)?.statusCode == 200 { result = data ?? Data() }
    done.signal()
  }.resume()
  _ = done.wait(timeout: .now() + timeout + 1)
  return result
}

// The menu bar icon: the clay spark swirl (6 curved rays around a small core), drawn as a
// template image so macOS colors it for light and dark menu bars
func swirlIcon() -> NSImage {
  let s: CGFloat = 18
  let img = NSImage(size: NSSize(width: s, height: s), flipped: true) { _ in
    let c = CGPoint(x: s / 2, y: s / 2)
    let rin = s * 0.16, rout = s * 0.45, bend: CGFloat = 45
    func pt(_ r: CGFloat, _ deg: CGFloat) -> CGPoint {
      let a = deg * .pi / 180
      return CGPoint(x: c.x + r * cos(a), y: c.y + r * sin(a))
    }
    NSColor.black.set()
    for i in 0..<6 {
      let deg = CGFloat(i) / 6 * 360 - 90
      let path = NSBezierPath()
      path.lineWidth = s * 0.12
      path.lineCapStyle = .round
      path.move(to: pt(rin, deg))
      path.curve(to: pt(rout, deg + bend),
                 controlPoint1: pt(rin + (rout - rin) * 0.4, deg + bend * 0.15),
                 controlPoint2: pt(rin + (rout - rin) * 0.75, deg + bend * 0.55))
      path.stroke()
    }
    let core = s * 0.11
    NSBezierPath(ovalIn: NSRect(x: c.x - core, y: c.y - core, width: core * 2, height: core * 2)).fill()
    return true
  }
  img.isTemplate = true
  img.accessibilityDescription = "Clod AI"
  return img
}

final class App: NSObject, NSApplicationDelegate {
  let background = CommandLine.arguments.contains("--background")
  var dir = ""
  var statusItem: NSStatusItem!
  var loginItem: NSMenuItem!
  var ollamaItem: NSMenuItem!
  var server: Process?   // the server this app started (nil if started some other way)
  var ollama: Process?   // the Ollama this app started

  func applicationDidFinishLaunching(_ note: Notification) {
    // One menu bar icon only: a second copy (e.g. the login agent after a manual start) just opens the window
    let others = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? agentLabel)
      .filter { $0.processIdentifier != getpid() }
    if !others.isEmpty {
      if !background { DispatchQueue.global().async { if self.serverUp() { self.openGUI() } } }
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { NSApp.terminate(nil) }
      return
    }
    guard let d = findProjectDir() else {
      alert("server.js was not found.", "Rebuild the app with macos/menubar/build.sh from the project folder.")
      NSApp.terminate(nil); return
    }
    dir = d
    try? FileManager.default.createDirectory(atPath: logDir, withIntermediateDirectories: true)
    // First run on a new Mac: offer to install what's missing, in a Terminal window the user can watch
    let missing = missingTools()
    if !missing.isEmpty {
      if !background { offerSetup(missing) }
      NSApp.terminate(nil); return
    }
    buildMenu()
    DispatchQueue.global().async {
      self.ensureOllama()
      let ok = self.ensureServer()
      DispatchQueue.main.async {
        if !ok { self.alert("The GUI server didn't start.", "See server-errors.log in ~/Library/Logs/Clod AI.") }
        else if !self.background { self.openGUI() }
      }
    }
  }

  // Opening the app again (Finder, Spotlight, Dock) opens the window
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    openFromMenu(); return false
  }

  // ---- menu ----
  func buildMenu() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    statusItem.button?.image = swirlIcon()
    statusItem.button?.toolTip = "Clod AI"
    let menu = NSMenu()
    let open = item("Open Clod AI", #selector(openFromMenu), key: "o")
    open.attributedTitle = NSAttributedString(string: "Open Clod AI", attributes: [.font: NSFont.boldSystemFont(ofSize: 13)])
    menu.addItem(open)
    menu.addItem(item("Restart server", #selector(restartServer)))
    ollamaItem = item("Restart Ollama with a 32K context", #selector(restartOllamaFromMenu))
    ollamaItem.isHidden = true
    menu.addItem(ollamaItem)
    menu.addItem(.separator())
    loginItem = item("Start at login", #selector(toggleLogin))
    loginItem.state = FileManager.default.fileExists(atPath: agentPlist) ? .on : .off
    menu.addItem(loginItem)
    menu.addItem(item("Open project folder", #selector(openFolder)))
    menu.addItem(item("Open logs", #selector(openLogs)))
    menu.addItem(.separator())
    menu.addItem(item("Quit (stops the server)", #selector(quit), key: "q"))
    statusItem.menu = menu
  }

  func item(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
    let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
    i.target = self
    return i
  }

  @objc func openFromMenu() {
    DispatchQueue.global().async {
      let ok = self.ensureServer()
      DispatchQueue.main.async { ok ? self.openGUI() : self.alert("The GUI server didn't start.", "See server-errors.log in ~/Library/Logs/Clod AI.") }
    }
  }

  @objc func openFolder() { NSWorkspace.shared.open(URL(fileURLWithPath: dir)) }
  @objc func openLogs() { NSWorkspace.shared.open(URL(fileURLWithPath: logDir)) }

  @objc func restartServer() {
    DispatchQueue.global().async {
      self.stopServer()
      let ok = self.ensureServer()
      DispatchQueue.main.async { self.notify(ok ? "Server restarted." : "The server didn't start. See server-errors.log.") }
    }
  }

  @objc func quit() {
    stopServer()
    NSApp.terminate(nil)
  }

  // ---- window: Chrome's app mode (no tabs or address bar), else Safari ----
  func openGUI() {
    let chromes = ["com.google.Chrome", "com.microsoft.edgemac", "com.brave.Browser"]
    guard let app = chromes.lazy.compactMap({ NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }).first,
          let bundle = Bundle(url: app), let id = bundle.bundleIdentifier else { return openInSafari() }
    if !NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty, let exe = bundle.executablePath {
      // A running Chrome ignores arguments sent through Launch Services: its own binary hands them over
      let p = Process()
      p.executableURL = URL(fileURLWithPath: exe)
      p.arguments = ["--app=\(guiURL)"]
      p.standardOutput = FileHandle.nullDevice
      p.standardError = FileHandle.nullDevice
      do { try p.run() } catch { openInSafari() }
    } else {
      let cfg = NSWorkspace.OpenConfiguration()
      cfg.arguments = ["--app=\(guiURL)"]
      NSWorkspace.shared.openApplication(at: app, configuration: cfg) { _, err in
        if err != nil { DispatchQueue.main.async { self.openInSafari() } }
      }
    }
  }

  func openInSafari() {
    let url = URL(string: guiURL)!
    if let safari = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Safari") {
      NSWorkspace.shared.open([url], withApplicationAt: safari, configuration: NSWorkspace.OpenConfiguration())
    } else {
      NSWorkspace.shared.open(url)
    }
  }

  // ---- first run ----
  // Node.js, Ollama and Claude Code, by the names shown to the user
  func missingTools() -> [String] {
    var out: [String] = []
    if findTool("node") == nil { out.append("Node.js") }
    if findTool("ollama", extra: ["/Applications/Ollama.app/Contents/Resources/ollama"]) == nil { out.append("Ollama") }
    if findTool("claude") == nil { out.append("Claude Code") }
    return out
  }

  func offerSetup(_ missing: [String]) {
    NSApp.activate(ignoringOtherApps: true)
    let a = NSAlert()
    a.messageText = "Clod AI needs \(missing.joined(separator: ", ")) to run."
    a.informativeText = "Install for me opens a Terminal window that installs what's missing (with Homebrew, and Claude Code's official installer), then offers a starter model. It may ask for your Mac password. Clod AI opens again when it's done."
    a.addButton(withTitle: "Install for me")
    a.addButton(withTitle: "Quit")
    guard a.runModal() == .alertFirstButtonReturn else { return }
    let script = [Bundle.main.resourcePath.map { "\($0)/setup.command" }, "\(dir)/macos/menubar/setup.command"]
      .compactMap { $0 }.first { FileManager.default.fileExists(atPath: $0) }
    guard let path = script,
          let terminal = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Terminal") else { return }
    let done = DispatchSemaphore(value: 0)
    NSWorkspace.shared.open([URL(fileURLWithPath: path)], withApplicationAt: terminal, configuration: NSWorkspace.OpenConfiguration()) { _, _ in done.signal() }
    _ = done.wait(timeout: .now() + 5)
  }

  // ---- GUI server ----
  // 127.0.0.1, not localhost: the server listens on IPv4 only
  func serverUp() -> Bool { fetch("http://127.0.0.1:\(port)/") != nil }

  func ensureServer() -> Bool {
    if serverUp() { return true }
    guard let node = findTool("node") else {
      DispatchQueue.main.async { self.alert("Node.js was not found.", "Install it with Homebrew (brew install node) or from nodejs.org, then try again.") }
      return false
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: node)
    p.arguments = ["server.js"]
    p.currentDirectoryURL = URL(fileURLWithPath: dir)
    var e = env
    e["PATH"] = childPath
    e["GUI_PORT"] = String(port)
    if let r = Bundle.main.resourcePath, dir.hasPrefix(r) { e["CLOD_DATA_DIR"] = dataDir } // packaged app
    p.environment = e
    p.standardOutput = openLog("server.log")
    p.standardError = openLog("server-errors.log")
    do { try p.run() } catch { return false }
    server = p
    for _ in 0..<40 { if serverUp() { return true }; usleep(500_000) }
    return false
  }

  // Stops whatever serves the GUI port (ours, or one started some other way), with its runs
  func stopServer() {
    var pids: [Int32] = []
    if let s = server, s.isRunning { pids.append(s.processIdentifier) }
    if let lsof = findTool("lsof", extra: ["/usr/sbin/lsof"]) {
      pids += run(lsof, ["-nP", "-t", "-iTCP:\(port)", "-sTCP:LISTEN"]).split(separator: "\n").compactMap { Int32($0) }
    }
    for pid in Set(pids) { kill(pid, SIGTERM) }
    server = nil
    for _ in 0..<20 where serverUp() { usleep(250_000) }
    for pid in Set(pids) where kill(pid, 0) == 0 { kill(pid, SIGKILL) }
  }

  // ---- Ollama ----
  // Claude Code needs a context of at least 32K. Ollama reads it from OLLAMA_CONTEXT_LENGTH when it
  // starts, so: start Ollama with it if Ollama isn't running, and restart an Ollama started without
  // it, unless a model is busy (then the menu offers the restart instead).
  func ensureOllama() {
    // also for Ollamas that launchd starts later (Homebrew's service, until the next restart of the Mac)
    run("/bin/launchctl", ["setenv", "OLLAMA_CONTEXT_LENGTH", String(minContext)])
    if fetch("\(ollamaURL)/api/version") == nil { startOllama(); return }
    guard let ctx = runningOllamaContext(), ctx < minContext else { return }
    if loadedModelCount() == 0 { restartOllama() }
    else { DispatchQueue.main.async { self.ollamaItem.isHidden = false } }
  }

  // OLLAMA_CONTEXT_LENGTH of the running `ollama serve`: nil if unknown (another user, or not found), 0 if unset
  func runningOllamaContext() -> Int? {
    guard let pid = ollamaServePID() else { return nil }
    let out = run("/bin/ps", ["-E", "-ww", "-o", "command=", "-p", String(pid)])
    if out.isEmpty { return nil }
    if let r = out.range(of: #"OLLAMA_CONTEXT_LENGTH=(\d+)"#, options: .regularExpression) {
      return Int(out[r].split(separator: "=")[1]) ?? 0
    }
    return 0
  }

  func ollamaServePID() -> Int32? {
    run("/usr/bin/pgrep", ["-u", String(getuid()), "-f", "ollama serve"])
      .split(separator: "\n").compactMap { Int32($0) }.first
  }

  func loadedModelCount() -> Int {
    guard let d = fetch("\(ollamaURL)/api/ps"),
          let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
          let models = j["models"] as? [Any] else { return 0 }
    return models.count
  }

  func startOllama() {
    let bins = ["/Applications/Ollama.app/Contents/Resources/ollama"]
    guard let exe = findTool("ollama", extra: bins) else { return } // the GUI explains a missing Ollama
    let p = Process()
    p.executableURL = URL(fileURLWithPath: exe)
    p.arguments = ["serve"]
    var e = env
    e["OLLAMA_CONTEXT_LENGTH"] = String(minContext)
    e["OLLAMA_FLASH_ATTENTION"] = e["OLLAMA_FLASH_ATTENTION"] ?? "1"   // less memory for long contexts
    e["OLLAMA_KV_CACHE_TYPE"] = e["OLLAMA_KV_CACHE_TYPE"] ?? "q8_0"
    p.environment = e
    let log = openLog("ollama.log")
    p.standardOutput = log
    p.standardError = log
    try? p.run()
    ollama = p
    for _ in 0..<30 where fetch("\(ollamaURL)/api/version") == nil { usleep(500_000) }
  }

  func restartOllama() {
    // Homebrew's service: launchd restarts it, now with the context set above
    let brew = "gui/\(getuid())/sh.brew.ollama"
    if !run("/bin/launchctl", ["print", brew]).isEmpty {
      run("/bin/launchctl", ["kickstart", "-k", brew])
      for _ in 0..<30 where fetch("\(ollamaURL)/api/version") == nil { usleep(500_000) }
      return
    }
    // The Ollama app restarts its own server; anything else is replaced by ours
    if let pid = ollamaServePID() { kill(pid, SIGTERM) }
    for _ in 0..<20 where fetch("\(ollamaURL)/api/version") != nil { usleep(250_000) }
    if fetch("\(ollamaURL)/api/version") == nil { startOllama() }
  }

  @objc func restartOllamaFromMenu() {
    DispatchQueue.global().async {
      self.restartOllama()
      let ok = (self.runningOllamaContext() ?? self.minContextIfOurs()) >= minContext
      DispatchQueue.main.async {
        self.ollamaItem.isHidden = ok
        self.notify(ok ? "Ollama restarted with a 32K context." : "Ollama is still running with a short context. Quit the Ollama app, then try again.")
      }
    }
  }

  func minContextIfOurs() -> Int { (ollama?.isRunning ?? false) ? minContext : 0 }

  // ---- start at login: a LaunchAgent that runs this app with --background ----
  @objc func toggleLogin() {
    let fm = FileManager.default
    if fm.fileExists(atPath: agentPlist) {
      try? fm.removeItem(atPath: agentPlist)
    } else if let exe = Bundle.main.executablePath {
      let plist: [String: Any] = [
        "Label": agentLabel,
        "ProgramArguments": [exe, "--background"],
        "RunAtLoad": true,
        "ProcessType": "Interactive",
      ]
      try? fm.createDirectory(atPath: "\(home)/Library/LaunchAgents", withIntermediateDirectories: true)
      (plist as NSDictionary).write(toFile: agentPlist, atomically: true)
    }
    loginItem.state = fm.fileExists(atPath: agentPlist) ? .on : .off
  }

  // ---- helpers ----
  func openLog(_ name: String) -> FileHandle {
    let path = "\(logDir)/\(name)"
    FileManager.default.createFile(atPath: path, contents: nil)
    return FileHandle(forWritingAtPath: path) ?? FileHandle.nullDevice
  }

  func alert(_ title: String, _ text: String) {
    NSApp.activate(ignoringOtherApps: true)
    let a = NSAlert()
    a.messageText = title
    a.informativeText = text
    a.runModal()
  }

  // A short message under the menu bar icon, like the tray's balloon tips
  func notify(_ text: String) {
    guard let button = statusItem.button else { return }
    let pop = NSPopover()
    let label = NSTextField(labelWithString: text)
    label.frame = NSRect(x: 12, y: 10, width: 260, height: 36)
    label.lineBreakMode = .byWordWrapping
    label.maximumNumberOfLines = 2
    let vc = NSViewController()
    vc.view = NSView(frame: NSRect(x: 0, y: 0, width: 284, height: 56))
    vc.view.addSubview(label)
    pop.contentViewController = vc
    pop.behavior = .transient
    pop.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { pop.close() }
  }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory) // menu bar only, no Dock icon
app.run()
