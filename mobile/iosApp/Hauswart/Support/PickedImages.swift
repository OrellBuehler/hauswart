import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Re-encodes image data of any kind the photo library hands out (HEIC included) as JPEG, which the server takes. The share
/// sheet compiles this file too.
enum PickedImages {
    static func jpeg(from data: Data) -> Data? {
        guard let image = UIImage(data: data) else { return nil }
        return image.jpegData(compressionQuality: 0.9)
    }

    /// The picture as a JPEG (quality 0.85) of at most 4000 pixels on the longer side, turned upright, made without decoding the
    /// full size picture first (ImageIO). The server shrinks to 4000 pixels too, so nothing is lost by sending less.
    static func downscaledJPEG(from data: Data, maxSide: Int = 4000, quality: Double = 0.85) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return downscaledJPEG(of: source, maxSide: maxSide, quality: quality)
    }

    /// `downscaledJPEG(from:)` of a file, which is not read into memory as a whole.
    static func downscaledJPEG(at url: URL, maxSide: Int = 4000, quality: Double = 0.85) -> Data? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return downscaledJPEG(of: source, maxSide: maxSide, quality: quality)
    }

    private static func downscaledJPEG(of source: CGImageSource, maxSide: Int, quality: Double) -> Data? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSide,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let output = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(target) else { return nil }
        return output as Data
    }

    /// A name for a photo that was taken or picked from the library.
    static func photoName() -> String {
        "photo-\(Int(Date().timeIntervalSince1970)).jpg"
    }
}
