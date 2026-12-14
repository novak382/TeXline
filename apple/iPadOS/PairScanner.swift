import SwiftUI
import VisionKit

/// The scanner stays on device. Only a validated TeXline URI reaches the form.
/// Scanning never connects or writes to Keychain by itself.
struct PairScanner: UIViewControllerRepresentable {
    let finish: (CompanionProfile?) -> Void

    @MainActor final class Delegate: NSObject, DataScannerViewControllerDelegate {
        let finish: (CompanionProfile?) -> Void
        var finished = false
        init(_ finish: @escaping (CompanionProfile?) -> Void) { self.finish = finish }

        func complete(_ profile: CompanionProfile?) {
            guard !finished else { return }
            finished = true
            finish(profile)
        }

        func dataScanner(_ scanner: DataScannerViewController, didAdd added: [RecognizedItem],
                         allItems: [RecognizedItem]) {
            for case .barcode(let code) in added {
                if let value = code.payloadStringValue, let profile = CompanionProfile.parsePairingURI(value) {
                    scanner.stopScanning()
                    complete(profile)
                    return
                }
            }
        }

        func dataScanner(_ scanner: DataScannerViewController,
                         becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            complete(nil)
        }
    }

    func makeCoordinator() -> Delegate { Delegate(finish) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
            recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false, isHighlightingEnabled: true)
        let delegate = context.coordinator
        scanner.delegate = delegate
        Task { @MainActor [weak scanner] in
            guard let scanner, !delegate.finished else { return }
            do { try scanner.startScanning() } catch { delegate.complete(nil) }
        }
        return scanner
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Delegate) {
        coordinator.finished = true
        controller.stopScanning()
        controller.delegate = nil
    }
}
