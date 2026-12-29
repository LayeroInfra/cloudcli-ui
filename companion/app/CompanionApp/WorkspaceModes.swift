import WebKit

/// Persist only explicit permission preferences. Tokens, drafts and preview
/// storage stay outside UserDefaults. The host and login scope every key.
final class WorkspaceModes: NSObject, WKScriptMessageHandler {
  weak var webView: WKWebView?
  private let key: String
  private let gateway: URL
  private let allowed = ["default", "acceptEdits", "auto", "bypassPermissions", "plan"]

  init(identity: WorkspaceIdentity) {
    gateway = URL(string: identity.origin)!
    key = "workspace.modes.\(identity.workspaceHost)/\(identity.owner)"
  }

  func install(in controller: WKUserContentController) {
    let saved = UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:]
    let json = String(decoding: try! JSONEncoder().encode(saved), as: UTF8.self)
    controller.add(self, name: "workspaceMode")
    controller.addUserScript(WKUserScript(source: """
      (() => {
        if (location.origin !== '\(gateway.absoluteString)' || window.opener) return;
        for (const [k,v] of Object.entries(\(json))) {
          if (localStorage.getItem(k) === null) localStorage.setItem(k,v);
        }
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k,v) {
          write.call(this,k,v);
          if (this === localStorage && typeof k === 'string' && k.startsWith('permissionMode-')) {
            window.webkit.messageHandlers.workspaceMode.postMessage([k,v]);
          }
        };
      })();
      """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    let origin = message.frameInfo.securityOrigin
    guard message.webView === webView, message.frameInfo.isMainFrame,
          origin.protocol == "https", origin.host == gateway.host, origin.port == gateway.port,
          let pair = message.body as? [String], pair.count == 2, allowed.contains(pair[1]),
          pair[0].range(of: #"^permissionMode-[a-zA-Z0-9._:-]{1,180}$"#, options: .regularExpression) != nil
    else { return }
    var saved = UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:]
    saved[pair[0]] = pair[1]
    UserDefaults.standard.set(saved, forKey: key)
  }
}
