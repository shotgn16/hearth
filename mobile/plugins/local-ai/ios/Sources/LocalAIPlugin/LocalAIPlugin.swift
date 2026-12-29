import Capacitor
import Foundation
import Security
import UIKit
import UniformTypeIdentifiers
import WebKit

/// Download, keep and run AI models on this phone. Two kinds of page can use it:
///
///  - the app's own pages (mobile/www), through Capacitor: everything below
///  - the Hearth you connected to, through window.webkit.messageHandlers.hearthPhone: only run the chosen model, and
///    leave a summary for asking questions away from home (see remote). It can't download, remove or import models,
///    change settings, or read the summary back.
@objc(LocalAIPlugin)
public class LocalAIPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "LocalAIPlugin"
    public let jsName = "LocalAI"
    public let pluginMethods: [CAPPluginMethod] = [
        "trust", "getConfig", "setConfig", "getSummary", "clearSummary",
        "info", "setToken", "list", "download", "remove", "importModel", "loadModel", "generate", "stop", "unload"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let store = ModelStore()
    private let runner = Runner()
    private let summary = Summary()
    private let settings = UserDefaults.standard
    private var picking: CAPPluginCall?

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(leaving), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(returning), name: UIApplication.willEnterForegroundNotification, object: nil)
        DispatchQueue.main.async { [weak self] in
            guard let self, let pages = self.bridge?.webView?.configuration.userContentController else { return }
            pages.removeScriptMessageHandler(forName: "hearthPhone")
            pages.add(PageMessages { [weak self] in self?.remote($0) }, name: "hearthPhone")
        }
    }

    // MARK: who may use it

    /// Hearth can be at any address, so every web address opens in the app rather than in Safari.
    @objc override public func shouldOverrideLoad(_ action: WKNavigationAction) -> NSNumber? {
        ["http", "https"].contains(action.request.url?.scheme ?? "") ? false : nil
    }

    /// Runs work only if one of the app's own pages is showing.
    private func app(_ call: CAPPluginCall, _ work: @escaping () -> Void) {
        DispatchQueue.main.async { [self] in
            guard let page = bridge?.webView?.backForwardList.currentItem?.url ?? bridge?.webView?.url, let own = bridge?.config.localURL,
                  page.scheme == own.scheme, page.host == own.host, page.port == own.port else {
                call.reject("Only the Hearth app's own screens can do this.")
                return
            }
            work()
        }
    }

    /// The Hearth being opened (its address, e.g. http://192.168.1.20:8484) may use hearthPhone.
    @objc func trust(_ call: CAPPluginCall) {
        app(call) { [self] in
            settings.set((call.getArray("origins") ?? []).compactMap { $0 as? String }, forKey: "hearth.trusted")
            call.resolve()
        }
    }

    private static func address(_ o: WKSecurityOrigin) -> String {
        let port = o.port == 0 || (o.protocol == "http" && o.port == 80) || (o.protocol == "https" && o.port == 443) ? "" : ":\(o.port)"
        return "\(o.protocol)://\(o.host)\(port)"
    }

    /// One request from Hearth's own page: {id, method, params} -> {id, result} | {id, error}, and {text} while writing.
    private func remote(_ message: WKScriptMessage) {
        let origin = Self.address(message.frameInfo.securityOrigin)
        guard message.frameInfo.isMainFrame, (settings.stringArray(forKey: "hearth.trusted") ?? []).contains(origin),
              let data = (message.body as? String)?.data(using: .utf8),
              let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        let frame = message.frameInfo
        let send: ([String: Any]) -> Void = { [weak self] o in
            guard let d = try? JSONSerialization.data(withJSONObject: o), let json = String(data: d, encoding: .utf8) else { return }
            DispatchQueue.main.async {
                self?.bridge?.webView?.callAsyncJavaScript("if (window.__hearthPhone) window.__hearthPhone(m)", arguments: ["m": json], in: frame, in: .page, completionHandler: nil)
            }
        }
        let id = m["id"] as? Int ?? 0
        let p = m["params"] as? [String: Any] ?? [:]
        let reply = Reply(done: { send(["id": id, "result": $0]) }, failed: { send(["id": id, "error": $0]) }, text: { send(["text": $0]) })
        switch m["method"] as? String {
        case "info":
            Task {
                let ready = await store.list().filter { $0["state"] as? String == "ready" }
                    .map { ["id": $0["id"] ?? "", "name": $0["name"] ?? "", "size": $0["size"] ?? 0] }
                reply.done(about().merging(["config": config(), "models": ready]) { $1 })
            }
        case "loadModel": loadModel(p, reply)
        case "generate": generate(p, reply)
        case "stop": runner.stop(); reply.done([:])
        case "unload": Task { await runner.unload(); reply.done([:]) }
        case "saveSummary":
            guard config()["summary"] as? Bool == true else { reply.failed("Keeping a summary on this phone is switched off."); return }
            do {
                try summary.save(["origin": origin, "name": p["name"] as? String ?? "", "at": Int(Date().timeIntervalSince1970 * 1000), "text": p["text"] as? String ?? ""])
                reply.done([:])
            } catch { reply.failed(error.localizedDescription) }
        case "clearSummary": summary.clear(); reply.done([:])
        default: reply.failed("This version of the Hearth app can't do that. Please update it.")
        }
    }

    /// Where an answer goes: a Capacitor call, or Hearth's own page.
    private struct Reply {
        let done: ([String: Any]) -> Void
        let failed: (String) -> Void
        let text: ([String: Any]) -> Void
    }

    private func reply(_ call: CAPPluginCall) -> Reply {
        Reply(done: { call.resolve($0) }, failed: { call.reject($0) }, text: { [weak self] in self?.notifyListeners("text", data: $0) })
    }

    private static func options(_ call: CAPPluginCall) -> [String: Any] { (call.options as? [String: Any]) ?? [:] }

    // MARK: choices and the summary

    private func config() -> [String: Any] {
        guard let d = settings.data(forKey: "hearth.ai") else { return [:] }
        return ((try? JSONSerialization.jsonObject(with: d)) as? [String: Any]) ?? [:]
    }

    @objc func getConfig(_ call: CAPPluginCall) { app(call) { [self] in call.resolve(config()) } }

    /// Which model to use and how to run it. Switching the summary off deletes it.
    @objc func setConfig(_ call: CAPPluginCall) {
        app(call) { [self] in
            if let d = try? JSONSerialization.data(withJSONObject: Self.options(call)) { settings.set(d, forKey: "hearth.ai") }
            if config()["summary"] as? Bool != true { summary.clear() }
            call.resolve()
        }
    }

    @objc func getSummary(_ call: CAPPluginCall) {
        app(call) { [self] in call.resolve(["summary": summary.read() as Any? ?? NSNull()]) }
    }

    @objc func clearSummary(_ call: CAPPluginCall) { app(call) { [self] in summary.clear(); call.resolve() } }

    @objc private func leaving() {
        runner.pause(true)
        // A few seconds to finish the step in hand before iOS suspends Hearth.
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(task) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { UIApplication.shared.endBackgroundTask(task) }
    }

    @objc private func returning() { runner.pause(false) }

    // MARK: about this phone

    private static var threads: Int { max(2, min(4, ProcessInfo.processInfo.activeProcessorCount - 2)) }

    private func about() -> [String: Any] {
        ["platform": "ios", "memory": ProcessInfo.processInfo.physicalMemory, "gguf": true, "litertlm": true, "threads": Self.threads]
    }

    @objc func info(_ call: CAPPluginCall) {
        app(call) { [self] in call.resolve(about().merging(["free": store.freeSpace, "token": Token.get() != nil]) { $1 }) }
    }

    @objc func setToken(_ call: CAPPluginCall) {
        app(call) {
            Token.set((call.getString("token") ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
            call.resolve()
        }
    }

    // MARK: models on this phone

    @objc func list(_ call: CAPPluginCall) {
        app(call) { [self] in
            Task { call.resolve(["models": await store.list(), "free": store.freeSpace]) }
        }
    }

    @objc func download(_ call: CAPPluginCall) {
        guard let model = call.getObject("model") else { call.reject("No model given."); return }
        let wifiOnly = call.getBool("wifiOnly") ?? true
        app(call) { [self] in
            Task {
                do { try await store.download(model, token: Token.get(), wifiOnly: wifiOnly); call.resolve() } catch { call.reject(error.localizedDescription) }
            }
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        app(call) { [self] in
            Task {
                do { await runner.unload(only: id); try await store.remove(id); call.resolve() } catch { call.reject(error.localizedDescription) }
            }
        }
    }

    @objc func importModel(_ call: CAPPluginCall) {
        app(call) { [self] in
            picking = call
            let types = [UTType(filenameExtension: "gguf"), UTType(filenameExtension: "litertlm"), .data].compactMap { $0 }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types)
            picker.delegate = self
            bridge?.viewController?.present(picker, animated: true)
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        picking?.resolve(["cancelled": true])
        picking = nil
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = picking, let url = urls.first else { return }
        picking = nil
        do { call.resolve(["id": try store.importFile(url)]) } catch { call.reject(error.localizedDescription) }
    }

    // MARK: run a model

    @objc func loadModel(_ call: CAPPluginCall) { app(call) { [self] in loadModel(Self.options(call), reply(call)) } }

    private func loadModel(_ o: [String: Any], _ reply: Reply) {
        let id = o["id"] as? String ?? ""
        let context = max(1024, min(32768, (o["contextSize"] as? NSNumber)?.intValue ?? 4096))
        let wanted = (o["threads"] as? NSNumber)?.intValue ?? 0
        let threads = wanted > 0 ? min(16, wanted) : Self.threads
        let accelerator = o["accelerator"] as? String ?? "auto"
        Task {
            do {
                guard store.isReady(id) else {
                    throw ModelError("This model isn't on this device. Open AI models in the Hearth app to download it.")
                }
                let engine = try await runner.load(id: id, path: store.file(id).path, context: context, threads: threads, accelerator: accelerator)
                var out: [String: Any] = ["backend": engine.backend, "contextSize": engine.contextSize]
                for key in ["template", "bos", "eos", "description"] { out[key] = engine.info(key) }
                reply.done(out)
            } catch { reply.failed(error.localizedDescription) }
        }
    }

    @objc func generate(_ call: CAPPluginCall) { app(call) { [self] in generate(Self.options(call), reply(call)) } }

    private func generate(_ o: [String: Any], _ reply: Reply) {
        func number(_ key: String) -> NSNumber? { o[key] as? NSNumber }
        var r = ModelRequest()
        r.prompt = o["prompt"] as? String ?? ""
        r.messages = (o["messages"] as? [[String: Any]] ?? []).map { ($0["role"] as? String ?? "user", $0["content"] as? String ?? "") }
        r.thinking = o["thinking"] as? Bool ?? false
        r.maxTokens = number("maxTokens")?.intValue ?? 1024
        r.topK = number("topK")?.intValue ?? 40
        r.topP = number("topP")?.floatValue ?? 0.95
        r.temperature = number("temperature")?.floatValue ?? 0.6
        r.repeatPenalty = number("repeatPenalty")?.floatValue ?? 1.1
        let writer = Writer(request: number("request")?.intValue ?? 0) { reply.text($0) }
        let request = r
        Task {
            await MainActor.run { UIApplication.shared.isIdleTimerDisabled = true }
            do {
                let a = try await runner.generate(request) { writer.add($0, thinking: $1) }
                let (text, thinking) = writer.finish()
                reply.done(["text": text, "thinking": thinking, "reason": a.reason, "tokens": a.tokens,
                              "promptTokens": a.promptTokens, "promptMs": a.promptMs, "writeMs": a.writeMs])
            } catch { reply.failed(error.localizedDescription) }
            await MainActor.run { UIApplication.shared.isIdleTimerDisabled = false }
        }
    }

    @objc func stop(_ call: CAPPluginCall) { app(call) { [self] in runner.stop(); call.resolve() } }

    @objc func unload(_ call: CAPPluginCall) {
        app(call) { [self] in Task { await runner.unload(); call.resolve() } }
    }
}

/// Messages from web pages. Separate, because WebKit keeps a strong reference to it.
private final class PageMessages: NSObject, WKScriptMessageHandler {
    private let receive: (WKScriptMessage) -> Void
    init(_ receive: @escaping (WKScriptMessage) -> Void) { self.receive = receive }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) { receive(message) }
}

/// The short summary of your money kept for questions away from home (only if you switch it on).
/// iOS encrypts the file whenever the phone is locked, and it is never part of a backup.
private final class Summary {
    private var file: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("summary.json")
    }

    func save(_ value: [String: Any]) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: value).write(to: file, options: [.atomic, .completeFileProtection])
        var target = file
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try target.setResourceValues(values)
    }

    func read() -> [String: Any]? {
        guard let d = try? Data(contentsOf: file) else { return nil }
        return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
    }

    func clear() { try? FileManager.default.removeItem(at: file) }
}

