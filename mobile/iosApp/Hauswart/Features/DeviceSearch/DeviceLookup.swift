import shared

/// Asks the shared module for devices on behalf of the system, which may do so while the app is closed. The system's
/// protocols are asynchronous, so this is the one place where a callback of the shared module becomes an `async` function.
@MainActor
enum DeviceLookup {
    private static let limit: Int32 = 20

    static func seen(codes: [String], texts: [String], labels: [String]) async -> [DeviceEntity] {
        await withCheckedContinuation { (continuation: CheckedContinuation<[DeviceEntity], Never>) in
            let reading = CameraReading(codes: codes, texts: texts, labels: labels)
            AssetFinder(app: AppEnv.app).matching(reading: reading, limit: limit) { matches in
                continuation.resume(returning: matches.map { entity($0) })
            }
        }
    }

    static func withIds(_ ids: [String]) async -> [DeviceEntity] {
        await withCheckedContinuation { (continuation: CheckedContinuation<[DeviceEntity], Never>) in
            AssetFinder(app: AppEnv.app).withIds(ids: ids) { matches in
                continuation.resume(returning: matches.map { entity($0) })
            }
        }
    }

    static func named(_ text: String) async -> [DeviceEntity] {
        await withCheckedContinuation { (continuation: CheckedContinuation<[DeviceEntity], Never>) in
            AssetFinder(app: AppEnv.app).named(text: text, limit: limit) { matches in
                continuation.resume(returning: matches.map { entity($0) })
            }
        }
    }

    private nonisolated static func entity(_ match: AssetMatch) -> DeviceEntity {
        DeviceEntity(id: match.id, kind: match.kind, name: match.title, details: match.subtitle)
    }
}
