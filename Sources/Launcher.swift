// "Яндекс Музыка UnCensored.app": one click = enable mod → open Yandex Music →
// wait until it is fully quit (⌘Q) → restore the original files.
// Runs without a Dock icon (LSUIElement); talks to the user only through alerts.
import Foundation
import AppKit

final class Launcher: NSObject, NSApplicationDelegate {
    static func main() {
        let app = NSApplication.shared
        let delegate = Launcher()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        app.run()
    }

    private var patcher: MacPatcher!
    private let queue = DispatchQueue(label: "ymuc.launcher")

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let appURL = MacPatcher.defaultApp() else {
            return fail("Яндекс Музыка не найдена в «Программах». Установите её с music.yandex.ru.")
        }
        guard let payload = MacPatcher.bundledPayload() else { return fail("Файлы мода повреждены: нет папки payload.") }
        patcher = MacPatcher(app: appURL, payload: payload)
        queue.async { self.start() }
    }

    // Opening the launcher again while it is waiting just brings Yandex Music forward.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        patcher?.runningInstances().first?.activate()
        return false
    }

    private func start() {
        if !patcher.runningInstances().isEmpty {
            if case .patched(_, true) = patcher.status() {
                patcher.runningInstances().first?.activate()
                return watch()
            }
            let restart = ask("Яндекс Музыка уже запущена без мода.",
                              "Чтобы включить мод, её нужно закрыть и открыть заново.",
                              ["Перезапустить с модом", "Отмена"]) == 0
            guard restart else { return quit() }
            for app in patcher.runningInstances() { app.terminate() } // обычный выход, как ⌘Q
            guard waitUntilClosed(timeout: 30) else {
                return fail("Яндекс Музыка не закрылась. Закройте её вручную (⌘Q) и откройте UnCensored снова.")
            }
        }
        do {
            switch patcher.status() {
            case .original: try withPermission { try patcher.enable() }
            case .patched(_, false): try withPermission { try patcher.update() }
            case .patched: break
            case .recovery: try withPermission { try patcher.disable(); try patcher.enable() }
            case .notFound: return fail("Яндекс Музыка не найдена.")
            case .modified(let why), .unsupported(let why):
                if ask("Мод не может быть включён.", why, ["Запустить без мода", "Отмена"]) == 0 { patcher.launch() }
                return quit()
            }
        } catch {
            let message = (error as? PatchError)?.message ?? "\(error)"
            if ask("Не удалось включить мод.", message, ["Запустить без мода", "Отмена"]) == 0 { patcher.launch() }
            return quit()
        }
        patcher.launch()
        // Give LaunchServices a moment to register the new process.
        for _ in 0..<40 where patcher.runningInstances().isEmpty { Thread.sleep(forTimeInterval: 0.25) }
        watch()
    }

    /// Waits for a full quit, then restores the original. If the user reopens
    /// Yandex Music in the meantime, keeps waiting.
    private func watch() {
        while true {
            while !patcher.runningInstances().isEmpty || helpersAlive() { Thread.sleep(forTimeInterval: 1) }
            Thread.sleep(forTimeInterval: 1.5)
            if !patcher.runningInstances().isEmpty { continue }
            do {
                if case .patched = patcher.status() { try patcher.disable() }
                return quit()
            } catch let e as PatchError where e.code == "APP_RUNNING" {
                continue
            } catch {
                return fail("Не удалось автоматически выключить мод: \((error as? PatchError)?.message ?? "\(error)")\nОткройте «YMUC Setup» и нажмите «Отключить мод».")
            }
        }
    }

    // MARK: App Management permission
    /// Runs `action`; if macOS blocks changing Yandex Music, opens the right
    /// System Settings pane and continues by itself once the switch is on.
    private func withPermission(_ action: () throws -> Void) throws {
        while true {
            do { try action(); return }
            catch let e as PatchError where e.code == "APP_MANAGEMENT" {
                guard requestPermission() else { throw e }
            }
        }
    }
    private func requestPermission() -> Bool {
        let cancelled = Flag()
        DispatchQueue.main.async {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = "Нужно разрешение macOS"
            alert.informativeText = "Открыты настройки «Управление приложениями». Включите тумблер у «Яндекс Музыка UnCensored», и я продолжу сам.\n\nЕсли macOS предложит «Завершить и открыть снова», соглашайтесь."
            alert.addButton(withTitle: "Отмена")
            if alert.runModal() == .alertFirstButtonReturn { cancelled.set() }
        }
        Thread.sleep(forTimeInterval: 0.4) // the alert first, then Settings in front of it
        MacPatcher.openAppManagementSettings()
        let granted = patcher.waitForAppManagement(cancelled: { cancelled.isSet })
        if !cancelled.isSet {
            RunLoop.main.perform(inModes: [.modalPanel, .default]) { NSApp.stopModal(withCode: .stop) }
            CFRunLoopWakeUp(CFRunLoopGetMain())
        }
        return granted
    }

    private func helpersAlive() -> Bool {
        MacPatcher.run("/usr/bin/pgrep", ["-f", patcher.app.path + "/Contents/"]).status == 0
    }
    private func waitUntilClosed(timeout: TimeInterval) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if patcher.runningInstances().isEmpty && !helpersAlive() { return true }
            Thread.sleep(forTimeInterval: 0.5)
        }
        return false
    }

    // MARK: UI helpers (called from the worker queue)
    private func ask(_ title: String, _ text: String, _ buttons: [String]) -> Int {
        DispatchQueue.main.sync {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = title; alert.informativeText = text
            for b in buttons { alert.addButton(withTitle: b) }
            return alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
        }
    }
    private func fail(_ text: String) {
        if Thread.isMainThread { queue.async { self.fail(text) }; return }
        _ = ask("Yandex Music UnCensored", text, ["OK"])
        quit()
    }
    private func quit() { DispatchQueue.main.async { NSApp.terminate(nil) } }
}

final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false
    func set() { lock.lock(); value = true; lock.unlock() }
    var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value }
}
