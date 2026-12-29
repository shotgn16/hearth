import Capacitor
import CryptoKit
import Foundation
import LocalAuthentication
import Security
import UIKit

/// Hearth's data on this phone, when Hearth runs here without a server (mobile/www/phone-hearth.js).
///
/// One random 256-bit key encrypts everything. That key is itself kept only in locked form: once with a key made from
/// your password, and (if you like) once in the iPhone's keychain, which only gives it back after Face ID, Touch ID or
/// your passcode. While Hearth is unlocked the key is in memory; it's dropped when Hearth locks.
///
/// Only the app's own pages can use this, never the page of a Hearth server the app is connected to.
@objc(VaultPlugin)
public class VaultPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VaultPlugin"
    public let jsName = "HearthVault"
    public let pluginMethods: [CAPPluginMethod] = [
        "status", "create", "unlock", "changePassword", "lock", "setLockAfter", "destroy", "setQuick", "unlockQuick",
        "read", "commit", "saveFile", "openUrl", "http"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let io = DispatchQueue(label: "hearth.vault", qos: .userInitiated)
    private var key: Data?                // used only on `io`
    private var store: Store?
    private var lockAfter: TimeInterval = 5 * 60
    private var left: TimeInterval?
    private let wrong = "That password isn't right."

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(leaving), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(returning), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    @objc private func leaving() {
        left = ProcessInfo.processInfo.systemUptime
        // A few seconds to finish a save before iOS suspends Hearth
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(task) }
        io.async { DispatchQueue.main.async { UIApplication.shared.endBackgroundTask(task) } }
    }

    @objc private func returning() {
        guard let since = left else { return }
        left = nil
        let away = ProcessInfo.processInfo.systemUptime - since
        io.async { [self] in if away >= lockAfter { lockNow() } }
    }

    private let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("hearth", isDirectory: true)
    private var keys: URL { dir.appendingPathComponent("keys") }
    private var exists: Bool { FileManager.default.fileExists(atPath: keys.path) }

    /// Runs work in the background, if one of the app's own pages asked for it.
    private func app(_ call: CAPPluginCall, _ work: @escaping () throws -> Void) {
        DispatchQueue.main.async { [self] in
            guard let page = bridge?.webView?.backForwardList.currentItem?.url ?? bridge?.webView?.url, let own = bridge?.config.localURL,
                  page.scheme == own.scheme, page.host == own.host, page.port == own.port else {
                call.reject("Only the Hearth app's own screens can do this.")
                return
            }
            io.async { do { try work() } catch { call.reject(error.localizedDescription) } }
        }
    }

    // MARK: locking and unlocking

    private func readKeys() throws -> [String: Any] {
        guard let o = try JSONSerialization.jsonObject(with: Data(contentsOf: keys)) as? [String: Any] else { throw VaultError("Hearth's key file can't be read.") }
        return o
    }

    private func writeKeys(_ o: [String: Any]) throws {
        try JSONSerialization.data(withJSONObject: o).write(to: keys, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private func opened() throws -> (Store, Data) {
        guard let store, let key else { throw VaultError("Hearth is locked.") }
        return (store, key)
    }

    private func unlocked(_ dataKey: Data) throws {
        store = try Store(dir: dir.appendingPathComponent("data", isDirectory: true), dataKey: dataKey)
        key = dataKey
    }

    private func lockNow() {
        key?.resetBytes(in: 0..<(key?.count ?? 0))
        key = nil
        store = nil
    }

    private func state() -> [String: Any] {
        guard let store, let key else { return ["unlocked": false] }
        return ["unlocked": true, "secret": Store.derive(key, "hearth:app:v1").map { String(format: "%02x", $0) }.joined(), "size": store.size, "pieces": store.count]
    }

    @objc func status(_ call: CAPPluginCall) {
        app(call) { [self] in
            var o = state()
            o["platform"] = "ios"; o["exists"] = exists; o["canQuick"] = Quick.available; o["quick"] = false
            if exists { let k = try readKeys(); o["quick"] = k["quick"] as? Bool ?? false; o["kdf"] = k["kdf"] }
            call.resolve(o)
        }
    }

    private func kek(_ call: CAPPluginCall) throws -> SymmetricKey {
        guard let d = Data(base64Encoded: call.getString("kek") ?? ""), d.count == 32 else { throw VaultError(wrong) }
        return SymmetricKey(data: d)
    }

    /// A new, empty vault. kek: the key made from the password (32 bytes); kdf: how it was made.
    @objc func create(_ call: CAPPluginCall) {
        app(call) { [self] in
            if exists { throw VaultError("Hearth is already set up on this phone.") }
            try? FileManager.default.removeItem(at: dir)      // leftovers no key can open
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            var folder = dir, values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
            let k = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
            try unlocked(k)
            try writeKeys(["v": 1, "kdf": call.getObject("kdf") ?? [:], "password": Store.seal(kek(call), "password", k).base64EncodedString()])
            call.resolve(state())
        }
    }

    @objc func unlock(_ call: CAPPluginCall) {
        app(call) { [self] in
            guard let sealed = Data(base64Encoded: try readKeys()["password"] as? String ?? ""),
                  let k = try? Store.unseal(kek(call), "password", sealed) else { throw VaultError(wrong) }
            try unlocked(k)
            call.resolve(state())
        }
    }

    @objc func changePassword(_ call: CAPPluginCall) {
        app(call) { [self] in
            let (_, k) = try opened()
            var o = try readKeys()
            o["kdf"] = call.getObject("kdf") ?? [:]
            o["password"] = try Store.seal(kek(call), "password", k).base64EncodedString()
            try writeKeys(o)
            call.resolve()
        }
    }

    @objc func lock(_ call: CAPPluginCall) { app(call) { [self] in lockNow(); call.resolve() } }

    @objc func setLockAfter(_ call: CAPPluginCall) {
        app(call) { [self] in lockAfter = TimeInterval(call.getInt("minutes") ?? 5) * 60; call.resolve() }
    }

    @objc func destroy(_ call: CAPPluginCall) {
        app(call) { [self] in
            lockNow()
            Quick.remove()
            try? FileManager.default.removeItem(at: dir)
            call.resolve()
        }
    }

    // MARK: Face ID, Touch ID or passcode

    @objc func setQuick(_ call: CAPPluginCall) {
        app(call) { [self] in
            let (_, k) = try opened()
            var o = try readKeys()
            let on = call.getBool("on") ?? false
            if on { try Quick.save(k) } else { Quick.remove() }
            o["quick"] = on
            try writeKeys(o)
            call.resolve()
        }
    }

    @objc func unlockQuick(_ call: CAPPluginCall) {
        app(call) { [self] in
            switch Quick.read() {
            case .success(let k): try unlocked(k); call.resolve(state())
            case .failure(let e):
                if e.gone { var o = try readKeys(); o["quick"] = false; try writeKeys(o) }
                call.reject(e.text)
            }
        }
    }

    // MARK: the database

    @objc func read(_ call: CAPPluginCall) {
        app(call) { [self] in call.resolve(["data": try opened().0.read(call.getInt("i") ?? 0).base64EncodedString()]) }
    }

    @objc func commit(_ call: CAPPluginCall) {
        app(call) { [self] in
            var changed: [Int: Data] = [:]
            for c in (call.getArray("chunks") ?? []).compactMap({ $0 as? [String: Any] }) {
                guard let i = (c["i"] as? NSNumber)?.intValue, let d = Data(base64Encoded: c["data"] as? String ?? "") else { throw VaultError("That change was incomplete.") }
                changed[i] = d
            }
            try opened().0.commit(size: call.getInt("size") ?? 0, count: call.getInt("pieces") ?? 0, changed: changed)
            call.resolve()
        }
    }

    // MARK: files and links

    /// Save or share a file (a backup, a CSV, a receipt) with the iPhone's own share sheet.
    @objc func saveFile(_ call: CAPPluginCall) {
        app(call) { [self] in
            let name = (call.getString("name") ?? "hearth").replacingOccurrences(of: "/", with: "-")
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(name)
            guard let data = Data(base64Encoded: call.getString("data") ?? "") else { throw VaultError("The file couldn't be saved.") }
            try data.write(to: file, options: [.atomic, .completeFileProtection])
            DispatchQueue.main.async { [self] in
                guard let screen = bridge?.viewController else { return }
                let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                share.popoverPresentationController?.sourceView = screen.view
                share.popoverPresentationController?.sourceRect = CGRect(x: screen.view.bounds.midX, y: screen.view.bounds.midY, width: 0, height: 0)
                share.completionWithItemsHandler = { _, done, _, _ in
                    try? FileManager.default.removeItem(at: file)
                    call.resolve(["saved": done])
                }
                screen.present(share, animated: true)
            }
        }
    }

    @objc func openUrl(_ call: CAPPluginCall) {
        app(call) {
            guard let u = URL(string: call.getString("url") ?? ""), ["http", "https"].contains(u.scheme) else { throw VaultError("Hearth can only open web pages.") }
            DispatchQueue.main.async { UIApplication.shared.open(u); call.resolve() }
        }
    }

    // MARK: the internet: bank sync, Outlook, price checks

    @objc func http(_ call: CAPPluginCall) {
        app(call) {
            guard let url = URL(string: call.getString("url") ?? ""), ["http", "https"].contains(url.scheme) else { throw VaultError("That isn't a web address.") }
            var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 120)
            r.httpMethod = call.getString("method") ?? "GET"
            r.httpShouldHandleCookies = false
            for (k, v) in call.getObject("headers") ?? [:] { r.setValue("\(v)", forHTTPHeaderField: k) }
            if let b = call.getString("body") { r.httpBody = Data(base64Encoded: b) }
            let request = r, follow = Redirects(follow: call.getBool("follow") ?? true)
            Task {
                do {
                    let (data, response) = try await URLSession(configuration: .ephemeral).data(for: request, delegate: follow)
                    guard let h = response as? HTTPURLResponse else { throw VaultError("There was no answer.") }
                    var headers: [String: String] = [:]
                    for (k, v) in h.allHeaderFields { headers["\(k)".lowercased()] = "\(v)" }
                    headers["content-encoding"] = nil      // already unpacked
                    call.resolve(["status": h.statusCode, "headers": headers, "url": h.url?.absoluteString ?? url.absoluteString, "body": data.base64EncodedString()])
                } catch { call.reject(error.localizedDescription) }
            }
        }
    }
}

