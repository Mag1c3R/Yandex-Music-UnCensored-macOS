// Electron ASAR (Pickle + JSON header) reader/writer.
// Port of patcher/AsarPatcher.cs: every existing data byte keeps its offset,
// only package.json is rewritten (appended), our files are appended with
// SHA-256 integrity records. Unpacked files and links are never touched.
import Foundation
import CryptoKit

struct PatchError: Error, CustomStringConvertible {
    let code: String
    let message: String
    init(_ code: String, _ message: String) { self.code = code; self.message = message }
    var description: String { "\(code): \(message)" }
}

enum Hash {
    static func hex<D: DataProtocol>(_ data: D) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
    static func file(_ url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var sha = SHA256()
        while let chunk = try handle.read(upToCount: 4 << 20), !chunk.isEmpty { sha.update(data: chunk) }
        return sha.finalize().map { String(format: "%02x", $0) }.joined()
    }
    static func isHex64(_ value: Any?) -> Bool {
        guard let s = value as? String, s.utf8.count == 64 else { return false }
        return s.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) || (65...70).contains($0) }
    }
}

enum Asar {
    static let maxHeader = 128 * 1024 * 1024
    static let maxFile = 64 * 1024 * 1024
    static let defaultBlock = 4 * 1024 * 1024
    static let bootstrapCjs = "ymuc-bootstrap.cjs"
    static let bootstrapMjs = "ymuc-bootstrap.mjs"
    static let emptyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    static let recognizedNames: Set<String> = ["yandexmusic", "yandex-music", "yandex music"]

    static func isBool(_ v: Any?) -> Bool {
        guard let n = v as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
    }
    static func isTrue(_ d: NSDictionary, _ key: String) -> Bool { isBool(d[key]) && (d[key] as! NSNumber).boolValue }
    static func integer(_ v: Any?, _ name: String) throws -> Int {
        guard let n = v as? NSNumber, !isBool(n) else { throw PatchError("ASAR_FORMAT", "Invalid integer field: \(name)") }
        let d = n.doubleValue
        guard d >= 0, d <= 9007199254740991, d == d.rounded() else { throw PatchError("ASAR_FORMAT", "Invalid integer field: \(name)") }
        return n.intValue
    }
    static func size(_ d: NSDictionary) throws -> Int { try integer(d["size"], "size") }
    static func offset(_ d: NSDictionary) throws -> Int {
        guard let s = d["offset"] as? String, !s.isEmpty, s.utf8.allSatisfy({ (48...57).contains($0) }), let n = Int(s)
        else { throw PatchError("ASAR_FORMAT", "Invalid ASAR offset.") }
        return n
    }
    static func checkName(_ s: String) throws {
        if s.isEmpty || s == "." || s == ".." || s.contains("/") || s.contains("\\") || s.contains("\0") {
            throw PatchError("ASAR_FORMAT", "Unsupported ASAR filename.")
        }
    }

