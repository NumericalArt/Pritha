import SwiftUI
import WebKit

@main
struct PrithaApp: App {
    var body: some Scene {
        WindowGroup("Pritha") { NavigationStack { ControlCenterWindow() } }
    }
}

struct ControlCenterWindow: View {
    @AppStorage("controlCenterOrigin") private var saved = ""
    @State private var editing = false
    @State private var address = ""
    @State private var error: String?
    @State private var connectionError: String?
    @State private var retry = 0

    var body: some View {
        if !editing, let url = Self.origin(saved) {
            VStack(spacing: 0) {
                if let connectionError {
                    HStack {
                        Text(connectionError)
                        Button("Retry") { self.connectionError = nil; retry += 1 }
                    }.padding(8)
                }
                ShellView(url: url) { message in connectionError = message }
                    .id(url.absoluteString + String(retry))
            }
            .toolbar {
                Button {
                    address = saved
                    error = nil
                    editing = true
                } label: { Label("Control Center address", systemImage: "network") }
            }
        } else {
            VStack(alignment: .leading, spacing: 14) {
                Text("Pritha Control Center").font(.title2.bold())
                Text("Connect to your Control Center. On iPhone, use its private Tailscale address.")
                TextField("Control Center URL", text: $address)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit(connect)
                if let error { Text(error).foregroundStyle(.secondary) }
                HStack {
                    Button("Connect", action: connect).buttonStyle(.borderedProminent)
                    if !saved.isEmpty { Button("Cancel") { editing = false } }
                }
            }
            .padding(24)
            .frame(maxWidth: 480)
            .onAppear {
                if address.isEmpty {
                    #if os(macOS)
                    address = saved.isEmpty ? "http://127.0.0.1:3420" : saved
                    #else
                    address = saved
                    #endif
                }
            }
        }
    }

    private func connect() {
        guard let url = Self.origin(address) else {
            #if os(macOS)
            error = "Enter an HTTPS Control Center address or a local HTTP address on this Mac."
            #else
            error = "Enter an HTTPS address for your Control Center. On iPhone, use its private Tailscale address."
            #endif
            return
        }
        saved = url.absoluteString
        error = nil
        connectionError = nil
        editing = false
    }

    static func origin(_ input: String) -> URL? {
        guard var parts = URLComponents(string: input.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil else { return nil }
        let loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
        #if os(iOS)
        guard !loopback else { return nil }
        #endif
        guard parts.scheme?.lowercased() == "https" || (parts.scheme?.lowercased() == "http" && loopback) else { return nil }
        parts.path = "/"
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }
}

#if os(macOS)
struct ShellView: NSViewRepresentable {
    let url: URL
    let failed: (String) -> Void
    func makeNSView(context: Context) -> BrowserHost { BrowserHost(url: url, failed: failed) }
    func updateNSView(_ view: BrowserHost, context: Context) {}
}
#else
struct ShellView: UIViewRepresentable {
    let url: URL
    let failed: (String) -> Void
    func makeUIView(context: Context) -> BrowserHost { BrowserHost(url: url, failed: failed) }
    func updateUIView(_ view: BrowserHost, context: Context) {}
}
#endif
