import Foundation
import shared
import UIKit
import UniformTypeIdentifiers

/// Copies what the other app shares into a folder of the share sheet, one file after the other: an extension gets far less memory
/// than an app, and is ended when it takes more. A photo of a kind the server does not take (HEIC) becomes a JPEG on the way.
@MainActor
final class IncomingFiles {
    private struct Copy {
        let url: URL
        let mime: String?
    }

    /// What the server takes, best first; any other picture is turned into a JPEG.
    private nonisolated static let taken: [UTType] = [.pdf, .jpeg, .png, .webP]

    private let folder = FileManager.default.temporaryDirectory
        .appendingPathComponent("incoming-" + UUID().uuidString, isDirectory: true)

    func read(_ items: [Any], into store: ShareSheetStore) async {
        let providers = items.compactMap { $0 as? NSExtensionItem }.flatMap { $0.attachments ?? [] }
        for (number, provider) in providers.enumerated() {
            if let copy = await fetch(provider, number: number) {
                store.add(path: copy.url.path, name: copy.url.lastPathComponent, mime: copy.mime)
            } else {
                store.addUnreadable(name: provider.suggestedName ?? String(number + 1))
            }
        }
        store.allAdded()
    }

    func remove() {
        try? FileManager.default.removeItem(at: folder)
    }

    private func fetch(_ provider: NSItemProvider, number: Int) async -> Copy? {
        guard let type = Self.type(of: provider) else { return nil }
        // A folder for each file: two photos can have the same name.
        let place = folder.appendingPathComponent(String(number), isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
        } catch {
            NSLog("the shared files cannot be copied: %@", error.localizedDescription)
            return nil
        }
        let file: Copy? = await withCheckedContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                // The file is gone when this block returns.
                continuation.resume(returning: url.flatMap { Self.keep($0, in: place) })
            }
        }
        if let file { return file }
        // Some apps hand over an object instead of a file: the editor of a new screenshot gives a UIImage.
        return await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in
                continuation.resume(returning: Self.keep(item, of: type, in: place))
            }
        }
    }

    private static func type(of provider: NSItemProvider) -> UTType? {
        let offered = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        for wanted in taken {
            if let type = offered.first(where: { $0.conforms(to: wanted) }) { return type }
        }
        return offered.first { $0.conforms(to: .image) }
    }

    private nonisolated static func keep(_ item: NSSecureCoding?, of type: UTType, in folder: URL) -> Copy? {
        if let url = item as? URL { return keep(url, in: folder) }
        if let image = item as? UIImage { return write(image.jpegData(compressionQuality: 0.9), as: PickedImages.photoName(), in: folder) }
        guard let data = item as? Data else { return nil }
        if type.conforms(to: .pdf) { return write(data, as: "document.pdf", in: folder) }
        return write(PickedImages.downscaledJPEG(from: data), as: PickedImages.photoName(), in: folder)
    }

    private nonisolated static func keep(_ url: URL, in folder: URL) -> Copy? {
        let type = UTType(filenameExtension: url.pathExtension)
        if let type, type.conforms(to: .image), !taken.contains(where: { type.conforms(to: $0) }) {
            let name = url.deletingPathExtension().lastPathComponent + ".jpg"
            return write(PickedImages.downscaledJPEG(at: url), as: name, in: folder)
        }
        let target = folder.appendingPathComponent(url.lastPathComponent)
        do {
            try FileManager.default.copyItem(at: url, to: target)
            return Copy(url: target, mime: type?.preferredMIMEType)
        } catch {
            NSLog("a shared file could not be copied: %@", error.localizedDescription)
            return nil
        }
    }

    private nonisolated static func write(_ data: Data?, as name: String, in folder: URL) -> Copy? {
        guard let data else { return nil }
        let target = folder.appendingPathComponent(name)
        do {
            try data.write(to: target)
            return Copy(url: target, mime: UTType(filenameExtension: target.pathExtension)?.preferredMIMEType)
        } catch {
            NSLog("a shared file could not be written: %@", error.localizedDescription)
            return nil
        }
    }
}
