import AppKit
import WebKit

// Run by the isolated Control Center E2E suite against two ephemeral loopback
// servers. The application window stays offscreen and opens no user account.
@main
@MainActor
struct BrowserSmoke {
    struct Failure: Error, CustomStringConvertible { let description: String }

    static func wait(_ label: String, _ predicate: () async throws -> Bool) async throws {
        var lastError: Error?
        for _ in 0..<160 {
            do { if try await predicate() { return } } catch { lastError = error }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw Failure(description: "Timed out waiting for " + label + (lastError.map { " (" + $0.localizedDescription + ")" } ?? ""))
    }

    static func main() {
        let args = CommandLine.arguments
        guard args.count == 3, let control = URL(string: args[1]), let agent = URL(string: args[2]),
              control.host == "127.0.0.1", agent.host == "127.0.0.1",
              ProcessInfo.processInfo.environment["PRITHA_E2E_ISOLATED_STATE"] == "1"
        else { exit(2) }
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 1080, height: 760),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        let host = BrowserHost(url: control) { message in fputs(message + "\n", stderr); exit(1) }
        window.contentView = host
        guard let shell = host.subviews.first as? WKWebView else { exit(1) }

        Task { @MainActor in
            do {
                try await wait("Control Center") {
                    try await shell.evaluateJavaScript("location.pathname === '/agents' && document.readyState === 'complete'") as? Bool == true
                }
                _ = try await shell.callAsyncJavaScript("""
                    window.__smokeAgent = agentBase;
                    localStorage.setItem('pritha.defaultAccessMode','localhost');
                    window.dispatchEvent(new Event('pritha:default-access-mode-changed'));
                    window.dispatchEvent(new Event('pritha:status-refresh'));
                    """, arguments: ["agentBase": agent.absoluteString], in: nil, contentWorld: .page)
                try await wait("registered launch address") {
                    try await shell.evaluateJavaScript("""
                    (() => {
                       const links = Array.from(document.querySelectorAll('[data-testid=agent-url-link]'));
                       const link = links.find(a => a.href === window.__smokeAgent && a.getClientRects().length);
                       if (!link) {
                           document.querySelector('button[aria-label="Show details for Fixture Managed"]')?.click();
                           return false;
                       }
                       return true;
                    })()
                    """) as? Bool == true
                }
                let clickCard = "Array.from(document.querySelectorAll('[data-testid=agent-url-link]')).find(a => a.href === window.__smokeAgent && a.getClientRects().length).click()"
                _ = try await shell.evaluateJavaScript(clickCard)
                @MainActor func guest() -> WKWebView? { host.subviews.compactMap { $0 as? WKWebView }.first { $0 !== shell && !$0.isHidden } }
                try await wait("isolated top-level agent page") {
                    guard let view = guest() else { return false }
                    return try await view.evaluateJavaScript("window.top === window && !window.webkit?.messageHandlers?.prithaBrowser && document.title === 'Agent home'") as? Bool == true
                }
                guard let document = guest(), document.frame.width > 100, document.frame.height > 100 else {
                    throw Failure(description: "Agent page has no usable viewport")
                }
                _ = try await document.evaluateJavaScript("document.querySelector('a').click()")
                try await wait("deep report") {
                    try await document.evaluateJavaScript("document.title === 'Weekly report' && location.search === '?view=short' && location.hash === '#summary'") as? Bool == true
                }
                _ = try await document.evaluateJavaScript("document.querySelector('a').click()")
                try await wait("separate in-app website tab") {
                    guard let view = guest(), view !== document else { return false }
                    return try await view.evaluateJavaScript("document.title === 'Reference' && !window.webkit?.messageHandlers?.prithaBrowser") as? Bool == true
                }
                guard let website = guest() else { throw Failure(description: "Missing website tab") }
                guard host.subviews.compactMap({ $0 as? WKWebView }).count == 3 else {
                    throw Failure(description: "A single link opened duplicate tabs")
                }
                _ = try await website.evaluateJavaScript("document.querySelector('a').click()")
                try await wait("same-window website history") { guest() === website && website.url?.path == "/more" && website.canGoBack }
                _ = try await shell.evaluateJavaScript("Array.from(document.querySelectorAll('dialog button')).find(b => b.textContent.includes('Back to Agents')).click()")
                try await wait("return to Agents") { guest() == nil }
                _ = try await shell.evaluateJavaScript(clickCard)
                try await wait("resume the same native document") { guest() === document && document.url?.fragment == "summary" }
                window.setContentSize(NSSize(width: 390, height: 844))
                try await wait("narrow tab bar") {
                    try await shell.evaluateJavaScript("document.querySelector('[aria-label=\"Current agent info\"]')?.getClientRects().length > 0") as? Bool == true
                }
                try await wait("narrow agent viewport") { document.frame.width < 400 && document.frame.height > 450 }
                let fullHeight = document.frame.height
                _ = try await shell.evaluateJavaScript("document.querySelector('[aria-label=\"Current agent info\"]').click()")
                try await wait("native document above the info sheet") {
                    guest() === document && document.frame.height > 0 && document.frame.height < fullHeight - 80
                }
                _ = try await shell.evaluateJavaScript("document.querySelector('[aria-label=\"Close agent info\"]').click()")
                try await wait("original report viewport") { guest() === document && abs(document.frame.height - fullHeight) < 3 && document.url?.fragment == "summary" }
                withExtendedLifetime(window) { print("macOS WebKit opened the report, isolated its script handlers and resumed the same tab.") }
                exit(0)
            } catch {
                let diagnostic = try? await shell.evaluateJavaScript("JSON.stringify({state:document.readyState,width:innerWidth,expected:window.__smokeAgent,links:Array.from(document.querySelectorAll('[data-testid=agent-url-link]')).slice(0,3).map(a=>[a.href,a.getClientRects().length]),dialog:document.querySelector('dialog')?.open,bridge:!!window.webkit?.messageHandlers?.prithaBrowser})")
                fputs(String(describing: error) + " " + String(describing: diagnostic) + "\n", stderr)
                exit(1)
            }
        }
        app.run()
    }
}
