#if os(iOS)
import SwiftUI
import UnframedKit
import WebKit

@MainActor
@Observable
final class PanelModel {
    var parameters: PanelParameters?
    var tray: PanelTray?
    weak var web: WKWebView?

    var open: Bool {
        get { parameters != nil || tray != nil }
        set {
            guard !newValue else { return }
            if parameters != nil { send(.closed(.parameters)) }
            if tray != nil { send(.closed(.generate)) }
            parameters = nil
            tray = nil
        }
    }

    func hear(_ message: CanvasToPanel) {
        switch message {
        case .parameters(let value):
            tray = nil
            parameters = value
        case .generate(let value):
            parameters = nil
            tray = value
        case .close(.parameters):
            parameters = nil
        case .close(.generate):
            tray = nil
        }
    }

    func send(_ message: PanelToCanvas) {
        web?.evaluateJavaScript(message.script)
    }
}

struct CanvasScreen: View {
    @Environment(AppModel.self) private var app
    @State private var panel = PanelModel()

    var body: some View {
        Group {
            if let endpoint = app.endpoint, let machine = app.machine, app.online {
                CanvasWeb(endpoint: endpoint, machine: machine.machine, panel: panel)
                    .ignoresSafeArea(edges: .bottom)
                    .overlay(alignment: .bottomLeading) { SettingsButton().padding(.leading, 12).padding(.bottom, 64) }
                    .inspector(isPresented: Binding(get: { panel.open }, set: { panel.open = $0 })) {
                        PanelView(panel: panel).inspectorColumnWidth(min: 300, ideal: 340, max: 420)
                    }
            } else if app.reach == nil {
                ProgressView()
            } else {
                CantReach().overlay(alignment: .topLeading) { SettingsButton().padding() }
            }
        }
    }
}