/// Holds the one loaded model and lets one request run at a time.
private final class Runner {
    private let lock = NSLock()
    private var engine: ModelEngine?
    private var key = ""
    private var id = ""
    private var last: Task<Void, Never>?

    private func now() -> (ModelEngine?, String, String) {
        lock.lock(); defer { lock.unlock() }
        return (engine, key, id)
    }

    private func set(_ e: ModelEngine?, _ k: String, _ i: String) {
        lock.lock(); defer { lock.unlock() }
        engine = e; key = k; id = i
    }

    /// Runs `work` after everything asked for earlier has finished.
    private func inTurn<T>(_ work: @escaping () async throws -> T) async throws -> T {
        let task: Task<T, Error> = {
            lock.lock(); defer { lock.unlock() }
            let before = last
            let t = Task { await before?.value; return try await work() }
            last = Task { _ = await t.result }
            return t
        }()
        return try await task.value
    }

    func load(id: String, path: String, context: Int, threads: Int, accelerator: String) async throws -> ModelEngine {
        try await inTurn { [self] in
            let k = "\(id)|\(context)|\(threads)|\(accelerator)"
            let (old, oldKey, _) = now()
            if let old, oldKey == k { return old }
            set(nil, "", "")
            await old?.close()
            let e: ModelEngine
            if id.hasSuffix(".gguf") {
                e = try LlamaEngine(path: path, contextSize: context, threads: threads, accelerator: accelerator)
            } else {
                let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("litertlm")
                try? FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
                e = try await LiteRtEngine(path: path, cacheDir: cache.path, contextSize: context, threads: threads, accelerator: accelerator)
            }
            set(e, k, id)
            return e
        }
    }

