import WebKit
import AppKit

let app = NSApplication.shared
let host = UUID().uuidString
let storageKey = "workspace.modes.\(host)/owner"
let url = URL(string: "https://127.0.0.1:19443/")!
final class Probe: NSObject, WKNavigationDelegate {
  var view: WKWebView!
  var step = 0
  func load(_ owner: String) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let modes = WorkspaceModes(identity: WorkspaceIdentity(workspaceHost: host, owner: owner))
    modes.install(in: config.userContentController)
    view = WKWebView(frame: .zero, configuration: config)
    modes.webView = view
    view.navigationDelegate = self
    view.loadHTMLString("<html><body></body></html>", baseURL: url)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    let script = step == 0 ? """
      localStorage.setItem('permissionMode-last-claude','bypassPermissions');
      localStorage.setItem('permissionMode-session','plan');
      localStorage.setItem('auth-token','fixture');
      """ : ""
    view.evaluateJavaScript(script + "JSON.stringify(Object.fromEntries(Object.entries(localStorage)))") { result, error in
      precondition(error == nil)
      let values = try! JSONDecoder().decode([String:String].self, from: Data((result as! String).utf8))
      if self.step == 1 {
        precondition(values == ["permissionMode-last-claude":"bypassPermissions", "permissionMode-session":"plan"])
      }
      if self.step == 2 {
        precondition(values.isEmpty)
        UserDefaults.standard.removeObject(forKey: storageKey)
        print("WebKit permission persistence and owner isolation passed")
        exit(0)
      }
      self.step += 1
      self.load(self.step == 1 ? "owner" : "another")
    }
  }
}
let probe = Probe()
probe.load("owner")
DispatchQueue.main.asyncAfter(deadline: .now()+15) { exit(1) }
app.run()
