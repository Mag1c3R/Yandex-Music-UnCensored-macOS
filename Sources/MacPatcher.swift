// macOS installer core: in-place mod of the installed "Яндекс Музыка.app".
//
// On macOS Electron stores the ASAR header digest in Info.plist
// (ElectronAsarIntegrity) instead of a PE resource. The mod therefore:
//   1. appends the payload to app.asar (Asar.build),
//   2. updates only that digest in Info.plist,
//   3. re-signs the outer bundle ad-hoc, keeping its entitlements and
//      hardened-runtime flags (nested helpers/frameworks stay vendor-signed),
// after copying every file it touches to ~/Library/Application Support/YMUC-Desktop.
// Disabling restores those files byte-for-byte and re-checks the vendor signature.
// Electron fuses are never changed.
import Foundation
import AppKit

enum ModState: Equatable {
    case notFound
    case original(version: String)
    case patched(version: String, current: Bool)
    case recovery
    case modified(String)
    case unsupported(String)

    var code: String {
        switch self {
        case .notFound: return "not-found"
        case .original: return "original"
        case .patched(_, let current): return current ? "patched" : "update-ready"
        case .recovery: return "recovery"
        case .modified: return "modified"
        case .unsupported: return "unsupported"
        }
    }
}

struct Journal: Codable {
    var format = 1
    var product = "ymuc-desktop-macos"
    var modVersion: String
    var appPath: String
    var appVersion: String
    var originalTeam: String
    var payloadHash: String
    var stage: String               // "patching" | "patched" | "disabled"
    var files: [String: FileRecord] // relative path inside the bundle
    struct FileRecord: Codable { var original: String; var patched: String? }
}

final class MacPatcher {
    static let modVersion = "0.4.2-beta-macos.2"
    static let bundleIDs: Set<String> = ["ru.yandex.desktop.music"]
    let app: URL
    let payload: URL
    var log: (String) -> Void = { _ in }
    private let fm = FileManager.default

    init(app: URL, payload: URL) { self.app = app.standardizedFileURL; self.payload = payload }

