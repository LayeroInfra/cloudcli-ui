import AppKit
import CryptoKit
import WebKit

/// A plain browser window inside Companion: external links, `window.open`
/// popups and "Open in a new window" from the Browser panel all land here, so
/// nothing leaves the app for Safari or Chrome.
final class BrowserWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, NSTextFieldDelegate {
  /// Strong references; a window drops out when it closes.
  private static var open: Set<BrowserWindow> = []
  private static let previewPorts: Set<Int> = [5174, 8080, 15173]
  private static var inspectorEnabled = false
  private static let inspectableViews = NSHashTable<WKWebView>.weakObjects()

  static func isLocalPreview(_ url: URL) -> Bool {
    url.scheme?.lowercased() == "http" &&
      ["localhost", "127.0.0.1"].contains(url.host?.lowercased() ?? "") &&
      url.port.map(previewPorts.contains) == true && url.user == nil && url.password == nil
  }

  static func trackInspector(_ view: WKWebView) {
    inspectableViews.add(view)
    if #available(macOS 13.3, *) { view.isInspectable = inspectorEnabled }
  }

  @available(macOS 13.3, *)
  static func addInspectorToggle(to menu: NSMenu) {
    let item = NSMenuItem(title: "Веб-инспектор для окон браузера", action: #selector(InspectorMenuTarget.toggleInspector(_:)), keyEquivalent: "")
    item.target = inspectorMenuTarget
    menu.addItem(item)
  }

  /// Previews and browser windows share one persistent store, so a stuck
  /// sign-in or demo flag survives restarts; this clears it for localhost only.
  static func addPreviewDataReset(to menu: NSMenu) {
    let item = NSMenuItem(title: "Сбросить данные localhost-превью", action: #selector(InspectorMenuTarget.resetPreviewData(_:)), keyEquivalent: "")
    item.target = inspectorMenuTarget
    menu.addItem(item)
  }

  private static let inspectorMenuTarget = InspectorMenuTarget()

  private final class InspectorMenuTarget: NSObject {
    @objc func toggleInspector(_ item: NSMenuItem) {
      guard #available(macOS 13.3, *) else { return }
      inspectorEnabled.toggle()
      item.state = inspectorEnabled ? .on : .off
      for view in inspectableViews.allObjects { view.isInspectable = inspectorEnabled }
    }

    @objc func resetPreviewData(_ item: NSMenuItem) {
      let store = WKWebsiteDataStore.default()
      let types = WKWebsiteDataStore.allWebsiteDataTypes()
      store.fetchDataRecords(ofTypes: types) { records in
        let local = records.filter { ["localhost", "127.0.0.1"].contains($0.displayName.lowercased()) }
        store.removeData(ofTypes: types, for: local) {
          for view in inspectableViews.allObjects
          where ["localhost", "127.0.0.1"].contains(view.url?.host?.lowercased() ?? "") {
            view.reload()
          }
        }
      }
    }
  }


  /// Sign-ins survive restarts: unlike the workspace page, this store persists.
  private static func freshConfiguration() -> WKWebViewConfiguration {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    config.preferences.isElementFullscreenEnabled = true
    return config
  }

  let webView: WKWebView
  private let window: NSWindow
  private let address = NSTextField()
  private let back = NSButton()
  private let forward = NSButton()
  private let reload = NSButton()
  private var observations: [NSKeyValueObservation] = []

  /// Opens `url` in a new window.
  @discardableResult
  static func open(_ url: URL) -> BrowserWindow {
    let browser = BrowserWindow(configuration: freshConfiguration(), frame: nil)
    browser.webView.load(URLRequest(url: url))
    browser.show()
    return browser
  }

  // Each stage window gets an isolated login. Neither the
  // production auth script nor its cookies are present in this configuration.
  private var workspaceToken: String?
  private var expectedStageKey: String?
  private static let stageOrigin = URL(string: "https://127.0.0.1:19443/")!

  static func openStage(for session: String, workspaceToken: String) {
    let config = WKWebViewConfiguration()
    let stageStore = WKWebsiteDataStore.nonPersistent()
    config.websiteDataStore = stageStore
    let browser = BrowserWindow(configuration: config, frame: nil)
    browser.workspaceToken = workspaceToken
    browser.expectedStageKey = SHA256.hash(data: Data(session.utf8)).map { String(format: "%02x", $0) }.joined()
    browser.show()
    let cookie = HTTPCookie(properties: [.name: "workspace_stage", .value: "1",
      .domain: "127.0.0.1", .path: "/", .secure: "TRUE"])!
    stageStore.httpCookieStore.setCookie(cookie) {
      browser.webView.load(URLRequest(url: stageOrigin.appendingPathComponent("health"),
        cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
    }
  }

  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    guard let expected = expectedStageKey else { return }
    expectedStageKey = nil
    view.evaluateJavaScript("document.body.innerText") { [weak self] value, _ in
      guard let self else { return }
      if let text = value as? String, let data = text.data(using: .utf8),
         let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
         let stage = body["stage"] as? [String: Any], stage["sessionKey"] as? String == expected {
        guard let credential = self.workspaceToken, let sha = stage["sha"] as? String else { return }
        self.workspaceToken = nil
        DispatchQueue.global(qos: .userInitiated).async {
          let grant = Self.stageGrant(key: expected, workspaceToken: credential)
          DispatchQueue.main.async {
            guard Self.open.contains(self) else { return }
            guard let grant, grant.sha == sha else {
              self.showStageMessage("Не удалось подтвердить владельца стенда. Проверьте, что стенд собран из вашей сессии.")
              return
            }
            view.callAsyncJavaScript("""
              if (location.origin !== 'https://127.0.0.1:19443' || location.pathname !== '/health' ||
                  JSON.parse(document.body.innerText).stage.sessionKey !== key) return false;
              localStorage.setItem('workspace-stage-auth-token', token);
              return true;
              """, arguments: ["token": grant.token, "key": expected], in: nil, in: .defaultClient) { result in
              if case .success(let ok) = result, ok as? Bool == true {
                view.load(URLRequest(url: Self.stageOrigin))
              } else {
                self.showStageMessage("Не удалось открыть авторизованное окно стенда.")
              }
            }
          }
        }
      } else {
        self.showStageMessage("Для этой сессии нет запущенного стенда. После сборки стенда из этой сессии откройте его снова.")
      }
    }
  }

  private struct StageGrant: Decodable {
    let token: String
    let sha: String
  }

  private static func stageGrant(key: String, workspaceToken: String) -> StageGrant? {
    let ssh = Process(), input = Pipe(), output = Pipe()
    let home = FileManager.default.homeDirectoryForCurrentUser
    ssh.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
    ssh.arguments = ["-F", home.appendingPathComponent(".config/layero-workspace/ssh/config").path,
                     "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "ClearAllForwardings=yes",
                     "layero-workspace", "timeout 18 ~/.local/bin/workspace-stage-session"]
    ssh.standardInput = input
    ssh.standardOutput = output
    ssh.standardError = FileHandle.nullDevice
    do {
      let data = try JSONEncoder().encode(["sessionKey": key, "workspaceToken": workspaceToken])
      try ssh.run()
      try input.fileHandleForWriting.write(contentsOf: data)
      try input.fileHandleForWriting.close()
      let reply = output.fileHandleForReading.readDataToEndOfFile()
      ssh.waitUntilExit()
      guard ssh.terminationStatus == 0 else { return nil }
      return try JSONDecoder().decode(StageGrant.self, from: reply)
    } catch { return nil }
  }

  private func showStageMessage(_ text: String) {
    expectedStageKey = nil
    webView.loadHTMLString("<meta charset=utf-8><p style='font:16px system-ui;padding:24px'>\(text)</p>", baseURL: nil)
  }

  func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if expectedStageKey != nil { showStageMessage("Не удалось подключиться к стенду. Проверьте соединение Workspace.") }
  }

  /// A window for WebKit to load a popup into (see WebPageHost.createWebViewWith).
  static func openPopup(configuration: WKWebViewConfiguration, features: WKWindowFeatures) -> BrowserWindow {
    var frame: NSRect?
    if let width = features.width?.doubleValue, let height = features.height?.doubleValue {
      frame = NSRect(x: features.x?.doubleValue ?? 0, y: features.y?.doubleValue ?? 0, width: width, height: height)
    }
    let browser = BrowserWindow(configuration: configuration, frame: frame)
    browser.show()
    return browser
  }

  private init(configuration: WKWebViewConfiguration, frame: NSRect?) {
    webView = WKWebView(frame: .zero, configuration: configuration)
    window = NSWindow(
      contentRect: frame ?? NSRect(x: 0, y: 0, width: 1100, height: 760),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false
    )
    super.init()
    Self.trackInspector(webView)
    webView.allowsBackForwardNavigationGestures = true
    webView.navigationDelegate = self
    webView.uiDelegate = WebPageHost.shared
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.title = "Layero Workspace"
    window.contentView = makeContent()
    if frame == nil { window.center() }
    observe()
  }

  private func show() {
    Self.open.insert(self)
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  private func makeContent() -> NSView {
    for (button, symbol, label, action) in [
      (back, "chevron.left", "Назад", #selector(goBack)),
      (forward, "chevron.right", "Вперёд", #selector(goForward)),
      (reload, "arrow.clockwise", "Обновить", #selector(reloadPage)),
    ] {
      button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
      button.bezelStyle = .texturedRounded
      button.toolTip = label
      button.target = self
      button.action = action
    }
    address.placeholderString = "Адрес"
    address.delegate = self
    address.target = self
    address.action = #selector(go)
    address.lineBreakMode = .byTruncatingTail
    address.cell?.usesSingleLineMode = true

    let bar = NSStackView(views: [back, forward, reload, address])
    bar.orientation = .horizontal
    bar.spacing = 6
    bar.edgeInsets = NSEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)
    address.setContentHuggingPriority(.defaultLow, for: .horizontal)

    let content = NSStackView(views: [bar, webView])
    content.orientation = .vertical
    content.spacing = 0
    content.alignment = .leading
    content.distribution = .fill
    bar.setContentHuggingPriority(.required, for: .vertical)
    webView.setContentHuggingPriority(.defaultLow, for: .vertical)
    for view in [bar, webView] {
      view.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
    }
    return content
  }

  private func observe() {
    observations = [
      webView.observe(\.title) { [weak self] view, _ in
        guard let self else { return }
        self.window.title = view.title?.isEmpty == false ? view.title! : (view.url?.host ?? "Layero Workspace")
      },
      webView.observe(\.url) { [weak self] view, _ in
        guard let self, self.window.firstResponder !== self.address.currentEditor() else { return }
        self.address.stringValue = view.url?.absoluteString ?? ""
      },
      webView.observe(\.canGoBack) { [weak self] view, _ in self?.back.isEnabled = view.canGoBack },
      webView.observe(\.canGoForward) { [weak self] view, _ in self?.forward.isEnabled = view.canGoForward },
    ]
    back.isEnabled = false
    forward.isEnabled = false
  }

  @objc private func goBack() { webView.goBack() }
  @objc private func goForward() { webView.goForward() }
  @objc private func reloadPage() { webView.reload() }

  /// Typed addresses: a bare `localhost:5174` is http (the preview tunnel),
  /// anything else without a scheme is https.
  @objc private func go() {
    let text = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return }
    let withScheme: String
    if text.contains("://") {
      withScheme = text
    } else if text.range(of: #"^(localhost|127\.0\.0\.1)(:|/|$)"#, options: [.regularExpression, .caseInsensitive]) != nil {
      withScheme = "http://" + text
    } else {
      withScheme = "https://" + text
    }
    guard let url = URL(string: withScheme), ["http", "https"].contains(url.scheme?.lowercased()) else {
      NSSound.beep()
      return
    }
    webView.load(URLRequest(url: url))
    window.makeFirstResponder(webView)
  }

  // MARK: WKNavigationDelegate

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if navigationAction.shouldPerformDownload {
      decisionHandler(.download)
      return
    }
    let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
    if ["http", "https", "about", "blob", "data", "file"].contains(scheme) {
      decisionHandler(.allow)
      return
    }
    decisionHandler(.cancel)
    // mailto:, tel: and app links have nothing to render here.
    if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url {
      NSWorkspace.shared.open(url)
    }
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    decisionHandler(WebPageHost.shouldDownload(navigationResponse) ? .download : .allow)
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = Downloads.shared
  }

  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    download.delegate = Downloads.shared
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webView.reload()
  }

  // MARK: NSWindowDelegate

  func windowWillClose(_ notification: Notification) {
    observations.removeAll()
    webView.stopLoading()
    Self.open.remove(self)
  }
}
