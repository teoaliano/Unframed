#if os(iOS)
import CoreImage.CIFilterBuiltins
import SwiftUI
import UnframedKit

struct DeviceSettings: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var devices: [NativeDevice] = []
    @State private var code: (code: String, machine: String)?
    @State private var confirmUnpair = false

    var body: some View {
        NavigationStack {
            List {
                Section("This device") {
                    LabeledContent("Paired with", value: app.machine?.machine ?? "")
                    Button("Unpair this device", role: .destructive) { confirmUnpair = true }
                }
                Section("Paired devices") {
                    ForEach(devices) { device in
                        VStack(alignment: .leading) {
                            Text(device.name)
                            Text("\(device.kind == .ipad ? "iPad" : "iPhone") · \(device.lastSeenAt.map { "Seen \($0.prefix(10))" } ?? "Never seen")").font(.caption).foregroundStyle(.secondary)
                        }
                        .swipeActions {
                            Button("Remove", role: .destructive) { Task { await remove(device) } }
                        }
                    }
                    Button("Pair a device") { Task { await startPairing() } }.disabled(!app.online)
                }
                if let code {
                    Section("Pairing code") {
                        if let image = qr("UNFRAMED-PAIR \(code.machine) \(code.code)") {
                            Image(uiImage: image).interpolation(.none).resizable().scaledToFit().frame(maxWidth: 220).frame(maxWidth: .infinity)
                        }
                        Text(code.code).font(.largeTitle.monospacedDigit()).frame(maxWidth: .infinity)
                    }
                }
                #if DEBUG
                Section("Design") {
                    NavigationLink("Prototypes") { PrototypesList() }
                }
                #endif
            }
            .navigationTitle("iPhone and iPad app")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
            .task { await load() }
            .confirmationDialog("Unpair this device?", isPresented: $confirmUnpair) {
                Button("Unpair", role: .destructive) { Task { await unpair() } }
            } message: {
                Text("It forgets \(app.machine?.machine ?? "the machine") and everything it loaded from it.")
            }
        }
    }

    private func load() async {
        devices = (try? await app.client?.devices()) ?? []
    }

    private func remove(_ device: NativeDevice) async {
        try? await app.client?.revoke(deviceId: device.id)
        if device.id == app.machine?.deviceId {
            await app.unpair()
            return
        }
        await load()
    }

    private func startPairing() async {
        guard let answer = try? await app.client?.rpc.call("native.pairStart"), let value = answer["code"]?.string, let machine = answer["machine"]?.string else { return }
        code = (value, machine)
    }

    private func unpair() async {
        if let id = app.machine?.deviceId { try? await app.client?.revoke(deviceId: id) }
        await app.unpair()
        dismiss()
    }

    private func qr(_ text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)), let image = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: image)
    }
}

struct SettingsButton: View {
    @State private var open = false

    var body: some View {
        Button { open = true } label: { Image(systemName: "gearshape") }
            .sheet(isPresented: $open) { DeviceSettings() }
    }
}
#endif
