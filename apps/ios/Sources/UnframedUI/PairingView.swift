#if os(iOS)
import AVFoundation
import SwiftUI
import UnframedKit

struct PairingView: View {
    @Environment(AppModel.self) private var app
    @State private var scanning = false
    @State private var typing = false
    @State private var machine = ""
    @State private var code = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            VStack(spacing: Space.xl) {
                Spacer()
                VStack(spacing: Space.lg) {
                    LogoMark(size: 84)
                    Text("Unframed").font(.ufLargeTitle)
                    Text("Pair this device with the machine that runs Unframed.")
                        .font(.ufCallout)
                        .foregroundStyle(Tokens.textMuted)
                        .multilineTextAlignment(.center)
                }
                VStack(alignment: .leading, spacing: Space.md) {
                    Step(number: 1, text: "Open Unframed on your machine.")
                    Step(number: 2, text: "Go to Settings, then iPhone and iPad app.")
                    Step(number: 3, text: "Tap Pair a device and scan the code.")
                }
                .card()
                if let error {
                    Banner(tone: .error, systemImage: "exclamationmark.triangle.fill", message: error)
                }
                Spacer()
                VStack(spacing: Space.sm) {
                    Button { scanning = true } label: { Label("Scan code", systemImage: "qrcode.viewfinder") }
                        .buttonStyle(.uf(.primary, size: .large, fullWidth: true))
                    Button("Type it in") { typing = true }
                        .buttonStyle(.uf(.ghost, size: .large, fullWidth: true))
                }
                .disabled(busy)
                .overlay { if busy { ProgressView().tint(Tokens.textMuted) } }
            }
            .padding(.horizontal, Space.xl)
            .padding(.bottom, Space.lg)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
            .background(Tokens.surfaceBackground.ignoresSafeArea())
            .sheet(isPresented: $scanning) {
                QRScanner { text in
                    scanning = false
                    guard let pair = PairText(text) else {
                        error = "That is not an Unframed pairing code."
                        return
                    }
                    submit(pair)
                }
                .ignoresSafeArea()
                .overlay {
                    VStack(spacing: Space.xl) {
                        RoundedRectangle(cornerRadius: Radius.sheet, style: .continuous)
                            .strokeBorder(.white.opacity(0.9), lineWidth: 3)
                            .frame(width: 240, height: 240)
                        Text("Point the camera at the code on your machine.")
                            .font(.ufCallout)
                            .foregroundStyle(.white)
                            .padding(.horizontal, Space.lg)
                            .padding(.vertical, Space.sm)
                            .background(.ultraThinMaterial, in: Capsule())
                    }
                }
                .overlay(alignment: .topTrailing) {
                    Button { scanning = false } label: { Label("Close", systemImage: "xmark") }
                        .buttonStyle(.icon(.secondary))
                        .padding(Space.lg)
                }
            }
            .sheet(isPresented: $typing) {
                NavigationStack {
                    Form {
                        TextField("Machine name", text: $machine)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                        TextField("6-digit code", text: $code)
                            .keyboardType(.numberPad)
                    }
                    .screenBackground()
                    .navigationTitle("Type it in")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { typing = false } }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Pair") {
                                typing = false
                                submit(PairText(machine: machine, code: code))
                            }
                            .disabled(machine.isEmpty || code.count != 6)
                        }
                    }
                }
            }
        }
    }

    private func submit(_ pair: PairText) {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await app.pair(pair)
            } catch let failure as EngineError {
                error = describe(failure, machine: pair.machine)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func describe(_ failure: EngineError, machine: String) -> String {
        switch failure {
        case .tooOld(_, let kind): return updateFix(kind: kind)
        case .http(_, let message) where !message.isEmpty: return message
        case .unreachable: return offlineLine(machine)
        default: return "Pairing did not work. Start pairing again on \(machine)."
        }
    }
}

struct Step: View {
    let number: Int
    let text: String

    var body: some View {
        HStack(spacing: Space.md) {
            Text("\(number)")
                .font(.ufCaption.weight(.semibold))
                .foregroundStyle(Tokens.actionOnPrimary)
                .frame(width: Tokens.spacing6, height: Tokens.spacing6)
                .background(Tokens.actionPrimary, in: Circle())
            Text(text).font(.ufCallout)
        }
    }
}

struct QRScanner: UIViewControllerRepresentable {
    let found: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerController {
        let controller = ScannerController()
        controller.found = found
        return controller
    }

    func updateUIViewController(_ controller: ScannerController, context: Context) {}
}

final class ScannerController: UIViewController, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
    var found: ((String) -> Void)?
    private let session = AVCaptureSession()
    private var done = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input) else { return }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        DispatchQueue.global(qos: .userInitiated).async { [session] in session.startRunning() }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        session.stopRunning()
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard !done, let code = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue else { return }
        done = true
        found?(code)
    }
}
#endif
