import XCTest
// Long-lived driver: reads steps from cmd.txt on the Mac, writes the answer to out.txt.
final class Driver: XCTestCase {
  let dir = "__DIR__"
  let app = XCUIApplication(bundleIdentifier: "com.umrahconnects.mobile")
  var log = ""
  func say(_ s: String) { log += s + "\n" }
  struct N { let t: XCUIElement.ElementType; let l: String; let v: String; let f: CGRect; let en: Bool }
  func flat() -> [N] {
    guard let root = try? app.snapshot() else { return [] }
    var out: [N] = []
    func walk(_ s: XCUIElementSnapshot, _ kb: Bool) {
      let k = kb || s.elementType == .keyboard
      if !k {
        let v = (s.value as? String) ?? ""
        if (!s.label.isEmpty || s.elementType == .textField || s.elementType == .textView || s.elementType == .secureTextField), s.frame.width > 0, s.elementType != .application, s.elementType != .window {
          out.append(N(t: s.elementType, l: s.label, v: v, f: s.frame, en: s.isEnabled)) }
      } else if s.elementType == .keyboard { out.append(N(t: .keyboard, l: "<keyboard>", v: "", f: s.frame, en: true)) }
      for c in s.children { walk(c, k) }
    }
    walk(root, false); return out
  }
  func isField(_ n: N) -> Bool { [.textField, .textView, .secureTextField].contains(n.t) }
  func leafy(_ ns: [N]) -> [N] {
    let screen = app.frame
    var out: [N] = []
    for n in ns where n.f.intersects(screen) {
      if n.t == .other, n.f.height > screen.height * 0.6 { continue }
      if let last = out.last, last.l == n.l, !isField(n) { continue }
      out.append(n)
    }
    return out
  }
  /// Top of the keyboard including its suggestion bar, which is a separate element.
  func kbTop(_ ns: [N]) -> CGFloat? {
    guard let k = ns.first(where: { $0.t == .keyboard })?.f else { return nil }
    return min(k.minY, ns.first { $0.l == "Typing Predictions" }?.f.minY ?? k.minY)
  }
  func find(_ text: String, contains: Bool, n: Int = 0, tries: Int = 8, fields: Bool? = nil) -> N? {
    let lo = text.lowercased()
    for _ in 0..<tries {
      let hits = flat().filter { x in
        if let f = fields, f != isField(x) { return false }
        let l = x.l.lowercased(), v = x.v.lowercased()
        return contains ? (l.contains(lo) || v.contains(lo)) : (l == lo) }
      let kt = kbTop(flat()) ?? app.frame.maxY
      // smallest first inside equal labels keeps the control, not its container
      let vis = hits.filter { $0.f.midY > 0 && $0.f.midY + 8 < kt }
      let list = vis
      if list.count > n { return list[n] }
      Thread.sleep(forTimeInterval: 0.8)
    }
    return nil
  }
  func tap(_ p: CGPoint) {
    app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: p.x, dy: p.y)).tap(); Thread.sleep(forTimeInterval: 1)
  }
  func drag(_ a: CGPoint, _ b: CGPoint) {
    let o = app.coordinate(withNormalizedOffset: .zero)
    o.withOffset(CGVector(dx: a.x, dy: a.y)).press(forDuration: 0.05, thenDragTo: o.withOffset(CGVector(dx: b.x, dy: b.y))); Thread.sleep(forTimeInterval: 0.8)
  }
  /// A controlled React Native input can lose letters typed faster than a debug build renders.
  func typeSlow(_ v: String) { for c in v { app.typeText(String(c)) } }
  func dump() {
    for n in leafy(flat()) where !n.l.contains("scroll bar") && n.l != "Toolbar" {
      let k = isField(n) ? "<input \(n.l)=\(n.v)>" : (n.t == .button ? "[\(n.l)]" : n.l) + ((n.v.isEmpty || n.v == n.l) ? "" : " =\(n.v)")
      say("  \(k)\(n.en ? "" : " (disabled)")  @\(Int(n.f.midX)),\(Int(n.f.midY)) h\(Int(n.f.height))")
    }
  }
  func shot(_ name: String) {
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir + "/shots/ios-\(name).png")); say("shot ios-\(name).png")
  }
  /// Bottom of what is pinned at the top: a sheet's header and its error, or the status bar.
  func topEdge() -> CGFloat {
    let ns = flat(); guard let c = ns.first(where: { $0.l == "Close" && $0.f.minY < 130 }) else { return 70 }
    let head = c.f.maxY + 14
    let err = ns.first { $0.t == .staticText && $0.f.minY > head && $0.f.minY < head + 20 && $0.f.height >= 40 }
    return err?.f.maxY ?? head
  }
  /// Scrolls until the text is inside the visible band.
  func reach(_ text: String, contains: Bool, fields: Bool? = nil) -> N? {
    let h = app.frame.height, w = app.frame.width
    let header = ["Close", "Save"].contains(text)
    for i in 0..<12 {
      let any = flat().first { x in (fields == nil || fields == isField(x)) && (contains ? x.l.lowercased().contains(text.lowercased()) : x.l.lowercased() == text.lowercased()) }
      let top = header ? 0 : topEdge()
      if let n = find(text, contains: contains, tries: i == 0 ? 3 : 1, fields: fields), n.f.minY >= top - 2 || n.f.midY > 230 || (n.t == .button && n.f.minY < 100) { return n }
      let kb = kbTop(flat()) ?? h
      let up = any.map { $0.f.midY > 230 } ?? true
      drag(CGPoint(x: w * 0.93, y: up ? kb * 0.8 : kb * 0.35), CGPoint(x: w * 0.93, y: up ? kb * 0.45 : kb * 0.85))
    }
    return nil
  }
  /// The names apps/mobile/e2e/player/ios.mjs reads. Everything else is "other".
  func typeName(_ t: XCUIElement.ElementType) -> String {
    switch t {
    case .textField: return "textField"
    case .secureTextField: return "secureTextField"
    case .textView: return "textView"
    case .keyboard: return "keyboard"
    default: return "other"
    }
  }
  /// Every element as one JSON object per line, back to front, each parent before its children, with its test id.
  /// Alerts that iOS itself shows belong to another process, so they come last.
  func tree() {
    var lines: [String] = []
    func walk(_ s: XCUIElementSnapshot, _ depth: Int) {
      let f = s.frame
      if f.origin.x.isFinite, f.origin.y.isFinite, f.width.isFinite, f.height.isFinite {
        let n: [String: Any] = ["id": s.identifier, "label": s.label, "value": (s.value as? String) ?? "", "type": typeName(s.elementType),
          "x": Double(f.minX), "y": Double(f.minY), "w": Double(f.width), "h": Double(f.height), "depth": depth]
        if let d = try? JSONSerialization.data(withJSONObject: n), let line = String(data: d, encoding: .utf8) { lines.append(line) }
      }
      if s.elementType != .keyboard { for c in s.children { walk(c, depth + 1) } }
    }
    // iOS offers to save a password some seconds after signing in, over whatever is on the screen by then.
    for _ in 0..<5 {
      lines = []
      if let root = try? app.snapshot() { walk(root, 0) }
      guard lines.contains(where: { $0.contains("Save Password?") }) else { break }
      let no = app.buttons["Not Now"].firstMatch
      if no.exists { no.tap() }
      Thread.sleep(forTimeInterval: 1)
    }
    let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
    if alert.exists, let root = try? alert.snapshot() { walk(root, 0) }
    lines.forEach { say($0) }
  }
  func step(_ st: String) -> Bool {
    let i = st.firstIndex(of: ":"); let op = i.map { String(st[..<$0]) } ?? st; let arg = i.map { String(st[st.index(after: $0)...]) } ?? ""
    func miss() -> Bool { say("FAIL \(st)"); dump(); shot("fail-\(Int(Date().timeIntervalSince1970))"); return false }
    // Before the window size is read: the flows close the app first, and asking a closed app for its frame ends the test.
    if op == "launch" { app.launch(); Thread.sleep(forTimeInterval: 5); return true }
    // After "simctl launch". XCUITest's own launch ends the test when a busy Mac needs more than a minute.
    if op == "launched" { if app.wait(for: .runningForeground, timeout: 150) { return true }; say("FAIL the app did not open"); return false }
    if op == "shot" { shot(arg); return true }
    let w = app.frame.width, h = app.frame.height
    switch op {
    case "tap": guard let n = reach(arg, contains: false, fields: false) else { return miss() }; tap(CGPoint(x: n.f.midX, y: n.f.midY))
    case "tapc": guard let n = reach(arg, contains: true, fields: false) else { return miss() }; tap(CGPoint(x: n.f.midX, y: n.f.midY))
    case "tapn": let p = arg.split(separator: ":", maxSplits: 1).map(String.init); guard let n = find(p[1], contains: false, n: Int(p[0])!) else { return miss() }; tap(CGPoint(x: n.f.midX, y: n.f.midY))
    case "at": let p = arg.split(separator: ",").map { Double($0)! }; tap(CGPoint(x: p[0], y: p[1]))
    case "fill":
      let e = arg.firstIndex(of: "=")!; let lab = String(arg[..<e]); let val = String(arg[arg.index(after: e)...])
      let exact = flat().contains { isField($0) && $0.l.lowercased() == lab.lowercased() }
      guard let n = reach(lab, contains: !exact, fields: true) else { return miss() }
      tap(CGPoint(x: n.f.maxX - 12, y: n.t == .textView ? n.f.maxY - 10 : n.f.midY))
      guard app.keyboards.firstMatch.waitForExistence(timeout: 8) else { say("no keyboard"); return miss() }
      let cur = find(n.l, contains: false, tries: 1, fields: true)?.v ?? n.v
      if !cur.isEmpty && cur.count < 400 { app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: cur.count + 1)) }
      typeSlow(val)
      Thread.sleep(forTimeInterval: 1)
      if let f = flat().first(where: { isField($0) && $0.l == n.l }), let kt = kbTop(flat()), f.f.minY + 20 > kt { say("KEYBOARD COVERS \(lab)") }
    case "type": typeSlow(arg); Thread.sleep(forTimeInterval: 0.6)
    case "typeret": app.typeText(arg + "\n"); Thread.sleep(forTimeInterval: 1)
    case "ret": app.typeText("\n"); Thread.sleep(forTimeInterval: 1)
    case "hide": if app.keyboards.firstMatch.exists { drag(CGPoint(x: w * 0.95, y: h * 0.35), CGPoint(x: w * 0.95, y: h * 0.98)) }
    case "down": drag(CGPoint(x: w * 0.93, y: h * 0.72), CGPoint(x: w * 0.93, y: h * 0.28))
    case "up": drag(CGPoint(x: w * 0.93, y: h * 0.3), CGPoint(x: w * 0.93, y: h * 0.75))
    case "back": drag(CGPoint(x: 2, y: h * 0.5), CGPoint(x: w * 0.8, y: h * 0.5))
    case "wait": Thread.sleep(forTimeInterval: Double(arg) ?? 1)
    case "see": if find(arg, contains: true) == nil { return miss() }; say("ok  see \(arg)")
    case "no": say(find(arg, contains: true, tries: 1) == nil ? "ok  absent \(arg)" : "FAIL present \(arg)")
    case "tree": tree()
    case "size": say("size \(Int(w)) \(Int(h))")
    case "erase": app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: Int(arg) ?? 1))
    case "swipe":
      // Held at the end, so the list stops where the finger does.
      let p = arg.split(separator: ",").map { Double($0)! }, o = app.coordinate(withNormalizedOffset: .zero)
      o.withOffset(CGVector(dx: p[0], dy: p[1])).press(forDuration: 0.05, thenDragTo: o.withOffset(CGVector(dx: p[2], dy: p[3])), withVelocity: .default, thenHoldForDuration: 0.2)
    case "dump": say("--"); dump()
    case "open": XCUIDevice.shared.system.open(URL(string: arg)!); Thread.sleep(forTimeInterval: 3)
    case "land": XCUIDevice.shared.orientation = .landscapeLeft; Thread.sleep(forTimeInterval: 2)
    case "port": XCUIDevice.shared.orientation = .portrait; Thread.sleep(forTimeInterval: 2)
    default: say("unknown \(st)"); return false
    }
    return true
  }
  /// Whether a step or a command has started the app, so that an app that is not running has closed by itself.
  var started = false
  /// Only "launch" starts a closed app again, or a crash would look like a fresh start.
  func closed() -> Bool {
    guard started, app.state == .notRunning else { return false }
    say("FAIL the app closed by itself. \"launch\" starts it again; crash reports are in ~/Library/Logs/DiagnosticReports"); return true
  }
  func run(_ steps: [String]) {
    for (i, st) in steps.enumerated() {
      if !st.hasPrefix("launch") && !st.hasPrefix("shot:") {
        if closed() { return }
        // Not between steps: "open" may have brought another app to the front on purpose.
        if i == 0 && app.state != .runningForeground { app.activate() }
      }
      let done = step(st)
      if st.hasPrefix("launch") || app.state == .runningForeground { started = true }
      if !done || closed() { return }
    }
  }
  /// XCUITest waits up to 60 s for the app to be idle before each key; a spinner or cursor keeps a debug build busy.
  static func skipIdleWait() {
    guard let c = NSClassFromString("XCUIApplicationProcess") as? NSObject.Type else { return }
    for name in ["waitForQuiescenceIncludingAnimationsIdle:", "waitForQuiescenceIncludingAnimationsIdle:isPreEvent:"] {
      guard let m = class_getInstanceMethod(c, NSSelectorFromString(name)) else { continue }
      let b1: @convention(block) (NSObject, Bool) -> Void = { _, _ in }
      let b2: @convention(block) (NSObject, Bool, Bool) -> Void = { _, _, _ in }
      method_setImplementation(m, name.hasSuffix("Event:") ? imp_implementationWithBlock(b2) : imp_implementationWithBlock(b1))
    }
  }
  func testServe() {
    Driver.skipIdleWait()
    continueAfterFailure = true
    let cmd = dir + "/iosdrv/cmd.txt", out = dir + "/iosdrv/out.txt"
    try? "ready".write(toFile: dir + "/iosdrv/ready", atomically: true, encoding: .utf8)
    var idle = 0.0
    while idle < 3600 {
      guard let c = try? String(contentsOfFile: cmd, encoding: .utf8) else { Thread.sleep(forTimeInterval: 0.3); idle += 0.3; continue }
      try? FileManager.default.removeItem(atPath: cmd); idle = 0; log = ""
      if c.hasPrefix("quit") { try? "bye".write(toFile: out, atomically: true, encoding: .utf8); return }
      run(c.components(separatedBy: "\n").filter { !$0.isEmpty })
      try? log.write(toFile: out, atomically: true, encoding: .utf8)
    }
  }
}
