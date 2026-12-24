import CoreGraphics
import Foundation
import Vision

/// The barcodes and the printed text in a picture. Everything happens on the device.
enum PictureReader {
    struct Contents {
        var codes: [String] = []
        var texts: [String] = []
    }

    static func read(_ image: CGImage) -> Contents {
        let codes = VNDetectBarcodesRequest()
        let texts = VNRecognizeTextRequest()
        texts.recognitionLevel = .accurate
        // A serial number is no word: the correction would turn it into one. A type plate is small print in the picture.
        texts.usesLanguageCorrection = false
        texts.minimumTextHeight = 0.01
        do {
            try VNImageRequestHandler(cgImage: image, options: [:]).perform([codes, texts])
        } catch {
            NSLog("the picture could not be read: %@", error.localizedDescription)
            return Contents()
        }
        return Contents(
            codes: (codes.results ?? []).compactMap { $0.payloadStringValue },
            texts: (texts.results ?? []).flatMap { line in line.topCandidates(2).map { $0.string } }
        )
    }
}
