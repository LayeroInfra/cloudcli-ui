import AppKit
import Foundation
import WebKit

/// The signed-in app owns the node child. Only a native dialog grants a directory.
final class DeviceController: NSObject {
  private weak var page: WorkspacePage?
  private var identity: WorkspaceIdentity?
  private var worker: Process?
  private var pipe: FileHandle?
  private var pending = Data()
  private var folders: [[String: String]] = []
  private let menu = NSMenu(title: "Этот Mac")
  private var status = "Войдите в Workspace"
  private var deviceName = ""
  private var preparing = false
  private var shareDirectory: URL?
  private let previewFlag = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent(".local/state/cloudcli-companion/legacy-preview")
  private var setupOpen = false

  func install() {
    let item = NSMenuItem()
    item.submenu = menu
    NSApp.mainMenu?.addItem(item)
    rebuild()
  }

  private func option(_ title: String, _ action: Selector?, id: String? = nil) {
    let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
    item.target = self
    item.representedObject = id
  }

  private func rebuild() {
    menu.removeAllItems()
    option(status, nil)
    guard worker != nil else { return }
    menu.addItem(.separator())
    option("Подключить папку…", #selector(addFolder))
    option(preparing ? "Подготовка Docker…" : "Подготовить Docker", preparing ? nil : #selector(prepare))
    option("Открыть устройства", #selector(openDevices))
    if let share = shareDirectory, FileManager.default.fileExists(atPath: share.appendingPathComponent("agent/agent.secret").path) {
      let enabled = FileManager.default.fileExists(atPath: previewFlag.path)
      option(enabled ? "Освободить порты превью VM" : "Подключить превью VM", #selector(togglePreview))
    }
    if !folders.isEmpty {
      menu.addItem(.separator())
      option("Скрыть все вкладки от агентов", #selector(pause))
      for item in folders {
        option("Отключить \(item["name"] ?? "папку") · \(item["mode"] ?? "")", #selector(removeFolder(_:)), id: item["id"])
      }
      menu.addItem(.separator())
      option("Отключить этот Mac…", #selector(disconnect))
    }
  }

  private func alert(_ title: String, _ details: String = "") {
    let box = NSAlert()
    box.messageText = title
    box.informativeText = details
    box.runModal()
  }

  @objc private func openDevices() {
    guard let page, let url = URL(string: page.origin + "/devices") else { return }
    page.webView.window?.makeKeyAndOrderFront(nil)
    page.webView.load(URLRequest(url: url))
  }

  @objc func addFolder() {
    guard !setupOpen, let page, let identity, worker?.isRunning == true else { return }
    setupOpen = true
    defer { setupOpen = false }
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.allowsMultipleSelection = false
    panel.prompt = "Выбрать проект"
    panel.message = "Разрешите Workspace работу с одной папкой. Не выбирайте домашний каталог или папки с секретами."
    guard panel.runModal() == .OK, let url = panel.url else { return }
    let dialog = NSAlert()
    dialog.messageText = "Подключить «\(url.lastPathComponent)»?"
    dialog.informativeText = """
    \(identity.owner) · \(identity.workspaceHost)
    \(url.path)

    Из этого аккаунта можно удалённо менять файлы, запускать команды и управлять отдельным профилем Chrome. Команды видят всю папку, включая .env, и могут менять зависимости. Выбирайте только доверенные проекты. Доступ сохранится после перезапуска, пока вы его не отзовёте.
    """
    let mode = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 340, height: 28))
    mode.addItems(withTitles: ["Docker · изолированные команды", "macOS · подтверждать запуск на Mac"])
    let name = NSTextField(string: deviceName.isEmpty ? "Мой Mac" : deviceName)
    name.placeholderString = "Название устройства"
    name.isEditable = folders.isEmpty
    let stack = NSStackView(views: [name, mode])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.frame = NSRect(x: 0, y: 0, width: 340, height: 65)
    name.widthAnchor.constraint(equalToConstant: 335).isActive = true
    dialog.accessoryView = stack
    dialog.addButton(withTitle: "Подключить")
    dialog.addButton(withTitle: "Отмена")
    guard dialog.runModal() == .alertFirstButtonReturn else { return }
    let label = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !label.isEmpty, label.utf8.count <= 80 else { alert("Укажите короткое имя устройства."); return }
    deviceName = label
    page.webView.evaluateJavaScript("location.origin === '\(page.origin)' && localStorage.getItem('auth-token')") { [weak self, weak page] result, _ in
      guard let self, let page, self.page === page else { return }
      guard let token = result as? String, !token.isEmpty else { self.alert("Войдите в Workspace заново."); return }
      self.send(["action": "add", "name": label, "path": url.path, "jwt": token,
                 "mode": mode.indexOfSelectedItem == 0 ? "docker" : "native"])
    }
  }

  @objc private func togglePreview() {
    guard let share = shareDirectory else { return }
    let script = share.appendingPathComponent("bin/start-preview-tunnel.sh")
    let enabled = FileManager.default.fileExists(atPath: previewFlag.path)
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/bash")
    process.arguments = [script.path] + (enabled ? ["--stop"] : [])
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    do {
      if enabled { try FileManager.default.removeItem(at: previewFlag) }
      else { try Data().write(to: previewFlag) }
      try process.run()
      rebuild()
    } catch { alert("Не удалось переключить превью VM.") }
  }

  @objc private func prepare() {
    preparing = true
    rebuild()
    send(["action": "prepare"])
  }

  @objc private func pause() { send(["action": "pause"]) }

  @objc private func removeFolder(_ sender: NSMenuItem) {
    if let id = sender.representedObject as? String { send(["action": "remove", "id": id]) }
  }

  @objc private func disconnect() {
    let box = NSAlert()
    box.messageText = "Отключить этот Mac?"
    box.informativeText = "Работа с папками, браузером и терминалом остановится. Файлы останутся на Mac."
    box.addButton(withTitle: "Отключить")
    box.addButton(withTitle: "Отмена")
    if box.runModal() == .alertFirstButtonReturn { send(["action": "disconnect"]) }
  }

  private func send(_ message: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
    data.append(10)
    try? pipe?.write(contentsOf: data)
  }

  private func receive(_ data: Data) {
    pending.append(data)
    while let end = pending.firstIndex(of: 10) {
      let line = pending.prefix(upTo: end)
      pending.removeSubrange(...end)
      guard let value = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
            let event = value["state"] as? String else { continue }
      switch event {
      case "connecting": status = "Подключение…"
      case "online": status = "В сети · \(identity?.owner ?? "")"
      case "offline": status = "Ожидаем связь с Workspace"
      case "revoked": status = "Доступ отозван"
      case "disabled": status = "Нет подключённых папок"
      case "folders":
        folders = value["roots"] as? [[String: String]] ?? []
        if let name = value["name"] as? String { deviceName = name }
      case "error":
        preparing = false
        alert("Этот Mac", value["message"] as? String ?? "Не удалось выполнить действие.")
      case "prepared":
        preparing = false
        alert("Docker готов к работе")
      case "approval":
        guard let id = value["id"] as? String, let command = value["command"] as? String,
              let root = value["root"] as? String else { continue }
        let dialog = NSAlert()
        dialog.alertStyle = .warning
        dialog.messageText = "Разрешить действие на Mac?"
        dialog.informativeText = """
        \(root)
        \(command)

        Код сможет действовать с вашими правами на Mac. Разрешайте только ожидаемые действия. Запрос истекает через 90 секунд.
        """
        dialog.addButton(withTitle: "Отклонить")
        dialog.addButton(withTitle: "Разрешить один раз")
        NSApp.activate(ignoringOtherApps: true)
        let allowed = dialog.runModal() == .alertSecondButtonReturn
        send(["action": "answer", "id": id, "allowed": allowed])
      default: break
      }
      rebuild()
    }
  }

  func start(_ identity: WorkspaceIdentity, page: WorkspacePage, share: URL) {
    stop()
    self.page = page
    self.identity = identity
    shareDirectory = share
    let process = Process(), input = Pipe(), output = Pipe()
    process.executableURL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/lib/layero-node/bin/node")
    process.arguments = [share.appendingPathComponent("bin/device/main.mjs").path]
    process.currentDirectoryURL = share
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    output.fileHandleForReading.readabilityHandler = { [weak self, weak process] handle in
      let data = handle.availableData
      if data.isEmpty { handle.readabilityHandler = nil; return }
      DispatchQueue.main.async {
        guard let self, let process, self.worker === process else { return }
        self.receive(data)
      }
    }
    process.terminationHandler = { [weak self] task in
      DispatchQueue.main.async {
        guard let self, self.worker === task else { return }
        self.worker = nil
        self.status = "Узел остановлен. Перезапустите Companion."
        self.rebuild()
      }
    }
    do {
      try process.run()
      worker = process
      pipe = input.fileHandleForWriting
      send(["action": "init", "owner": identity.owner, "url": page.origin])
    } catch { status = "Не удалось запустить узел" }
    rebuild()
  }

  func stop() {
    let task = worker
    worker = nil
    try? pipe?.close()
    pipe = nil
    page = nil
    folders = []
    pending = Data()
    deviceName = ""
    preparing = false
    status = "Войдите в Workspace"
    rebuild()
    if let task, task.isRunning {
      let until = Date().addingTimeInterval(2)
      while task.isRunning && Date() < until { Thread.sleep(forTimeInterval: 0.05) }
      if task.isRunning { task.terminate() }
    }
  }
}
