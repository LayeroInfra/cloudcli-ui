import AppKit
import WebKit

final class WorkspacePage: NSObject, WKNavigationDelegate {
  let webView: WKWebView
  let contentView: WorkspaceContentView
  private let preview: WorkspacePreview
  let dragRegions = WorkspaceDragRegions()
  private let url: URL
  let origin: String
  private var completion: ((Bool) -> Void)?

  private let modes: WorkspaceModes?
  private let routeKey: String?
  private var routeObservation: NSKeyValueObservation?

  init(token: String, identity: WorkspaceIdentity?, completion: @escaping (Bool) -> Void) {
    self.completion = completion
    let origin = identity?.origin ?? "https://127.0.0.1:19443"
    self.origin = origin
    url = URL(string: origin + "/")!
    modes = identity.map(WorkspaceModes.init)
    routeKey = identity.map { "workspace.last-session.\($0.workspaceHost)/\($0.owner)" }
    preview = WorkspacePreview(origin: url)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    // A URL a workspace program asks to open (`$BROWSER`, login flows) arrives
    // over the shell socket, not from a click; without this WebKit drops it.
    config.preferences.javaScriptCanOpenWindowsAutomatically = true
    let encodedToken = String(decoding: try! JSONEncoder().encode(token), as: UTF8.self)
    config.userContentController.addUserScript(WKUserScript(
      source: """
        if (location.origin === '\(origin)') {
          localStorage.setItem('auth-token', \(encodedToken));
          try {
            const panels = JSON.parse(localStorage.getItem('workspace-panels-open') || '{}');
            panels.browser = false;
            localStorage.setItem('workspace-panels-open', JSON.stringify(panels));
          } catch {}
        }
        """,
      injectionTime: .atDocumentStart,
      forMainFrameOnly: true
    ))
    config.userContentController.add(dragRegions, contentWorld: .defaultClient, name: "workspaceDragRegions")
    config.userContentController.add(preview, contentWorld: .defaultClient, name: "workspacePreviewLayout")
    config.userContentController.addUserScript(Self.windowIntegration(origin))
    modes?.install(in: config.userContentController)
    webView = WKWebView(frame: .zero, configuration: config)
    contentView = WorkspaceContentView(workspace: webView)
    preview.contentView = contentView
    super.init()
    webView.navigationDelegate = self
    webView.uiDelegate = WebPageHost.shared
    modes?.webView = webView
    dragRegions.webView = webView
    routeObservation = webView.observe(\.url, options: [.new]) { [weak self] _, _ in
      guard let self, let key = self.routeKey, let id = self.currentSessionID else { return }
      UserDefaults.standard.set(id, forKey: key)
    }
  }

  var currentSessionID: String? {
    guard let current = webView.url, current.scheme == url.scheme,
          current.host == url.host, current.port == url.port else { return nil }
    let parts = current.pathComponents
    guard parts.count == 3, parts[1] == "session", !parts[2].isEmpty else { return nil }
    return parts[2]
  }

