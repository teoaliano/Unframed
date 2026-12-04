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
                Section {
                    HStack(spacing: Space.md) {
                        Image(systemName: "desktopcomputer")
                            .font(.ufHeadline)
                            .foregroundStyle(Tokens.textMuted)
                            .frame(width: Tokens.spacing10, height: Tokens.spacing10)
                            .background(Tokens.surfaceMuted, in: RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
                        VStack(alignment: .leading, spacing: Space.xxs) {
                            Text(app.machine?.machine ?? "").font(.ufLabel).lineLimit(1)
                            Badge(text: app.online ? "Connected" : "Offline", tone: app.online ? .success : .warning)
                        }
                    }
                    Button("Unpair this device", role: .destructive) { confirmUnpair = true }
                } header: {
                    SectionLabel(text: "Paired with")
                }
                Section {
                    ForEach(devices) { device in
                        HStack(spacing: Space.md) {
                            Image(systemName: device.kind == .ipad ? "ipad" : "iphone")
                                .foregroundStyle(Tokens.textMuted)
                                .frame(width: Tokens.spacing6)
                            VStack(alignment: .leading, spacing: Space.xxs) {
                                HStack(spacing: Space.xs) {
                                    Text(device.name).font(.ufLabel)
                                    if device.id == app.machine?.deviceId { Badge(text: "This device", tone: .info) }
                                }
                                Text("\(device.kind == .ipad ? "iPad" : "iPhone") · \(device.lastSeenAt.map { "Seen \($0.prefix(10))" } ?? "Never seen")").font(.ufCaption).foregroundStyle(Tokens.textMuted)
                            }
                        }
                        .swipeActions {
                            Button("Remove", role: .destructive) { Task { await remove(device) } }
                        }
                    }
                    Button { Task { await startPairing() } } label: { Label("Pair a device", systemImage: "plus") }
                        .disabled(!app.online)
                } header: {
                    SectionLabel(text: "Paired devices")
                }
                if let code {
                    Section {
                        VStack(spacing: Space.md) {
                            if let image = qr("UNFRAMED-PAIR \(code.machine) \(code.code)") {
                                Image(uiImage: image)
                                    .interpolation(.none)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(maxWidth: 200)
                                    .padding(Space.md)
                                    .background(.white, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                            }
                            Text(code.code).font(.system(.largeTitle, design: .monospaced, weight: .semibold)).tracking(4)
                            Text("Scan it with the other device, or type the code with \(code.machine).").font(.ufCaption).foregroundStyle(Tokens.textMuted).multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, Space.sm)
                    } header: {
                        SectionLabel(text: "Pairing code")
                    }
                }
                #if DEBUG
                Section {
                    NavigationLink("Components") { DesignGallery() }
                } header: {
                    SectionLabel(text: "Design")
                }
                #endif
            }
            .screenBackground()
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
