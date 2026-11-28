import AppKit

/// Only stable, explicitly named Companion assets from our repository can be offered.
struct CompanionRelease: Decodable {
  struct Asset: Decodable { let name: String }
  let tag_name: String
  let draft: Bool
  let prerelease: Bool
  let assets: [Asset]

  static func components(_ text: String) -> [Int]? {
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3, parts.allSatisfy({
      !$0.isEmpty && ($0 == "0" || $0.first != "0") && $0.utf8.allSatisfy { (48...57).contains($0) } && Int($0) != nil
    }) else { return nil }
    return parts.compactMap { Int($0) }
  }

  static func newest(in releases: [Self], after current: String) -> (version: String, url: URL)? {
    guard var best = components(current) else { return nil }
    var result: (String, URL)?
    for release in releases where !release.draft && !release.prerelease && release.tag_name.hasPrefix("companion-v") {
      let version = String(release.tag_name.dropFirst("companion-v".count))
      let name = "Layero-Workspace-\(version)-macos-arm64.zip"
      guard let numbers = components(version), best.lexicographicallyPrecedes(numbers),
            release.assets.contains(where: { $0.name == name }),
            let url = URL(string: "https://github.com/LayeroInfra/cloudcli-ui/releases/download/\(release.tag_name)/\(name)") else { continue }
      best = numbers
      result = (version, url)
    }
    return result
  }
}

final class CompanionUpdates: NSObject {
  private weak var window: NSWindow?
  private let menuItem = NSMenuItem()
  private var download: (version: String, url: URL)?
  private var accessory: NSTitlebarAccessoryViewController?
  private var checking = false

  func install(in menu: NSMenu, window: NSWindow) {
    self.window = window
    menuItem.title = "Проверить обновления…"
    menuItem.target = self
    menuItem.action = #selector(selectUpdate)
    menu.addItem(menuItem)
    check(manual: false)
    Timer.scheduledTimer(withTimeInterval: 6 * 3600, repeats: true) { [weak self] _ in self?.check(manual: false) }
  }

  @objc private func selectUpdate() {
    if let download { NSWorkspace.shared.open(download.url) }
    else { check(manual: true) }
  }

  private func check(manual: Bool) {
    guard !checking, let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return }
    checking = true
    let url = URL(string: "https://api.github.com/repos/LayeroInfra/cloudcli-ui/releases?per_page=100")!
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
    request.setValue("Layero-Workspace-Companion", forHTTPHeaderField: "User-Agent")
    URLSession.shared.dataTask(with: request) { data, response, _ in
      let releases = (response as? HTTPURLResponse)?.statusCode == 200
        ? data.flatMap { try? JSONDecoder().decode([CompanionRelease].self, from: $0) } : nil
      DispatchQueue.main.async {
        self.checking = false
        guard let releases else {
          if manual { self.notice("Не удалось проверить обновления на GitHub.") }
          return
        }
        self.download = CompanionRelease.newest(in: releases, after: current)
        self.accessory?.removeFromParent()
        self.accessory = nil
        if let update = self.download, let window = self.window {
          let title = "Скачать версию \(update.version)"
          self.menuItem.title = title
          let button = NSButton(title: title, target: self, action: #selector(self.selectUpdate))
          button.bezelStyle = .inline
          button.sizeToFit()
          let accessory = NSTitlebarAccessoryViewController()
          accessory.view = button
          accessory.layoutAttribute = .right
          window.addTitlebarAccessoryViewController(accessory)
          self.accessory = accessory
        } else {
          self.menuItem.title = "Проверить обновления…"
          if manual { self.notice("Установлена версия \(current). Новых сборок Companion для Apple Silicon нет.") }
        }
      }
    }.resume()
  }

  private func notice(_ message: String) {
    guard let window else { return }
    let alert = NSAlert()
    alert.messageText = message
    alert.beginSheetModal(for: window)
  }
}
