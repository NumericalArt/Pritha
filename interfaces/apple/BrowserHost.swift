import WebKit
#if os(macOS)
import AppKit
typealias HostView = NSView
#else
import UIKit
typealias HostView = UIView
#endif

private extension URL {
    var isWebPage: Bool {
        ["http", "https"].contains(scheme?.lowercased() ?? "") && host != nil && user == nil && password == nil
    }
    func sharesOrigin(with other: URL) -> Bool {
        func portOf(_ url: URL) -> Int { url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80) }
        return isWebPage && other.isWebPage && scheme?.lowercased() == other.scheme?.lowercased()
            && host?.lowercased() == other.host?.lowercased() && portOf(self) == portOf(other)
    }
}

@MainActor
private final class ShellMessages: NSObject, WKScriptMessageHandler {
    weak var host: BrowserHost?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        host?.receive(message)
    }
}

@MainActor
private final class BrowserDocument {
    let view: WKWebView
    var requestID = ""
    var requestedURL: URL?
    var failedURL: URL?
    var phase = "loading"
    var observations: [NSKeyValueObservation] = []
    init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: configuration)
        view.allowsBackForwardNavigationGestures = true
    }
}

@MainActor
final class BrowserHost: HostView, WKNavigationDelegate, WKUIDelegate {
    private let origin: URL
    private let failed: (String) -> Void
    private let shell: WKWebView
    private var documents: [String: BrowserDocument] = [:]
    private var active: String?
    private var unitRect = CGRect.zero

    init(url: URL, failed: @escaping (String) -> Void) {
        origin = url
        self.failed = failed
        let configuration = WKWebViewConfiguration()
        let messages = ShellMessages()
        configuration.userContentController.add(messages, name: "prithaBrowser")
        shell = WKWebView(frame: .zero, configuration: configuration)
        super.init(frame: .zero)
        messages.host = self
        shell.navigationDelegate = self
        shell.uiDelegate = self
        #if os(iOS)
        shell.scrollView.contentInsetAdjustmentBehavior = .never
        #endif
        addSubview(shell)
        shell.load(URLRequest(url: url))
    }

    required init?(coder: NSCoder) { nil }
    #if os(macOS)
    override var isFlipped: Bool { true }
    override func layout() { super.layout(); arrange() }
    #else
    override func layoutSubviews() { super.layoutSubviews(); arrange() }
    #endif

    private func arrange() {
        shell.frame = bounds
        guard let active, let view = documents[active]?.view else { return }
        let rect = CGRect(x: bounds.minX + unitRect.minX * bounds.width,
                          y: bounds.minY + unitRect.minY * bounds.height,
                          width: unitRect.width * bounds.width, height: unitRect.height * bounds.height)
            .intersection(bounds)
        view.frame = rect.isNull ? .zero : rect
    }