    static func defaultApp() -> URL? {
        let fm = FileManager.default
        // Test hook: point the launcher at a copy of the app.
        if let override = ProcessInfo.processInfo.environment["YMUC_APP"] { return URL(fileURLWithPath: override) }
        var candidates: [URL] = []
        for id in bundleIDs { if let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) { candidates.append(u) } }
        for dir in ["/Applications", NSHomeDirectory() + "/Applications"] {
            for name in ["Яндекс Музыка.app", "Yandex Music.app", "YandexMusic.app"] { candidates.append(URL(fileURLWithPath: dir).appendingPathComponent(name)) }
        }
        return candidates.first { fm.fileExists(atPath: $0.appendingPathComponent("Contents/Resources/app.asar").path) }
    }
    static func bundledPayload() -> URL? {
        let fm = FileManager.default
        var c: [URL] = []
        if let r = Bundle.main.resourceURL { c.append(r.appendingPathComponent("payload")) }
        let exe = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent()
        c.append(exe.deletingLastPathComponent().appendingPathComponent("Resources/payload"))
        c.append(exe.appendingPathComponent("payload")); c.append(exe.deletingLastPathComponent().appendingPathComponent("payload"))
        return c.first { fm.fileExists(atPath: $0.appendingPathComponent("loader.cjs").path) }
    }

    // MARK: paths
    var contents: URL { app.appendingPathComponent("Contents") }
    var plistURL: URL { contents.appendingPathComponent("Info.plist") }
    var asarURL: URL { contents.appendingPathComponent("Resources/app.asar") }
    var storeRoot: URL {
        let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("YMUC-Desktop", isDirectory: true)
        return base.appendingPathComponent(String(Hash.hex(Data(app.path.utf8)).prefix(16)), isDirectory: true)
    }
    var journalURL: URL { storeRoot.appendingPathComponent("journal.json") }
    var backupDir: URL { storeRoot.appendingPathComponent("original", isDirectory: true) }
    /// Signed patched files from the last successful enable. Re-enabling copies
    /// them back instead of rebuilding: fast, and the ad-hoc signature (cdhash)
    /// stays identical, so Keychain "Always Allow" keeps working.
    var patchedDir: URL { storeRoot.appendingPathComponent("patched", isDirectory: true) }

    func plist() throws -> NSDictionary {
        guard let d = NSDictionary(contentsOf: plistURL) else { throw PatchError("NOT_FOUND", "Info.plist is unreadable.") }
        return d
    }
    func trackedFiles() throws -> [String] {
        guard let exe = try plist()["CFBundleExecutable"] as? String, !exe.contains("/") else { throw PatchError("UNSUPPORTED", "CFBundleExecutable missing.") }
        return ["Contents/Resources/app.asar", "Contents/Info.plist", "Contents/_CodeSignature/CodeResources", "Contents/MacOS/" + exe]
    }

    // MARK: helpers
    @discardableResult
    static func run(_ tool: String, _ args: [String]) -> (status: Int32, output: String) {
        let p = Process(); p.executableURL = URL(fileURLWithPath: tool); p.arguments = args
        let pipe = Pipe(); p.standardOutput = pipe; p.standardError = pipe
        do { try p.run() } catch { return (-1, "\(error)") }
        let data = pipe.fileHandleForReading.readDataToEndOfFile(); p.waitUntilExit()
        return (p.terminationStatus, String(decoding: data, as: UTF8.self))
    }
    func signature() -> (valid: Bool, team: String, adhoc: Bool) {
        let v = Self.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path]).status == 0
        let info = Self.run("/usr/bin/codesign", ["-dv", "--verbose=2", app.path]).output
        var team = ""
        for line in info.split(separator: "\n") where line.hasPrefix("TeamIdentifier=") { team = String(line.dropFirst(15)) }
        if team == "not set" { team = "" }
        return (v, team, info.contains("Signature=adhoc"))
    }
    func payloadHash() throws -> String {
        var lines: [String] = []
        let base = payload.standardizedFileURL.path
        guard let e = fm.enumerator(atPath: base) else { throw PatchError("PAYLOAD_MISSING", "Payload folder not found.") }
        for case let rel as String in e {
            var isDir: ObjCBool = false
            let full = base + "/" + rel
            if (rel as NSString).lastPathComponent == ".DS_Store" { continue }
            if fm.fileExists(atPath: full, isDirectory: &isDir), !isDir.boolValue { lines.append(rel + "\0" + (try Hash.file(URL(fileURLWithPath: full)))) }
        }
        return Hash.hex(Data(lines.sorted().joined(separator: "\n").utf8))
    }
    func readJournal() -> Journal? {
        guard let d = try? Data(contentsOf: journalURL), d.count < 64 * 1024 else { return nil }
        return try? JSONDecoder().decode(Journal.self, from: d)
    }
    func writeJournal(_ j: Journal) throws {
        let enc = JSONEncoder(); enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        try enc.encode(j).write(to: journalURL, options: .atomic)
    }
    func currentHashes(_ rels: [String]) -> [String: String] {
        var r: [String: String] = [:]
        for rel in rels { r[rel] = (try? Hash.file(app.appendingPathComponent(rel))) ?? "missing" }
        return r
    }
    func runningInstances() -> [NSRunningApplication] {
        let me = app.resolvingSymlinksInPath().path
        return NSWorkspace.shared.runningApplications.filter {
            $0.bundleURL?.resolvingSymlinksInPath().path == me ||
            ($0.bundleIdentifier.map { id in Self.bundleIDs.contains { id.hasPrefix($0) } } ?? false)
        }
    }
    func ensureClosed() throws {
        if !runningInstances().isEmpty {
            throw PatchError("APP_RUNNING", "Яндекс Музыка запущена. Закройте её полностью (⌘Q) и попробуйте снова. Установщик не завершает процессы.")
        }
    }
    func ensureWritable() throws {
        for rel in try trackedFiles() {
            let path = app.appendingPathComponent(rel).path
            let fd = open(path, O_WRONLY)
            if fd < 0 {
                let e = errno
                if e == EPERM || e == EACCES {
                    throw PatchError("APP_MANAGEMENT", "macOS не разрешила менять Яндекс Музыку. В Системных настройках → Конфиденциальность и безопасность → Управление приложениями включите это приложение (или Терминал, если запускаете из него) и повторите.")
                }
                throw PatchError("WRITE", "Нет доступа к \(rel): \(String(cString: strerror(e)))")
            }
            close(fd)
        }
    }

    /// Snapshot of (size, mtime) for the whole bundle: lets us prove that
    /// codesign touched nothing but the tracked files.
    func snapshot() -> [String: String] {
        var r: [String: String] = [:]
        guard let e = fm.enumerator(atPath: app.path) else { return r }
        for case let rel as String in e {
            guard let a = try? fm.attributesOfItem(atPath: app.path + "/" + rel), a[.type] as? FileAttributeType == .typeRegular else { continue }
            r[rel] = "\(a[.size] ?? -1)@\((a[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0)"
        }
        return r
    }

    // MARK: status
    func status() -> ModState {
        guard fm.fileExists(atPath: asarURL.path), let info = try? plist() else { return .notFound }
        let version = info["CFBundleShortVersionString"] as? String ?? "?"
        guard let id = info["CFBundleIdentifier"] as? String, Self.bundleIDs.contains(where: { id.hasPrefix($0) }) else {
            return .unsupported("Это не приложение Яндекс Музыки (bundle id).")
        }
        if let j = readJournal(), let rels = try? trackedFiles() {
            let now = currentHashes(rels)
            let allPatched = rels.allSatisfy { j.files[$0]?.patched != nil && now[$0] == j.files[$0]?.patched }
            let allOriginal = rels.allSatisfy { now[$0] == j.files[$0]?.original }
            let anyKnown = rels.contains { now[$0] == j.files[$0]?.original || (j.files[$0]?.patched != nil && now[$0] == j.files[$0]?.patched) }
            if allPatched {
                return .patched(version: version, current: j.payloadHash == (try? payloadHash()) && j.modVersion == Self.modVersion)
            }
            if !allOriginal && anyKnown && backupComplete(j) { return .recovery }
            // An enable that was interrupted after replacing every file (for example
            // macOS "Quit & Reopen" after granting App Management) leaves no file
            // matching a recorded hash. The verified originals of this very version
            // are still in the backup, so this is recoverable too.
            if !allOriginal && j.stage == "patching" && j.appVersion == version && backupComplete(j) { return .recovery }
            // allOriginal → an earlier restore finished but cleanup was interrupted;
            // otherwise the client was updated: in both cases inspect it as stock.
        }
        return inspectStock(version: version)
    }
    func backupComplete(_ j: Journal) -> Bool {
        j.files.allSatisfy { rel, rec in (try? Hash.file(backupDir.appendingPathComponent(rel))) == rec.original }
    }
    func inspectStock(version: String) -> ModState {
        do {
            let a = try Asar.Archive(asarURL)
            if a.hasReserved() { return .modified("В app.asar уже есть файлы мода, но журнал установщика отсутствует или не совпадает.") }
            let pkg = try a.readPackage("package.json")
            _ = try Asar.entryType(a, pkg, try Asar.normalizeMain(pkg["main"]))
            let integrity = (try plist()["ElectronAsarIntegrity"] as? NSDictionary)?["Resources/app.asar"] as? NSDictionary
            if let h = integrity?["hash"] as? String, h.lowercased() != a.headerHash {
                return .modified("Хеш app.asar в Info.plist не совпадает с архивом.")
            }
            let sig = signature()
            if !sig.valid || sig.team.isEmpty {
                return .modified("Подпись приложения недействительна или не принадлежит разработчику — файлы уже кем-то изменены.")
            }
            return .original(version: version)
        } catch let e as PatchError {
            return .unsupported(e.message)
        } catch {
            return .unsupported(error.localizedDescription)
        }
    }

    // MARK: enable
    func enable() throws {
        let state = status()
        guard case .original = state else { throw PatchError("STATE", "Включение возможно только для оригинального приложения (сейчас: \(state.code)).") }
        try ensureClosed()
        try ensureWritable()
        if var j = readJournal(), cacheUsable(j) {
            log("Включение из готовой сборки…")
            let before = snapshot()
            do {
                try installFiles(j, from: patchedDir, patched: true)
                let verify = Self.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path])
                guard verify.status == 0 else { throw PatchError("CODESIGN", "Проверка подписи не пройдена: \(verify.output)") }
                let after = snapshot()
                let changed = Set(before.keys).union(after.keys).filter { before[$0] != after[$0] }
                guard changed.isSubset(of: Set(j.files.keys)) else { throw PatchError("VERIFY", "Изменились неожиданные файлы.") }
                j.stage = "patched"; try writeJournal(j)
                log("Мод включён.")
                return
            } catch {
                log("Ошибка, откат к оригиналу…")
                try? installFiles(j, from: backupDir, patched: false)
                throw error
            }
        }
        let info = try plist()
        let version = info["CFBundleShortVersionString"] as? String ?? "?"
        let sig = signature()
        let rels = try trackedFiles()

        // A stale backup belongs to a previous (now replaced) version.
        if fm.fileExists(atPath: storeRoot.path) { try fm.removeItem(at: storeRoot) }
        try fm.createDirectory(at: backupDir, withIntermediateDirectories: true)
        let staging = storeRoot.appendingPathComponent("staging-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: staging) }

        log("Сборка архива с модом…")
        let stagedAsar = staging.appendingPathComponent("app.asar")
        let built = try Asar.build(source: asarURL, target: stagedAsar, payload: payload)

        log("Резервная копия оригинальных файлов…")
        var journal = Journal(modVersion: Self.modVersion, appPath: app.path, appVersion: version, originalTeam: sig.team,
                              payloadHash: try payloadHash(), stage: "patching", files: [:])
        for rel in rels {
            let src = app.appendingPathComponent(rel), dst = backupDir.appendingPathComponent(rel)
            try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.copyItem(at: src, to: dst)
            let h = try Hash.file(src)
            guard try Hash.file(dst) == h else { throw PatchError("BACKUP", "Резервная копия \(rel) не совпала с оригиналом.") }
            journal.files[rel] = .init(original: h, patched: nil)
        }
        guard journal.files["Contents/Resources/app.asar"]?.original == built.originalHash else {
            throw PatchError("CHANGED", "app.asar изменился во время подготовки.")
        }
        try writeJournal(journal)
        let before = snapshot()

        do {
            log("Обновление Info.plist…")
            var format = PropertyListSerialization.PropertyListFormat.xml
            let raw = try Data(contentsOf: plistURL)
            guard let dict = try PropertyListSerialization.propertyList(from: raw, options: [.mutableContainersAndLeaves], format: &format) as? NSMutableDictionary,
                  let integrity = dict["ElectronAsarIntegrity"] as? NSMutableDictionary,
                  let record = integrity["Resources/app.asar"] as? NSMutableDictionary else {
                throw PatchError("UNSUPPORTED", "В Info.plist нет записи ElectronAsarIntegrity для app.asar.")
            }
            guard (record["algorithm"] as? String)?.uppercased() == "SHA256",
                  (record["hash"] as? String)?.lowercased() == (try Asar.Archive(asarURL)).headerHash else {
                throw PatchError("UNSUPPORTED", "Неизвестный формат записи целостности ASAR.")
            }
            record["hash"] = built.headerHash
            let newPlist = try PropertyListSerialization.data(fromPropertyList: dict, format: format, options: 0)
            let stagedPlist = staging.appendingPathComponent("Info.plist")
            try newPlist.write(to: stagedPlist)

            log("Замена файлов приложения…")
            try replace(asarURL, with: stagedAsar)
            try replace(plistURL, with: stagedPlist)

            log("Ad-hoc переподпись приложения…")
            let sign = Self.run("/usr/bin/codesign", ["--force", "--sign", "-", "--preserve-metadata=identifier,entitlements,flags,runtime", app.path])
            guard sign.status == 0 else { throw PatchError("CODESIGN", "codesign завершился ошибкой: \(sign.output.trimmingCharacters(in: .whitespacesAndNewlines))") }

            log("Проверка результата…")
            let verify = Self.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path])
            guard verify.status == 0 else { throw PatchError("CODESIGN", "Проверка подписи не пройдена: \(verify.output)") }
            guard try Hash.file(asarURL) == built.asarHash, try Asar.Archive(asarURL).headerHash == built.headerHash,
                  ((try plist()["ElectronAsarIntegrity"] as? NSDictionary)?["Resources/app.asar"] as? NSDictionary)?["hash"] as? String == built.headerHash else {
                throw PatchError("VERIFY", "Итоговая проверка архива не пройдена.")
            }
            let after = snapshot()
            let changed = Set(before.keys).union(after.keys).filter { before[$0] != after[$0] }
            guard changed.isSubset(of: Set(rels)) else {
                throw PatchError("VERIFY", "Изменились неожиданные файлы: \(changed.subtracting(rels).sorted().joined(separator: ", "))")
            }
            let now = currentHashes(rels)
            for rel in rels { journal.files[rel]?.patched = now[rel] }
            journal.stage = "patched"
            try writeJournal(journal)
            for rel in rels {
                let dst = patchedDir.appendingPathComponent(rel)
                try? fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? fm.removeItem(at: dst)
                try? fm.copyItem(at: app.appendingPathComponent(rel), to: dst)
            }
            log("Мод включён.")
        } catch {
            log("Ошибка, откат к оригиналу…")
            do { try installFiles(journal, from: backupDir, patched: false) ; try? fm.removeItem(at: storeRoot) } catch {
                throw PatchError("ROLLBACK_FAILED", "Откат не удался (\(error)). Оригиналы сохранены в \(backupDir.path).")
            }
            throw error
        }
    }

    // MARK: disable
    func disable() throws {
        let state = status()
        switch state {
        case .patched, .recovery: break
        default: throw PatchError("STATE", "Нечего отключать (сейчас: \(state.code)).")
        }
        guard var j = readJournal(), backupComplete(j) else { throw PatchError("BACKUP", "Резервные оригиналы отсутствуют или повреждены — восстановление заблокировано.") }
        try ensureClosed()
        try ensureWritable()
        log("Восстановление оригинальных файлов…")
        try installFiles(j, from: backupDir, patched: false)
        let sig = signature()
        guard sig.valid, sig.team == j.originalTeam else {
            throw PatchError("VERIFY", "Файлы восстановлены, но подпись разработчика не подтвердилась. Резервные копии оставлены в \(backupDir.path).")
        }
        j.stage = "disabled"
        try writeJournal(j)   // keep originals + patched cache for a fast re-enable
        log("Мод отключён, оригинал восстановлен.")
    }

    func update() throws {
        try disable()
        try enable()
    }

    func cacheUsable(_ j: Journal) -> Bool {
        guard j.modVersion == Self.modVersion, j.payloadHash == (try? payloadHash()), backupComplete(j),
              let rels = try? trackedFiles(), Set(rels) == Set(j.files.keys) else { return false }
        let now = currentHashes(rels)
        return rels.allSatisfy { rel in
            guard let rec = j.files[rel], let patched = rec.patched, now[rel] == rec.original else { return false }
            return (try? Hash.file(patchedDir.appendingPathComponent(rel))) == patched
        }
    }
    /// Copies the original (backup) or patched (cache) set into the bundle, verifying every hash.
    private func installFiles(_ j: Journal, from dir: URL, patched: Bool) throws {
        for (rel, rec) in j.files.sorted(by: { $0.key < $1.key }) {
            guard let want = patched ? rec.patched : rec.original else { throw PatchError("BACKUP", "Нет записи для \(rel).") }
            let dst = app.appendingPathComponent(rel)
            if (try? Hash.file(dst)) == want { continue }
            let src = dir.appendingPathComponent(rel)
            guard try Hash.file(src) == want else { throw PatchError("BACKUP", "Сохранённая копия \(rel) повреждена.") }
            let tmp = dst.deletingLastPathComponent().appendingPathComponent(".ymuc-restore-\(UUID().uuidString)")
            try fm.copyItem(at: src, to: tmp)
            try replace(dst, with: tmp)
            guard try Hash.file(dst) == want else { throw PatchError("VERIFY", "\(rel) записан некорректно.") }
        }
    }

    /// Atomic rename when possible (same volume), otherwise copy next to the target first.
    private func replace(_ target: URL, with source: URL) throws {
        if rename(source.path, target.path) == 0 { return }
        let tmp = target.deletingLastPathComponent().appendingPathComponent(".ymuc-tmp-\(UUID().uuidString)")
        try fm.copyItem(at: source, to: tmp)
        guard rename(tmp.path, target.path) == 0 else {
            let e = errno; try? fm.removeItem(at: tmp)
            throw PatchError(e == EPERM ? "APP_MANAGEMENT" : "WRITE", "Не удалось заменить \(target.lastPathComponent): \(String(cString: strerror(e)))")
        }
        try? fm.removeItem(at: source)
    }

    // MARK: App Management permission
    /// Opens System Settings → Privacy & Security → App Management.
    static func openAppManagementSettings() {
        let urls = ["x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AppBundles",
                    "x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles"]
        for s in urls { if let u = URL(string: s), NSWorkspace.shared.open(u) { return } }
    }
    /// After a denied write (which is what makes macOS list this app in
    /// App Management), polls until the user flips the switch.
    func waitForAppManagement(timeout: TimeInterval = 300, cancelled: () -> Bool = { false }) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end && !cancelled() {
            if (try? ensureWritable()) != nil { return true }
            Thread.sleep(forTimeInterval: 1)
        }
        return false
    }

    func launch() {
        let config = NSWorkspace.OpenConfiguration()
        // Test hook: run the client with an isolated home (never set in normal use).
        if let home = ProcessInfo.processInfo.environment["YMUC_TEST_HOME"] { config.environment = ["CFFIXED_USER_HOME": home] }
        NSWorkspace.shared.openApplication(at: app, configuration: config) { _, _ in }
    }
}
