import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import Vision

/// The printed text of a receipt, read on the device: a picture, or the pages of a PDF. What the text means is worked out in
/// the shared code (`ReceiptReading.kt`).
enum ReceiptReader {
    /// A piece of text and where it stands: the middles of its left and its right edge and its height, as parts of the page,
    /// counted from the top left.
    struct Fragment {
        let text: String
        let leftX: Double
        let leftY: Double
        let rightX: Double
        let rightY: Double
        let height: Double
        let page: Int
    }

    /// What is read of a PDF: the first pages and the last one, where the total of a long invoice is.
    private static let firstPages = 2
    private static let pageSide = 2400.0
    private static let maxSide = 4000

    static func pictures(of url: URL) -> [CGImage] {
        if let document = PDFDocument(url: url) {
            let last = document.pageCount - 1
            let wanted = (0 ..< min(firstPages, document.pageCount)) + (last >= firstPages ? [last] : [])
            return wanted.compactMap { document.page(at: $0).flatMap(picture) }
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSide,
        ]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { return [] }
        return [image]
    }

    static func text(in pictures: [CGImage]) -> [Fragment] {
        pictures.enumerated().flatMap { page, picture in text(in: picture, page: page) }
    }

    private static func text(in picture: CGImage, page: Int) -> [Fragment] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["de-DE", "fr-FR", "it-IT", "en-US"]
        request.usesLanguageCorrection = true
        // A long receipt has small print for its height.
        request.minimumTextHeight = 0.004
        do {
            try VNImageRequestHandler(cgImage: picture, options: [:]).perform([request])
        } catch {
            NSLog("the receipt could not be read: %@", error.localizedDescription)
            return []
        }
        return (request.results ?? []).compactMap { found in
            guard let text = found.topCandidates(1).first?.string else { return nil }
            return Fragment(
                text: text,
                leftX: found.topLeft.x,
                leftY: 1 - (found.topLeft.y + found.bottomLeft.y) / 2,
                rightX: found.topRight.x,
                rightY: 1 - (found.topRight.y + found.bottomRight.y) / 2,
                height: abs(found.topLeft.y - found.bottomLeft.y),
                page: page
            )
        }
    }

    private static func picture(of page: PDFPage) -> CGImage? {
        let box = page.bounds(for: .cropBox)
        let turned = page.rotation % 180 != 0
        let size = turned ? CGSize(width: box.height, height: box.width) : box.size
        guard size.width > 0, size.height > 0 else { return nil }
        let scale = pageSide / max(size.width, size.height)
        guard let context = CGContext(
            data: nil,
            width: Int(size.width * scale),
            height: Int(size.height * scale),
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ) else { return nil }
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
        context.scaleBy(x: scale, y: scale)
        page.draw(with: .cropBox, to: context)
        return context.makeImage()
    }
}
