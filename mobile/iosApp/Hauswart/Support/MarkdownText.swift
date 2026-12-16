import MarkdownUI
import QuickLook
import shared
import SwiftUI

/// A free-text field of the household (a note, a description, a comment) shown as Markdown: lists, quotes, tables, code, links,
/// bold and italic. What reads as raw HTML or an image is text or a link (`MarkdownKt.markdownForDisplay`), so nothing is loaded
/// from outside. A tap on a link opens the page or device in the app (inside a `RouteStack`), the attachment in Quick Look, or
/// the address in the browser, mail or phone app. Headings are bold lines of the same size.
///
///     MarkdownText(notes)
///     MarkdownText(notes, style: .subheadline).foregroundStyle(.secondary)
///
/// `style` is the text style the size follows (and scales with Dynamic Type); the colour is the surrounding foreground style.
struct MarkdownText: View {
    private let text: String
    @ScaledMetric private var size: CGFloat
    @StateObject private var links: Observed<MarkdownLinkStore, MarkdownLinkState>
    @Environment(\.openURL) private var openURL
    @Environment(\.pushRoute) private var pushRoute
    @State private var preview: URL? = nil
    @State private var cannotOpen = false

    init(_ text: String, style: Font.TextStyle = .body) {
        self.text = text
        _size = ScaledMetric(wrappedValue: MarkdownText.pointSize(of: style), relativeTo: style)
        _links = StateObject(wrappedValue: Observed(MarkdownLinkStore(app: AppEnv.app)))
    }

    var body: some View {
        let state = links.state
        Markdown(MarkdownKt.markdownForDisplay(source: text), baseURL: URL(string: DocHtmlKt.DOC_BASE_URL))
            .markdownTheme(theme)
            .markdownSoftBreakMode(.lineBreak)
            .markdownImageProvider(NoMarkdownImages())
            .markdownInlineImageProvider(NoMarkdownInlineImages())
            .environment(
                \.openURL,
                OpenURLAction { url in
                    MainActor.assumeIsolated { handle(url) }
                    return .handled
                }
            )
            .frame(maxWidth: .infinity, alignment: .leading)
            .quickLookPreview($preview)
            .alert(tr("m_cannot_open"), isPresented: $cannotOpen) {
                Button(tr("common_close"), role: .cancel) {}
            }
            .onChange(of: state.opened != nil) { _, ready in
                if ready { consumeOpened() }
            }
            .onChange(of: state.error?.message) { _, message in
                if message != nil {
                    links.store.dismissError()
                    cannotOpen = true
                }
            }
    }

    private var theme: Theme {
        Theme.basic
            .text { FontSize(size) }
            .link { UnderlineStyle(.single) }
            .heading1 { markdownHeading($0) }
            .heading2 { markdownHeading($0) }
            .heading3 { markdownHeading($0) }
            .heading4 { markdownHeading($0) }
            .heading5 { markdownHeading($0) }
            .heading6 { markdownHeading($0) }
            .paragraph { configuration in
                configuration.label
                    .fixedSize(horizontal: false, vertical: true)
                    .relativeLineSpacing(.em(0.15))
                    .markdownMargin(top: .zero, bottom: .em(0.5))
            }
    }

    private func handle(_ url: URL) {
        let target = links.store.linkTarget(url: url.absoluteString)
        _ = handleDocLink(
            target,
            openURL: openURL,
            push: { route in
                if let push = pushRoute {
                    push(route)
                } else {
                    cannotOpen = true
                }
            },
            attachment: { links.store.openAttachment(id: $0) },
            cannotOpen: { cannotOpen = true }
        )
    }

    private func consumeOpened() {
        guard let opened = links.state.opened else { return }
        links.store.clearOpened()
        if let url = CacheFiles.write(opened.file) {
            preview = url
        } else {
            cannotOpen = true
        }
    }

    private static func pointSize(of style: Font.TextStyle) -> CGFloat {
        switch style {
        case .callout: return 16
        case .subheadline: return 15
        case .footnote: return 13
        case .caption: return 12
        case .caption2: return 11
        default: return 17
        }
    }
}

private func markdownHeading(_ configuration: BlockConfiguration) -> some View {
    configuration.label
        .markdownMargin(top: .em(0.5), bottom: .em(0.5))
        .markdownTextStyle { FontWeight(.semibold) }
}

private struct NoMarkdownImages: ImageProvider {
    func makeImage(url: URL?) -> some View {
        EmptyView()
    }
}

private struct NoMarkdownInlineImages: InlineImageProvider {
    func image(with url: URL, label: String) async throws -> Image {
        throw URLError(.unsupportedURL)
    }
}