  func load() {
    var destination = url
    if let key = routeKey, let id = UserDefaults.standard.string(forKey: key),
       id.range(of: #"^[A-Za-z0-9_-]{1,160}$"#, options: .regularExpression) != nil {
      destination = url.appendingPathComponent("session").appendingPathComponent(id)
    }
    webView.load(URLRequest(url: destination, timeoutInterval: 35))
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if navigationAction.shouldPerformDownload {
      decisionHandler(.download)
      return
    }
    let destination = navigationAction.request.url
    if destination?.scheme == url.scheme, destination?.host == url.host, destination?.port == url.port {
      decisionHandler(.allow)
      return
    }
    if let frame = navigationAction.targetFrame, !frame.isMainFrame {
      // The preview panel renders loopback pages in a separate web view in this window.
      let source = navigationAction.sourceFrame
      let initiator = source.securityOrigin
      if source.isMainFrame,
         initiator.protocol == url.scheme, initiator.host == url.host, initiator.port == url.port,
         let destination, BrowserWindow.isLocalPreview(destination) {
        decisionHandler(.cancel)
      } else {
        decisionHandler(.allow)
      }
      return
    }
    decisionHandler(.cancel)
    if completion != nil {
      finish(false)
    } else if let destination, ["https", "http"].contains(destination.scheme?.lowercased()) {
      BrowserWindow.open(destination)
    }
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    if completion != nil, navigationResponse.isForMainFrame,
       let response = navigationResponse.response as? HTTPURLResponse,
       !(200..<300).contains(response.statusCode) {
      decisionHandler(.cancel)
      finish(false)
    } else if completion == nil, WebPageHost.shouldDownload(navigationResponse) {
      decisionHandler(.download)
    } else {
      decisionHandler(.allow)
    }
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = Downloads.shared
  }

  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    download.delegate = Downloads.shared
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard completion != nil else { return }
    webView.evaluateJavaScript("Boolean(localStorage.getItem('auth-token'))") { [weak self] value, error in
      self?.finish(error == nil && value as? Bool == true)
    }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    finish(false)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    finish(false)
  }

  private static func windowIntegration(_ origin: String) -> WKUserScript { WKUserScript(
    source: """
      // Popups the workspace opens share this configuration; leave them alone.
      if (location.origin === '\(origin)' && !window.opener) {
      document.documentElement.dataset.workspaceCompanion = '1';
      document.addEventListener('click', event => {
        if (event.isTrusted && event.target.closest?.('[data-device-add]')) window.webkit.messageHandlers.workspaceDragRegions.postMessage('addFolder');
      }, true);
      document.documentElement.setAttribute('autocorrect', 'off');
      document.documentElement.spellcheck = false;
      document.addEventListener('focusin', ({target}) => {
        if (target.matches('textarea,input,[contenteditable]') || target.isContentEditable) {
          target.setAttribute('autocorrect', 'off');
          target.setAttribute('autocapitalize', 'off');
          target.spellcheck = false;
        }
      }, true);
      const style = document.createElement('style');
      style.textContent = `
        .fixed.inset-0.flex.bg-background:has(> .flex.min-w-0.flex-1.flex-col) {
          padding-block-start: \(WorkspaceWindow.topDragInset)px;
        }
      `;
      document.head.append(style);
      \(WorkspaceDragRegions.script)
      \(WorkspacePreview.integration)
      \(WorkspacePage.profileAndStartupScript)
      }
      """,
    injectionTime: .atDocumentEnd,
    forMainFrameOnly: true,
    in: .defaultClient
  ) }

  private static let profileAndStartupScript = """
    (() => {
      const sidebar = '.fixed.inset-0.flex.bg-background > .relative.h-full.flex-shrink-0';
      const newChatSelector = `${sidebar} > .flex.h-full.flex-col > .flex-shrink-0 > button:has(> svg.lucide-square-pen)`;
      let shouldOpenNewChat = sessionStorage.getItem('layero-workspace.initial-route') !== 'opened';
      function stopAutoOpen(event) {
        if (event?.isTrusted === false) return;
        shouldOpenNewChat = false;
        sessionStorage.setItem('layero-workspace.initial-route', 'opened');
        document.removeEventListener('pointerdown', stopAutoOpen, true);
        document.removeEventListener('keydown', stopAutoOpen, true);
      }
      if (shouldOpenNewChat) {
        document.addEventListener('pointerdown', stopAutoOpen, true);
        document.addEventListener('keydown', stopAutoOpen, true);
      }

      function update() {
        if (shouldOpenNewChat) {
          const button = document.querySelector(newChatSelector);
          if (location.pathname !== '/') {
            stopAutoOpen();
          } else if (button) {
            stopAutoOpen();
            button.click();
          }
        }

        const source = document.querySelector(`${sidebar} [role="dialog"] a[href="https://github.com/LayeroInfra/cloudcli-ui"]`);
        if (source && !source.parentElement.querySelector('[data-workspace-switch]')) {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.workspaceSwitch = '';
          button.className = source.className;
          button.textContent = 'Сменить пространство';
          button.addEventListener('click', () => window.webkit.messageHandlers.workspaceDragRegions.postMessage('switch'));
          source.before(button);
        }
      }

      const observer = new MutationObserver(records => {
        if (records.some(record => record.addedNodes.length)) update();
      });
      observer.observe(document.body, { subtree: true, childList: true });
      update();
    })();
    """

  private func finish(_ loaded: Bool) {
    guard let completion else { return }
    self.completion = nil
    let scripts = webView.configuration.userContentController
    scripts.removeAllUserScripts()
    scripts.removeScriptMessageHandler(forName: "workspaceMode")
    modes?.install(in: scripts)
    scripts.addUserScript(Self.windowIntegration(origin))
    completion(loaded)
  }
}