    // MARK: integrity
    static func validateIntegrity(_ d: NSDictionary, size: Int) throws -> Int {
        guard let raw = d["integrity"] else { return 0 }
        guard let i = raw as? NSDictionary, i["algorithm"] as? String == "SHA256", Hash.isHex64(i["hash"]) else {
            throw PatchError("ASAR_FORMAT", "Unsupported ASAR integrity algorithm or hash.")
        }
        let n = try integer(i["blockSize"], "blockSize")
        guard n >= 1, n <= Int(Int32.max) else { throw PatchError("ASAR_FORMAT", "Unsupported ASAR integrity block size.") }
        guard let blocks = i["blocks"] as? [Any] else { throw PatchError("ASAR_FORMAT", "Malformed ASAR integrity blocks.") }
        let expected = size / n + (size % n == 0 ? 0 : 1)
        let trailingEmpty = size % n == 0 && blocks.count == expected + 1 &&
            (blocks.last as? String)?.lowercased() == emptyHash
        guard blocks.count == expected || trailingEmpty else { throw PatchError("ASAR_FORMAT", "Malformed ASAR integrity block count.") }
        guard blocks.allSatisfy(Hash.isHex64) else { throw PatchError("ASAR_FORMAT", "Malformed ASAR integrity block hash.") }
        return n
    }
    static func makeIntegrity(_ b: Data, block: Int) -> NSMutableDictionary {
        var blocks: [String] = []
        var p = 0
        while p < b.count { let len = min(block, b.count - p); blocks.append(Hash.hex(b[b.startIndex + p ..< b.startIndex + p + len])); p += len }
        if b.isEmpty { blocks.append(emptyHash) }
        return ["algorithm": "SHA256", "hash": Hash.hex(b), "blockSize": block, "blocks": blocks]
    }
    static func verifyIntegrity(_ node: NSDictionary, _ b: Data) throws {
        let block = try validateIntegrity(node, size: b.count)
        if block == 0 { return }
        let old = node["integrity"] as! NSDictionary, fresh = makeIntegrity(b, block: block)
        guard (old["hash"] as! String).lowercased() == fresh["hash"] as! String else {
            throw PatchError("ASAR_INTEGRITY", "ASAR integrity check failed.")
        }
        let x = old["blocks"] as! [String], y = fresh["blocks"] as! [String]
        if b.isEmpty && x.isEmpty { return }
        for (i, h) in y.enumerated() where x[i].lowercased() != h { throw PatchError("ASAR_INTEGRITY", "ASAR block hash mismatch.") }
    }

    // MARK: archive
    final class Archive {
        let root: NSMutableDictionary
        let files: NSMutableDictionary
        let dataStart: Int
        let dataLength: Int
        let headerHash: String
        private let handle: FileHandle