final class EngineSchemeHandler: NSObject, WKURLSchemeHandler {
    let endpoint: Endpoint
    let session: URLSession
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(endpoint: Endpoint, session: URLSession = .shared) {
        self.endpoint = endpoint
        self.session = session
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        var path = url.path.isEmpty ? "/" : url.path
        if let query = url.query { path += "?\(query)" }
        var request = endpoint.request(path, method: task.request.httpMethod ?? "GET")
        request.httpBody = task.request.httpBody
        for (name, value) in task.request.allHTTPHeaderFields ?? [:] where name.lowercased() != "origin" && name.lowercased() != "host" {
            request.setValue(value, forHTTPHeaderField: name)
        }
        let id = ObjectIdentifier(task)
        running[id] = Task { @MainActor in
            defer { running[id] = nil }
            do {
                let (data, response) = try await session.data(for: request)
                guard !Task.isCancelled, let http = response as? HTTPURLResponse else { return }
                var headers = http.allHeaderFields as? [String: String] ?? [:]
                headers["Access-Control-Allow-Origin"] = nil
                let answer = HTTPURLResponse(url: url, statusCode: http.statusCode, httpVersion: "HTTP/1.1", headerFields: headers)!
                task.didReceive(answer)
                task.didReceive(data)
                task.didFinish()
            } catch {
                if !Task.isCancelled { task.didFailWithError(error) }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        running.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}

struct CanvasWeb: UIViewRepresentable {
    let endpoint: Endpoint
    let machine: String
    let panel: PanelModel

    func makeCoordinator() -> Coordinator { Coordinator(panel: panel) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(EngineSchemeHandler(endpoint: endpoint), forURLScheme: "unframed")
        let scripts = [
            markerScript(),
            "window.unframedEngineOrigin = \"https://\(machine)\";",
            keyProtocolScript(key: endpoint.key ?? ""),
        ]
        for source in scripts {
            configuration.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        configuration.userContentController.add(context.coordinator, name: panelHandlerName)
        configuration.allowsInlineMediaPlayback = true
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        panel.web = web
        web.load(URLRequest(url: URL(string: "unframed://app.unframed.design/")!))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
        let panel: PanelModel

        init(panel: PanelModel) {
            self.panel = panel
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let data = try? JSONSerialization.data(withJSONObject: message.body),
                  let json = try? JSONDecoder().decode(JSONValue.self, from: data),
                  let decoded = CanvasToPanel(json: json) else { return }
            Task { @MainActor in panel.hear(decoded) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.allow) }
            if url.scheme == "unframed" || action.targetFrame?.isMainFrame == false {
                return decisionHandler(.allow)
            }
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url { UIApplication.shared.open(url) }
            return nil
        }
    }
}

struct PanelView: View {
    let panel: PanelModel

    var body: some View {
        NavigationStack {
            Group {
                if let parameters = panel.parameters {
                    ParametersPanel(parameters: parameters, panel: panel)
                } else if let tray = panel.tray {
                    GeneratePanel(tray: tray, panel: panel)
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { panel.open = false } label: { Label("Close", systemImage: "xmark") }
                        .buttonStyle(.icon(.secondary, diameter: Tokens.spacing8))
                }
            }
        }
    }
}

struct ParametersPanel: View {
    let parameters: PanelParameters
    let panel: PanelModel
    @State private var ask = ""

    var body: some View {
        Form {
            DialControls(entries: parameters.entries, values: parameters.values) { key, value in
                var values = parameters.values
                values[key] = value
                panel.send(.dialsSet(shapeId: parameters.shapeId, values: values))
            }
            Section {
                Button("Reset") { panel.send(.dialsReset(shapeId: parameters.shapeId)) }.disabled(!parameters.changed)
                if parameters.canApply {
                    Button("Apply") { panel.send(.agentSend(shapeId: parameters.shapeId, by: "apply", text: "")) }
                }
            }
            Section("Ask the agent") {
                TextField(parameters.entries.isEmpty ? "Describe a parameter" : "Add a parameter", text: $ask, axis: .vertical)
                Button(parameters.agent.state == "sending" ? "Asking…" : "Add") {
                    panel.send(.agentSend(shapeId: parameters.shapeId, by: "add", text: ask))
                    ask = ""
                }
                .disabled(ask.trimmingCharacters(in: .whitespaces).isEmpty || parameters.agent.state == "sending")
                if parameters.agent.state == "sent", let chatId = parameters.agent.chatId {
                    HStack {
                        Label("Sent", systemImage: "checkmark")
                        Spacer()
                        Button("Open chat") { panel.send(.agentOpenChat(chatId: chatId)) }
                    }
                }
                if let error = parameters.agent.error { Text(error).font(.ufCaption).foregroundStyle(Tokens.statusErrorText) }
            }
        }
        .screenBackground()
        .navigationTitle(parameters.name)
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct GeneratePanel: View {
    let tray: PanelTray
    let panel: PanelModel
    @State private var instruction = ""

    var body: some View {
        Form {
            Picker("Medium", selection: Binding(get: { tray.medium }, set: { panel.send(.generateMedium($0)) })) {
                ForEach(tray.media) { Text($0.label.capitalized).tag($0.id) }
            }
            .pickerStyle(.segmented)
            Text(tray.sources).font(.ufCaption).foregroundStyle(Tokens.textMuted)
            TextField(tray.placeholder, text: $instruction, axis: .vertical)
                .lineLimit(3...8)
                .onChange(of: instruction) { _, text in panel.send(.generateInstruction(text)) }
            if !tray.models.isEmpty {
                Picker("Model", selection: Binding(get: { tray.model?.id ?? "" }, set: { panel.send(.generateModel($0)) })) {
                    ForEach(tray.models) { Text($0.label).tag($0.id) }
                }
            }
            ForEach(tray.props, id: \.key) { prop in
                Picker(prop.label, selection: Binding(get: { prop.value }, set: { panel.send(.generateProp(key: prop.key, value: $0)) })) {
                    ForEach(prop.values, id: \.self) { Text($0).tag($0) }
                }
            }
            if !tray.finalPrompt.isEmpty {
                Section { Text(tray.finalPrompt).font(.ufCallout).textSelection(.enabled) } header: { SectionLabel(text: "Final prompt") }
            }
            Section {
                ForEach(tray.warnings, id: \.self) { Banner(tone: .warning, systemImage: "exclamationmark.triangle.fill", message: $0) }
                ForEach(tray.blockers, id: \.self) { Banner(tone: .error, systemImage: "xmark.octagon.fill", message: $0) }
                if let failure = tray.failure { Banner(tone: .error, systemImage: "exclamationmark.triangle.fill", message: failure) }
                HStack {
                    if let cost = tray.cost { Badge(text: cost) }
                    Spacer()
                    Button(tray.sending ? "Generating…" : tray.sendLabel) { panel.send(.generatePress) }
                        .buttonStyle(.uf())
                        .disabled(!tray.canGenerate)
                }
            }
        }
        .screenBackground()
        .navigationTitle("Generate")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { instruction = tray.instruction }
    }
}
#endif
