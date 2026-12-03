import Foundation
import AppKit
import SwiftUI

@main
enum Entry {
    static func main() {
        let args = Array(CommandLine.arguments.dropFirst()).filter { !$0.hasPrefix("-psn_") }
        if !args.isEmpty { exit(CLI.run(args)) }
        if Bundle.main.object(forInfoDictionaryKey: "YMUCRole") as? String == "launcher" { Launcher.main() }
        else { SetupApp.main() }
    }
}

// MARK: - CLI

enum CLI {
    static let usage = """
    YMUC Setup \(MacPatcher.modVersion)
    Использование: ymuc-setup <status|enable|disable|update> [--app PATH] [--payload DIR] [--yes]
      status   — показать состояние
      enable   — включить мод (нужно --yes: подпись приложения станет ad-hoc)
      disable  — отключить мод и восстановить оригинал
      update   — переустановить мод из текущего payload
    """
    static func run(_ args: [String]) -> Int32 {
        var command = "", appPath: String?, payloadPath: String?, yes = false
        var i = 0
        while i < args.count {
            switch args[i] {
            case "--app": i += 1; appPath = i < args.count ? args[i] : nil
            case "--payload": i += 1; payloadPath = i < args.count ? args[i] : nil
            case "--yes", "-y": yes = true
            case "-h", "--help", "help": print(usage); return 0
            default: if command.isEmpty { command = args[i] } else { print(usage); return 2 }
            }
            i += 1
        }
        guard let app = appPath.map({ URL(fileURLWithPath: $0) }) ?? MacPatcher.defaultApp() else {
            print("Яндекс Музыка не найдена. Укажите --app \"/Applications/Яндекс Музыка.app\""); return 3
        }
        guard let payload = payloadPath.map({ URL(fileURLWithPath: $0) }) ?? MacPatcher.bundledPayload() else {
            print("Папка payload не найдена. Укажите --payload DIR"); return 3
        }
        let p = MacPatcher(app: app, payload: payload)
        p.log = { print("• " + $0) }
        do {
            switch command {
            case "status":
                let s = p.status()
                print("Приложение: \(app.path)")
                print("Состояние:  \(s.code)")
                switch s {
                case .modified(let why), .unsupported(let why): print("Причина:    \(why)")
                case .original(let v), .patched(let v, _): print("Версия:     \(v)")
                default: break
                }
                return 0
            case "enable":
                guard yes else { print(UI.consent + "\n\nПовторите с --yes, чтобы подтвердить."); return 4 }
                try p.enable()
            case "disable": try p.disable()
            case "update":
                guard yes else { print(UI.consent + "\n\nПовторите с --yes, чтобы подтвердить."); return 4 }
                try p.update()
            default: print(usage); return 2
            }
            print("Готово. Состояние: \(p.status().code)")
            return 0
        } catch {
            print("Ошибка: \(error)"); return 1
        }
    }
}

// MARK: - GUI

enum UI {
    static let consent = """
    Мод встраивается в установленную «Яндекс Музыку». macOS требует, чтобы изменённое приложение было подписано заново, \
    поэтому подпись Яндекса заменяется локальной (ad-hoc). Оригинальные файлы сохраняются и возвращаются кнопкой «Отключить мод». \
    Пока мод включён, встроенное автообновление может не сработать: отключите мод, обновите приложение и включите снова. \
    При первом запуске macOS может спросить пароль связки ключей для «Яндекс Музыки» — нажмите «Разрешать всегда».
    """
}

struct SetupApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate
    var body: some Scene {
        WindowGroup("Yandex Music UnCensored") {
            SetupView().frame(width: 620).fixedSize()
        }
        .windowResizability(.contentSize)
    }
}
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@MainActor
final class SetupModel: ObservableObject {
    @Published var appURL: URL? = MacPatcher.defaultApp()
    @Published var state: ModState = .notFound
    @Published var busy = false
    @Published var activity = "Закройте Яндекс Музыку перед изменением мода (⌘Q)."
    @Published var alert: String?
    let payload = MacPatcher.bundledPayload()

