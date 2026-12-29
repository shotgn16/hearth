import CryptoKit
import Foundation

struct VaultError: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

/// Hearth's database on this phone, in encrypted pieces (AES-256-GCM). Only changed pieces are written.
///
/// Every save makes a new numbered index ("m12") naming the pieces it needs ("c3-12" is piece 3, written by save 12).
/// The previous save stays complete until the one after it, so losing power half-way always leaves a good copy.
/// (The Android app's Store.java is the same.)
final class Store {
    private let dir: URL
    private let key: SymmetricKey
    private var save: UInt64 = 0          // the save in use: 0 = nothing saved yet
    private(set) var size = 0
    private var pieces: [UInt64] = []     // which save wrote each piece
    var count: Int { pieces.count }

    init(dir: URL, dataKey: Data) throws {
        self.dir = dir
        key = SymmetricKey(data: Self.derive(dataKey, "hearth:store:v1"))
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let all = saves()
        for number in all.reversed() where load(number) { return }
        if !all.isEmpty { throw VaultError("The saved data can't be opened. Restore your latest backup.") }
    }

    static func derive(_ key: Data, _ label: String) -> Data {
        Data(HMAC<SHA256>.authenticationCode(for: Data(label.utf8), using: SymmetricKey(data: key)))
    }

    static func seal(_ key: SymmetricKey, _ name: String, _ data: Data) throws -> Data {
        // The name is checked too, so a piece can't be passed off as another one
        guard let out = try AES.GCM.seal(data, using: key, authenticating: Data(name.utf8)).combined else { throw VaultError("Encrypting failed.") }
        return out
    }

    static func unseal(_ key: SymmetricKey, _ name: String, _ data: Data) throws -> Data {
        try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: key, authenticating: Data(name.utf8))
    }

    private func names() -> [String] { (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] }
    private func saves() -> [UInt64] { names().filter { $0.hasPrefix("m") }.compactMap { UInt64($0.dropFirst()) }.sorted() }
    private func piece(_ i: Int, _ save: UInt64) -> String { "c\(i)-\(save)" }
    private func open(_ name: String) throws -> Data { try Self.unseal(key, name, Data(contentsOf: dir.appendingPathComponent(name))) }

    private struct Index: Codable { let size: Int; let pieces: [UInt64] }

    private func load(_ number: UInt64) -> Bool {
        guard let d = try? open("m\(number)"), let index = try? JSONDecoder().decode(Index.self, from: d) else { return false }
        for (i, p) in index.pieces.enumerated() { guard (try? open(piece(i, p))) != nil else { return false } }
        save = number; size = index.size; pieces = index.pieces
        return true
    }

    func read(_ i: Int) throws -> Data {
        guard pieces.indices.contains(i), let d = try? open(piece(i, pieces[i])) else { throw VaultError("The saved data can't be opened. Restore your latest backup.") }
        return d
    }

    static func write(_ data: Data, to url: URL) throws {
        // Encrypted by iOS as well, whenever the phone is locked after a restart
        try data.write(to: url, options: [.completeFileProtectionUntilFirstUserAuthentication])
        let h = try FileHandle(forWritingTo: url)
        try h.synchronize()
        try h.close()
    }

    /// Save the changed pieces of a database that is now `newSize` bytes long, in `count` pieces.
    func commit(size newSize: Int, count: Int, changed: [Int: Data]) throws {
        let number = save + 1
        var next = Array(pieces.prefix(count)) + Array(repeating: 0, count: max(0, count - pieces.count))
        for (i, data) in changed where next.indices.contains(i) {
            next[i] = number
            try Self.write(Self.seal(key, piece(i, number), data), to: dir.appendingPathComponent(piece(i, number)))
        }
        if next.contains(0) { throw VaultError("Part of the data is missing.") }
        let index = dir.appendingPathComponent("m\(number)"), tmp = dir.appendingPathComponent("saving")
        try Self.write(Self.seal(key, "m\(number)", JSONEncoder().encode(Index(size: newSize, pieces: next))), to: tmp)
        try? FileManager.default.removeItem(at: index)
        try FileManager.default.moveItem(at: tmp, to: index)
        // Remove everything that neither this save nor the one before it needs
        var keep: Set<String> = ["m\(number)", "m\(save)"]
        for (i, p) in next.enumerated() { keep.insert(piece(i, p)) }
        for (i, p) in pieces.enumerated() { keep.insert(piece(i, p)) }
        save = number; size = newSize; pieces = next
        for n in names() where !keep.contains(n) { try? FileManager.default.removeItem(at: dir.appendingPathComponent(n)) }
    }
}
