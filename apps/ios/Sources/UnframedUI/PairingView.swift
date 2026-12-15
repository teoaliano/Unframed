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
            VStack(spacing: 20) {
                Spacer()
                LogoMark(size: 88)
                Text("Unframed").font(.largeTitle.bold())
                Text("Pair this device with your machine. In Unframed on it, open Settings, then iPhone and iPad app, then Pair a device.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal)
                VStack(spacing: 10) {
                    Button { scanning = true } label: { Label("Scan code", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity) }
                        .primaryButton()
                    Button { typing = true } label: { Text("Type it in").frame(maxWidth: .infinity) }
                        .secondaryButton()
                }
                .controlSize(.large)
                .padding(.horizontal, 32)
                if busy { ProgressView() }
                if let error {
                    Text(error).foregroundStyle(.red).multilineTextAlignment(.center).padding(.horizontal)
                }
                Spacer()
            }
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
                    .navigationTitle("Type it in")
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