    func patcher() -> MacPatcher? {
        guard let appURL, let payload else { return nil }
        let p = MacPatcher(app: appURL, payload: payload)
        p.log = { msg in Task { @MainActor in self.activity = msg } }
        return p
    }
    func refresh() {
        guard let p = patcher() else { state = .notFound; return }
        busy = true; activity = "Проверка приложения…"
        Task.detached {
            let s = p.status()
            await MainActor.run { self.state = s; self.busy = false; self.activity = "Закройте Яндекс Музыку перед изменением мода (⌘Q)." }
        }
    }
    func choose() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.applicationBundle]; panel.directoryURL = URL(fileURLWithPath: "/Applications")
        panel.message = "Выберите установленную «Яндекс Музыку»"
        if panel.runModal() == .OK, let u = panel.url { appURL = u; refresh() }
    }
    func primary() {
        guard let p = patcher() else { return }
        let s = state
        busy = true
        Task.detached {
            var failure: String?
            func act() throws {
                switch s {
                case .original: try p.enable(); p.launch()
                case .patched(_, false): try p.update(); p.launch()
                case .patched, .recovery: try p.disable()
                default: break
                }
            }
            do {
                do { try act() }
                catch let e as PatchError where e.code == "APP_MANAGEMENT" {
                    // Open the right Settings pane and continue once the switch is on.
                    await MainActor.run { self.activity = "Открыты настройки «Управление приложениями». Включите тумблер у «YMUC Setup» — продолжу автоматически." }
                    MacPatcher.openAppManagementSettings()
                    guard p.waitForAppManagement() else { throw e }
                    await MainActor.run { self.activity = "Разрешение получено, продолжаю…" }
                    try act()
                }
            } catch let e { failure = (e as? PatchError)?.message ?? "\(e)" }
            let message = failure
            let next = p.status()
            await MainActor.run {
                self.state = next; self.busy = false
                if let message {
                    self.alert = message
                    self.activity = "Операция остановлена."
                } else {
                    self.activity = next.code == "patched" ? "Готово. Яндекс Музыка запускается с модом." : "Готово."
                }
            }
        }
    }
    var primaryTitle: String? {
        switch state {
        case .original: return "Включить мод"
        case .patched(_, false): return "Обновить мод"
        case .patched: return "Отключить мод"
        case .recovery: return "Восстановить оригинал"
        default: return nil
        }
    }
    var title: String {
        switch state {
        case .notFound: return "Яндекс Музыка не найдена"
        case .original: return "Мод выключен"
        case .patched(_, true): return "Мод включён"
        case .patched(_, false): return "Доступно обновление мода"
        case .recovery: return "Нужно восстановление"
        case .modified: return "Приложение изменилось"
        case .unsupported: return "Проверка не пройдена"
        }
    }
    var badge: (String, Color) {
        switch state {
        case .notFound: return ("НУЖНО ПРИЛОЖЕНИЕ", .secondary)
        case .original(let v): return ("ГОТОВО К ВКЛЮЧЕНИЮ • ВЕРСИЯ \(v)", .accentColor)
        case .patched(let v, true): return ("ФАЙЛЫ МОДА ПРОВЕРЕНЫ • ВЕРСИЯ \(v)", .green)
        case .patched: return ("ДОСТУПНА \(MacPatcher.modVersion)", .accentColor)
        case .recovery: return ("ОПЕРАЦИЯ ПРЕРВАНА", .orange)
        case .modified, .unsupported: return ("ЗАПИСЬ ЗАБЛОКИРОВАНА", .red)
        }
    }
    var body: String {
        switch state {
        case .notFound: return payload == nil ? "Не найдена папка payload рядом с установщиком." : "Нажмите «Выбрать…» и укажите «Яндекс Музыка.app»."
        case .original: return "Приложение совместимо. Нажмите кнопку — мод включится, затем откроется Яндекс Музыка."
        case .patched(_, true): return "Мод установлен в обычной Яндекс Музыке. Отключение восстановит проверенные оригинальные файлы и подпись Яндекса."
        case .patched: return "Установлена предыдущая версия мода. Обновление сначала вернёт оригинал, затем применит новую версию."
        case .recovery: return "Обнаружено незавершённое изменение. Проверенные резервные оригиналы доступны для восстановления."
        case .modified(let why), .unsupported(let why): return why + "\nЕсли приложение обновилось или повреждено — переустановите его с music.yandex.ru и попробуйте снова."
        }
    }
}

struct SetupView: View {
    @StateObject var model = SetupModel()
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 48, height: 48)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Yandex Music UnCensored").font(.title2.bold())
                    Text("Установщик для macOS • \(MacPatcher.modVersion)").foregroundStyle(.secondary)
                }
            }
            GroupBox {
                VStack(alignment: .leading, spacing: 8) {
                    Text("УСТАНОВЛЕННАЯ ЯНДЕКС МУЗЫКА").font(.caption.bold()).foregroundStyle(.secondary)
                    Text(model.appURL?.path ?? "Не найдена").font(.system(.body, design: .monospaced)).lineLimit(1).truncationMode(.middle)
                    HStack {
                        Button("Выбрать…") { model.choose() }
                        Button("Проверить статус") { model.refresh() }
                        Spacer()
                        Text("Локально • без доступа к аккаунту").font(.caption).foregroundStyle(.secondary)
                    }
                }.padding(6).frame(maxWidth: .infinity, alignment: .leading)
            }
            VStack(alignment: .leading, spacing: 6) {
                Text(model.title).font(.largeTitle.bold())
                Text(model.badge.0).font(.caption.bold()).foregroundStyle(model.badge.1)
                Text(model.body).fixedSize(horizontal: false, vertical: true)
            }
            if case .original = model.state {
                Text(UI.consent).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            HStack {
                if model.busy { ProgressView().controlSize(.small) }
                Text(model.activity).font(.callout).foregroundStyle(.secondary).lineLimit(2)
                Spacer()
                if let t = model.primaryTitle {
                    Button(t) { model.primary() }.keyboardShortcut(.defaultAction).controlSize(.large).disabled(model.busy)
                }
            }
        }
        .padding(24)
        .onAppear { model.refresh() }
        .alert("Операция остановлена", isPresented: Binding(get: { model.alert != nil }, set: { if !$0 { model.alert = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(model.alert ?? "") }
    }
}