    func generate(_ r: ModelRequest, onText: @escaping (String, Bool) -> Void) async throws -> ModelAnswer {
        try await inTurn { [self] in
            guard let e = now().0 else { throw ModelError("No model is loaded.") }
            return try await e.generate(r, onText: onText)
        }
    }

    func unload(only wanted: String? = nil) async {
        if let wanted, now().2 != wanted { return }
        stop()
        try? await inTurn { [self] in
            let (e, _, _) = now()
            set(nil, "", "")
            await e?.close()
        }
    }

    func stop() { now().0?.stop() }
    func pause(_ paused: Bool) { now().0?.pause(paused) }
}

/// Collects the answer and sends it to the screen a few times a second (not per word, which is slow).
private final class Writer {
    private let lock = NSLock()
    private let request: Int
    private let send: ([String: Any]) -> Void
    private var text = "", thinking = "", newText = "", newThinking = ""
    private var last = Date.distantPast

    init(request: Int, send: @escaping ([String: Any]) -> Void) { self.request = request; self.send = send }

    func add(_ s: String, thinking thought: Bool) {
        lock.lock(); defer { lock.unlock() }
        if thought { thinking += s; newThinking += s } else { text += s; newText += s }
        if Date().timeIntervalSince(last) > 0.15 { flush() }
    }

    private func flush() {
        last = Date()
        send(["request": request, "text": newText, "thinking": newThinking])
        newText = ""; newThinking = ""
    }

    func finish() -> (String, String) {
        lock.lock(); defer { lock.unlock() }
        flush()
        return (text, thinking)
    }
}

/// The optional Hugging Face access token, kept in the iPhone's keychain.
private enum Token {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.shotgn16.hearth.huggingface"
    ]

    static func get() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func set(_ token: String) {
        SecItemDelete(query as CFDictionary)
        guard !token.isEmpty else { return }
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
    }
}
