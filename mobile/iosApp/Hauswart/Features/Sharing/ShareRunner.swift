import shared

/// Leaves for the share sheet what it needs while the app is not running: the sign-in (kept current while the app runs) and the
/// devices and defects it offers. What the sheet could not send the outbox takes over by itself (`AppEnv`).
@MainActor
enum ShareRunner {
    private static let feed = ShareFeed(app: AppEnv.app)
    private static var watching: StoreSubscription?

    /// Call once.
    static func start() {
        guard watching == nil else { return }
        watching = feed.watchAccess { access in
            ShareKeychain.write(access)
            if access == nil { ShareFiles.writePlaces(nil) }
        }
        refreshPlaces()
    }

    /// The app goes to the background, where a share sheet opens next, or was brought up to date there.
    static func refreshPlaces() {
        feed.places { places in
            ShareFiles.writePlaces(places)
        }
    }
}