        init(_ url: URL) throws {
            handle = try FileHandle(forReadingFrom: url)
            let total = Int(try handle.seekToEnd())
            try handle.seek(toOffset: 0)
            guard let first = try handle.read(upToCount: 16), first.count == 16 else { throw PatchError("ASAR_FORMAT", "Truncated ASAR.") }
            func u32(_ at: Int) -> Int { Int(first.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: at, as: UInt32.self).littleEndian }) }
            let a = u32(0), h = u32(4), p = u32(8), n = u32(12)
            let aligned = (n + 3) & ~3
            guard a == 4, h >= 8, h <= Asar.maxHeader, p == h - 4, h == 8 + aligned, 8 + h <= total else {
                throw PatchError("ASAR_FORMAT", "Unsupported or truncated ASAR Pickle header.")
            }
            guard let json = try handle.read(upToCount: n), json.count == n else { throw PatchError("ASAR_FORMAT", "Truncated ASAR header.") }
            headerHash = Hash.hex(json)
            let pad = aligned - n > 0 ? (try handle.read(upToCount: aligned - n) ?? Data()) : Data()
            guard pad.count == aligned - n, pad.allSatisfy({ $0 == 0 }) else { throw PatchError("ASAR_FORMAT", "Invalid ASAR padding.") }
            guard let r = try JSONSerialization.jsonObject(with: json, options: [.mutableContainers]) as? NSMutableDictionary,
                  let f = r["files"] as? NSMutableDictionary else { throw PatchError("ASAR_FORMAT", "Unsupported ASAR JSON.") }
            root = r; files = f
            dataStart = 8 + h; dataLength = total - dataStart
            try Archive.walk(f, length: dataLength, depth: 0)
        }
        deinit { try? handle.close() }

        static func walk(_ files: NSDictionary, length: Int, depth: Int) throws {
            guard depth <= 100 else { throw PatchError("ASAR_FORMAT", "Unsupported ASAR directory depth.") }
            for (k, v) in files {
                guard let key = k as? String, let n = v as? NSDictionary else { throw PatchError("ASAR_FORMAT", "Unsupported ASAR JSON object.") }
                try Asar.checkName(key)
                if n["unpacked"] != nil && !Asar.isBool(n["unpacked"]) { throw PatchError("ASAR_FORMAT", "Unsupported unpacked flag.") }
                if n["executable"] != nil && !Asar.isBool(n["executable"]) { throw PatchError("ASAR_FORMAT", "Unsupported executable flag.") }
                if let sub = n["files"] {
                    if n["offset"] != nil || n["size"] != nil || n["link"] != nil || n["integrity"] != nil { throw PatchError("ASAR_FORMAT", "Ambiguous ASAR directory.") }
                    guard let d = sub as? NSDictionary else { throw PatchError("ASAR_FORMAT", "Unsupported ASAR directory.") }
                    try walk(d, length: length, depth: depth + 1)
                } else if n["link"] != nil {
                    if n["offset"] != nil || n["size"] != nil || n["integrity"] != nil || (n["link"] as? String ?? "").isEmpty {
                        throw PatchError("ASAR_FORMAT", "Ambiguous ASAR link.")
                    }
                } else {
                    let size = try Asar.size(n)
                    if Asar.isTrue(n, "unpacked") {
                        if n["offset"] != nil { throw PatchError("ASAR_FORMAT", "Ambiguous unpacked file.") }
                    } else {
                        let off = try Asar.offset(n)
                        if off > length || size > length - off { throw PatchError("ASAR_FORMAT", "ASAR file extends beyond archive.") }
                    }
                    _ = try Asar.validateIntegrity(n, size: size)
                }
            }
        }

        func find(_ path: String) -> NSMutableDictionary? {
            var current: NSMutableDictionary = root
            for part in path.split(separator: "/", omittingEmptySubsequences: false) {
                guard let f = current["files"] as? NSMutableDictionary, let child = f[String(part)] as? NSMutableDictionary else { return nil }
                current = child
            }
            return current
        }
        func read(_ node: NSDictionary?) throws -> Data {
            guard let node, !Asar.isTrue(node, "unpacked"), node["link"] == nil, node["files"] == nil else {
                throw PatchError("ASAR_FORMAT", "Expected packed ASAR file.")
            }
            let len = try Asar.size(node)
            guard len <= Asar.maxFile else { throw PatchError("ASAR_FORMAT", "ASAR metadata file too large.") }
            try handle.seek(toOffset: UInt64(dataStart + (try Asar.offset(node))))
            let d = try handle.read(upToCount: len) ?? Data()
            guard d.count == len else { throw PatchError("ASAR_FORMAT", "Truncated file.") }
            return d
        }
        func readPackage(_ path: String) throws -> NSMutableDictionary {
            let node = find(path)
            let data = try read(node)
            try Asar.verifyIntegrity(node!, data)
            var text = String(decoding: data, as: UTF8.self)
            if text.hasPrefix("\u{feff}") { text.removeFirst() }
            guard let d = try JSONSerialization.jsonObject(with: Data(text.utf8), options: [.mutableContainers]) as? NSMutableDictionary else {
                throw PatchError("ASAR_FORMAT", "Invalid package.json.")
            }
            return d
        }
        func copyData(to out: FileHandle) throws {
            try handle.seek(toOffset: UInt64(dataStart))
            while let chunk = try handle.read(upToCount: 4 << 20), !chunk.isEmpty { try out.write(contentsOf: chunk) }
        }
        func dataHash() throws -> String {
            try handle.seek(toOffset: UInt64(dataStart))
            var sha = SHA256()
            while let chunk = try handle.read(upToCount: 4 << 20), !chunk.isEmpty { sha.update(data: chunk) }
            return sha.finalize().map { String(format: "%02x", $0) }.joined()
        }
        func hasReserved() -> Bool {
            files.allKeys.contains { k in
                let s = (k as? String ?? "").lowercased()
                return s == "ymuc" || s == Asar.bootstrapCjs || s == Asar.bootstrapMjs
            }
        }
    }

    static func normalizeMain(_ raw: Any?) throws -> String {
        guard var main = raw as? String, !main.isEmpty else { throw PatchError("ASAR_FORMAT", "Missing app entry point.") }
        main = main.replacingOccurrences(of: "\\", with: "/")
        while main.hasPrefix("./") { main.removeFirst(2) }
        for part in main.split(separator: "/", omittingEmptySubsequences: false) { try checkName(String(part)) }
        return main
    }

    /// Returns "commonjs" or "module"; refuses archives that are not Yandex Music.
    static func entryType(_ a: Archive, _ pkg: NSDictionary, _ main: String) throws -> String {
        guard let name = pkg["name"] as? String, recognizedNames.contains(name.lowercased()) else {
            throw PatchError("NOT_YANDEX_MUSIC", "Archive package is not recognized as Yandex Music.")
        }
        guard let n = a.find(main), n["offset"] != nil, !isTrue(n, "unpacked") else {
            throw PatchError("ASAR_FORMAT", "Unsupported or unpacked app entry point: \(main)")
        }
        let ext = (main as NSString).pathExtension.lowercased()
        if ext == "cjs" { return "commonjs" }
        if ext == "mjs" { return "module" }
        guard ext == "js" else { throw PatchError("ASAR_FORMAT", "Unsupported app entry extension: \(ext)") }
        var type: Any? = pkg["type"]
        let dirs = main.split(separator: "/").map(String.init)
        var folder = ""
        for d in dirs.dropLast() {
            folder += d + "/"
            if a.find(folder + "package.json") != nil { type = try a.readPackage(folder + "package.json")["type"] }
        }
        if type == nil || (type as? String) == "commonjs" { return "commonjs" }
        if (type as? String) == "module" { return "module" }
        throw PatchError("ASAR_FORMAT", "Unknown package module format.")
    }

    static func json(_ obj: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes, .sortedKeys])
    }

    static func headerBytes(_ root: NSDictionary) throws -> (bytes: Data, json: Data) {
        let json = try json(root)
        let aligned = (json.count + 3) & ~3
        let length = 8 + aligned
        guard length <= maxHeader else { throw PatchError("ASAR_FORMAT", "ASAR header exceeds size limit.") }
        var out = Data(capacity: 8 + length)
        for v in [UInt32(4), UInt32(length), UInt32(length - 4), UInt32(json.count)] { withUnsafeBytes(of: v.littleEndian) { out.append(contentsOf: $0) } }
        out.append(json)
        out.append(Data(repeating: 0, count: aligned - json.count))
        return (out, json)
    }

    struct BuildResult { let asarHash: String; let headerHash: String; let originalHash: String }

    /// Builds a patched copy of `source` at `target` with the payload under /ymuc.
    static func build(source: URL, target: URL, payload: URL) throws -> BuildResult {
        let fm = FileManager.default
        guard fm.fileExists(atPath: payload.appendingPathComponent("loader.cjs").path) else {
            throw PatchError("PAYLOAD_MISSING", "payload/loader.cjs not found.")
        }
        let originalHash = try Hash.file(source)
        let a = try Archive(source)
        if a.hasReserved() { throw PatchError("ALREADY_PATCHED", "Archive already contains reserved mod names.") }
        let pkg = try a.readPackage("package.json")
        let entry = try normalizeMain(pkg["main"])
        let type = try entryType(a, pkg, entry)
        let bootstrap = type == "module" ? bootstrapMjs : bootstrapCjs
        let literal = String(decoding: try json(["./" + entry]), as: UTF8.self).dropFirst().dropLast()
        let invoke = "try { require('./ymuc/loader.cjs').install(); } catch (error) { console.error('[YMUC] loader failed:', error); }\n"
        let code: String
        if type == "module" {
            code = "import { createRequire } from 'node:module';\nimport { pathToFileURL } from 'node:url';\nimport { dirname, resolve } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nconst require = createRequire(import.meta.url);\n" +
                invoke + "await import(pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), \(literal))).href);\n"
        } else {
            code = "'use strict';\n" + invoke + "module.exports = require('node:module')._load(require.resolve(\(literal)), null, true);\n"
        }
        pkg["main"] = bootstrap
        let previous = a.find("package.json")!
        var block = try validateIntegrity(previous, size: try size(previous))
        if block == 0 { block = defaultBlock }

        var additions: [(Data, NSMutableDictionary)] = []
        var offset = a.dataLength
        func add(_ bytes: Data, _ block: Int, _ existing: NSMutableDictionary?) -> NSMutableDictionary {
            let n = existing ?? NSMutableDictionary()
            n["size"] = bytes.count
            n["offset"] = String(offset)
            n["integrity"] = makeIntegrity(bytes, block: block)
            additions.append((bytes, n)); offset += bytes.count
            return n
        }
        _ = add(try json(pkg), block, previous)
        a.files[bootstrap] = add(Data(code.utf8), defaultBlock, nil)
        let payloadFiles = NSMutableDictionary()
        a.files["ymuc"] = NSMutableDictionary(dictionary: ["files": payloadFiles])
        var total = 0
        func addDir(_ dir: URL, _ into: NSMutableDictionary, _ depth: Int) throws {
            guard depth <= 32 else { throw PatchError("PAYLOAD", "Payload directory depth exceeds limit.") }
            let names = try fm.contentsOfDirectory(atPath: dir.path).filter { $0 != ".DS_Store" }.sorted()
            var seen = Set<String>()
            for name in names {
                try checkName(name)
                guard seen.insert(name.lowercased()).inserted else { throw PatchError("PAYLOAD", "Ambiguous payload filename.") }
                let url = dir.appendingPathComponent(name)
                let attrs = try fm.attributesOfItem(atPath: url.path)
                let kind = attrs[.type] as? FileAttributeType
                if kind == .typeSymbolicLink { throw PatchError("PAYLOAD", "Payload contains a symbolic link.") }
                if kind == .typeDirectory {
                    let sub = NSMutableDictionary()
                    into[name] = NSMutableDictionary(dictionary: ["files": sub])
                    try addDir(url, sub, depth + 1)
                } else {
                    let bytes = try Data(contentsOf: url)
                    total += bytes.count
                    guard bytes.count <= maxFile, total <= 256 << 20 else { throw PatchError("PAYLOAD", "Payload exceeds size limit.") }
                    into[name] = add(bytes, defaultBlock, nil)
                }
            }
        }
        try addDir(payload, payloadFiles, 0)

        let header = try headerBytes(a.root)
        guard fm.createFile(atPath: target.path, contents: nil) else { throw PatchError("WRITE", "Cannot create staged archive.") }
        let out = try FileHandle(forWritingTo: target)
        do {
            try out.write(contentsOf: header.bytes)
            try a.copyData(to: out)
            for (bytes, _) in additions { try out.write(contentsOf: bytes) }
            try out.synchronize(); try out.close()
        } catch { try? out.close(); throw error }

        // Independent verification of the staged archive.
        let staged = try Archive(target)
        guard staged.dataLength == offset else { throw PatchError("VERIFY", "Staged ASAR length mismatch.") }
        guard staged.headerHash == Hash.hex(header.json) else { throw PatchError("VERIFY", "Staged header hash mismatch.") }
        let p = try staged.readPackage("package.json")
        guard p["main"] as? String == bootstrap else { throw PatchError("VERIFY", "Staged entry point mismatch.") }
        let check = FileHandle(forReadingAtPath: target.path)!
        defer { try? check.close() }
        let srcCheck = FileHandle(forReadingAtPath: source.path)!
        defer { try? srcCheck.close() }
        // Original data region must be byte-identical.
        try srcCheck.seek(toOffset: UInt64(a.dataStart)); try check.seek(toOffset: UInt64(staged.dataStart))
        var remaining = a.dataLength
        while remaining > 0 {
            let n = min(4 << 20, remaining)
            guard let x = try srcCheck.read(upToCount: n), let y = try check.read(upToCount: n), x == y, x.count == n else {
                throw PatchError("VERIFY", "Original ASAR data changed during copy.")
            }
            remaining -= n
        }
        for (bytes, node) in additions {
            try check.seek(toOffset: UInt64(staged.dataStart + (try Asar.offset(node))))
            let d = try check.read(upToCount: bytes.count) ?? Data()
            try verifyIntegrity(node, d)
            guard d == bytes else { throw PatchError("VERIFY", "Staged payload mismatch.") }
        }
        return BuildResult(asarHash: try Hash.file(target), headerHash: staged.headerHash, originalHash: originalHash)
    }
}