    // The operator enters the origin. Only application routes on that origin
    // may occupy the privileged shell. Agent documents have no message handler.
    private func isShellURL(_ url: URL) -> Bool {
        guard url.sharesOrigin(with: origin) else { return false }
        let first = url.path.split(separator: "/").first.map(String.init) ?? ""
        return ["", "agents", "task-chat", "codex", "voice", "settings", "knowledge", "dev"].contains(first)
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        guard message.webView === shell, message.frameInfo.isMainFrame,
              let sender = message.frameInfo.request.url, isShellURL(sender),
              let current = shell.url, isShellURL(current),
              let data = message.body as? [String: Any], let action = data["action"] as? String else { return }
        if action == "hide" {
            if let active { documents[active]?.view.isHidden = true }
            active = nil
            return
        }
        guard let key = data["tab"] as? String, !key.isEmpty else { return }
        if action == "display" {
            guard let href = data["href"] as? String, let url = URL(string: href), url.isWebPage,
                  let id = data["request"] as? String, let rect = data["rect"] as? [Double],
                  rect.count == 4, rect.allSatisfy({ $0.isFinite }), rect[2] >= 0, rect[3] >= 0 else { return }
            if let active, active != key { documents[active]?.view.isHidden = true }
            let doc: BrowserDocument
            if let existing = documents[key] {
                doc = existing
            } else {
                doc = BrowserDocument()
                doc.view.navigationDelegate = self
                doc.view.uiDelegate = self
                documents[key] = doc
                func observe<Value>(_ key: KeyPath<WKWebView, Value>) -> NSKeyValueObservation {
                    doc.view.observe(key, options: [.new]) { [weak self, weak doc] _, _ in
                        Task { @MainActor in
                            if let doc { self?.update(doc.view, doc.phase) }
                        }
                    }
                }
                doc.observations = [observe(\.url), observe(\.canGoBack), observe(\.canGoForward)]
                addSubview(doc.view)
            }
            active = key
            unitRect = CGRect(x: rect[0], y: rect[1], width: rect[2], height: rect[3])
            arrange()
            doc.view.isHidden = false
            if doc.requestID != id || doc.requestedURL != url {
                doc.requestID = id
                doc.requestedURL = url
                doc.failedURL = nil
                doc.phase = "loading"
                doc.view.load(URLRequest(url: url))
            }
            return
        }
        guard let doc = documents[key] else { return }
        switch action {
        case "close":
            doc.view.stopLoading()
            doc.view.removeFromSuperview()
            documents.removeValue(forKey: key)
            if active == key { active = nil }
        case "back": doc.view.goBack()
        case "forward": doc.view.goForward()
        case "reload":
            if doc.phase == "failed", let url = doc.failedURL ?? doc.requestedURL { doc.view.load(URLRequest(url: url)) }
            else { doc.view.reload() }
        default: break
        }
    }

    private func emit(_ payload: [String: Any]) {
        guard let current = shell.url, isShellURL(current) else { return }
        shell.callAsyncJavaScript(
            "return window.dispatchEvent(new CustomEvent('pritha:native-browser', {detail: payload, cancelable: true}))",
            arguments: ["payload": payload], in: nil, in: .page) { [weak self] result in
                if payload["action"] as? String == "launch", case .success(let value) = result, value as? Bool == true {
                    self?.failed("This Control Center has not connected to Agent Browser. Use a Control Center with Agent Browser v1.")
                }
            }
    }

    private func open(_ url: URL, from view: WKWebView, newTab: Bool) {
        guard url.isWebPage else { return }
        if view === shell {
            emit(["action": "launch", "href": url.absoluteString, "tab": ""])
        } else if let key = documents.first(where: { $0.value.view === view })?.key {
            emit(["action": "open", "href": url.absoluteString, "tab": key, "newTab": newTab])
        }
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        guard url.isWebPage else { decisionHandler(.cancel); return }
        let newTab = action.targetFrame == nil
        if view === shell {
            if !isShellURL(url) || newTab {
                open(url, from: view, newTab: true)
                decisionHandler(.cancel)
            } else { decisionHandler(.allow) }
        } else if newTab || action.navigationType == .linkActivated {
            open(url, from: view, newTab: newTab)
            decisionHandler(.cancel)
        } else { decisionHandler(.allow) }
    }

    func webView(_ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { open(url, from: view, newTab: true) }
        return nil
    }

    private func update(_ view: WKWebView, _ phase: String, url: URL? = nil) {
        guard let (key, doc) = documents.first(where: { $0.value.view === view }),
              let current = url ?? view.url ?? doc.requestedURL else { return }
        doc.phase = phase
        if phase == "failed" { doc.failedURL = current }
        emit(["action": "state", "tab": key, "request": doc.requestID, "href": current.absoluteString, "phase": phase,
              "back": view.canGoBack, "forward": view.canGoForward])
    }
    func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if view === shell {
            for doc in documents.values { doc.view.stopLoading(); doc.view.removeFromSuperview() }
            documents.removeAll()
            active = nil
        } else { update(view, "loading") }
    }
    func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) { update(view, "loading") }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { update(view, "ready") }
    private func failure(_ view: WKWebView, _ error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if view === shell { failed("Could not load this Control Center. Check its address and your connection.") }
        else { update(view, "failed", url: ns.userInfo[NSURLErrorFailingURLErrorKey] as? URL) }
    }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failure(view, error) }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failure(view, error) }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
        if view === shell { failed("Control Center stopped responding. Reload to reconnect.") }
        else { update(view, "failed") }
    }
}
