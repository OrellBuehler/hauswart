import AppIntents
import SwiftUI
import WidgetKit

// The controls for the Control Center, the Lock Screen and the Action button. Each opens the app at its screen.

@available(iOS 18.0, *)
struct CostControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "ch.orellbuehler.hauswart.controls.cost") {
            ControlWidgetButton(action: OpenQuickScreenIntent(.cost)) {
                Label("Quick cost", systemImage: "banknote")
            }
        }
        .displayName("Quick cost")
        .description("Enter a cost with a few taps.")
    }
}

@available(iOS 18.0, *)
struct ReceiptControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "ch.orellbuehler.hauswart.controls.receipt") {
            ControlWidgetButton(action: OpenQuickScreenIntent(.receipt)) {
                Label("Receipt photo", systemImage: "camera.viewfinder")
            }
        }
        .displayName("Receipt photo")
        .description("Photograph a receipt and put it in the queue.")
    }
}

@available(iOS 18.0, *)
struct ScanControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "ch.orellbuehler.hauswart.controls.scan") {
            ControlWidgetButton(action: OpenQuickScreenIntent(.scan)) {
                Label("Scan", systemImage: "barcode.viewfinder")
            }
        }
        .displayName("Scan")
        .description("Scan the barcode or serial number of a device to find it.")
    }
}