/// Follows a site to its new address, but never from a secure one to an insecure one, and never hands a sign-in to another site.
private final class Redirects: NSObject, URLSessionTaskDelegate {
    private let follow: Bool
    init(follow: Bool) { self.follow = follow }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? {
        guard follow, !(response.url?.scheme == "https" && request.url?.scheme != "https") else { return nil }
        var next = request
        if response.url?.host != request.url?.host { next.setValue(nil, forHTTPHeaderField: "Authorization") }
        return next
    }
}

/// The data key in the iPhone's keychain, given back only after Face ID, Touch ID or the passcode. It never leaves this phone.
private enum Quick {
    struct Problem: Error { let text: String; let gone: Bool }
    private static let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.shotgn16.hearth.vault"]

    static var available: Bool { LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) }

    static func save(_ key: Data) throws {
        remove()
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .userPresence, nil) else { throw VaultError("Set a passcode on this phone first.") }
        var q = item
        q[kSecValueData as String] = key
        q[kSecAttrAccessControl as String] = access
        let code = SecItemAdd(q as CFDictionary, nil)
        if code != errSecSuccess { throw VaultError("The iPhone didn't allow that (\(code)).") }
    }

    static func read() -> Result<Data, Problem> {
        var q = item, out: CFTypeRef?
        q[kSecReturnData as String] = true
        q[kSecUseOperationPrompt as String] = "Unlock Hearth"
        let code = SecItemCopyMatching(q as CFDictionary, &out)
        if code == errSecSuccess, let d = out as? Data { return .success(d) }
        if code == errSecUserCanceled { return .failure(Problem(text: "cancelled", gone: false)) }
        if code == errSecItemNotFound { return .failure(Problem(text: "Your phone's passcode has changed, so use your password this time. You can switch this on again in Settings.", gone: true)) }
        return .failure(Problem(text: "That didn't work. Use your password.", gone: false))
    }

    static func remove() { SecItemDelete(item as CFDictionary) }
}
