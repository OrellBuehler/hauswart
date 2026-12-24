// The simulator's SDK has no VisualIntelligence: only the device build of mobile-ios.yml compiles this file.
#if canImport(VisualIntelligence)
import AppIntents
import CoreImage
import CoreVideo
import VisualIntelligence

/// The household's devices in the results of the system's camera search (Visual Intelligence: hold the camera control or
/// search a screenshot). An app can have only one query of this kind. The barcode, the serial number or the type plate in the
/// picture finds the very device; without any, the brand or what the system sees finds similar ones.
@available(iOS 26.0, *)
struct DeviceCameraQuery: IntentValueQuery {
    func values(for input: SemanticContentDescriptor) async throws -> [DeviceEntity] {
        var contents = PictureReader.Contents()
        if let buffer = input.pixelBuffer, let image = picture(buffer) {
            contents = PictureReader.read(image)
        }
        return await DeviceLookup.seen(codes: contents.codes, texts: contents.texts, labels: input.labels)
    }

    private func picture(_ buffer: CVReadOnlyPixelBuffer) -> CGImage? {
        buffer.withUnsafeBuffer { pixels -> CGImage? in
            let image = CIImage(cvPixelBuffer: pixels)
            return CIContext().createCGImage(image, from: image.extent)
        }
    }
}
#endif
