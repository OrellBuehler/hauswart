import SwiftUI
import UIKit
import VisionKit

/// The system's document camera: it finds the edges of the receipt, takes the picture by itself and straightens it. One page
/// comes back as a JPEG, several as one PDF.
struct DocumentCamera: UIViewControllerRepresentable {
    let onDocument: (Data?, _ fileExtension: String) -> Void
    let onCancel: () -> Void

    static var isSupported: Bool { VNDocumentCameraViewController.isSupported }

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let camera = VNDocumentCameraViewController()
        camera.delegate = context.coordinator
        return camera
    }

    func updateUIViewController(_ controller: VNDocumentCameraViewController, context: Context) {}

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        private let parent: DocumentCamera

        init(_ parent: DocumentCamera) {
            self.parent = parent
        }

        func documentCameraViewController(
            _ controller: VNDocumentCameraViewController,
            didFinishWith scan: VNDocumentCameraScan
        ) {
            if scan.pageCount == 0 {
                parent.onCancel()
            } else if scan.pageCount == 1 {
                parent.onDocument(scan.imageOfPage(at: 0).jpegData(compressionQuality: 0.85), "jpg")
            } else {
                parent.onDocument(pdf(of: scan), "pdf")
            }
        }

        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
            parent.onCancel()
        }

        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
            NSLog("the document camera failed: %@", error.localizedDescription)
            parent.onDocument(nil, "")
        }

        /// The pages as wide as A4. A picture that was made of a JPEG goes into the PDF as that JPEG.
        private func pdf(of scan: VNDocumentCameraScan) -> Data {
            let width = 595.0
            return UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: width, height: 842)).pdfData { context in
                for index in 0 ..< scan.pageCount {
                    autoreleasepool {
                        guard let jpeg = scan.imageOfPage(at: index).jpegData(compressionQuality: 0.7),
                              let image = UIImage(data: jpeg), image.size.width > 0
                        else { return }
                        let page = CGRect(x: 0, y: 0, width: width, height: width * image.size.height / image.size.width)
                        context.beginPage(withBounds: page, pageInfo: [:])
                        image.draw(in: page)
                    }
                }
            }
        }
    }
}
