import shared
import SwiftUI
import UIKit
import WebKit

/// The 3D view of the car at the top of the car screen: a web view with JavaScript on that shows the web app's viewer from the
/// app's bundle. It is the only web view with JavaScript (see `mobile/CLAUDE.md`, "The 3D view"). A skeleton while the model
/// loads, an error with a retry, nothing at all when the device cannot draw it (`state.fallback`).
struct CarModelView: View {
    let store: CarModelStore
    let state: CarModelState
    let name: String

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if state.phase == CarModelStoreKt.MODEL_NONE || state.fallback {
                EmptyView()
            } else {
                content
                    .frame(maxWidth: .infinity)
                    .aspectRatio(16.0 / 10.0, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            }
        }
        .onChange(of: scenePhase) { _, phase in
            // a web view that lost its drawing context in the background is built again when the app is back
            if phase == .active {
                store.viewerResumed()
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if let problem = state.problem {
            problemView(problem)
        } else if state.showsViewer, let path = state.path {
            ZStack(alignment: .topTrailing) {
                CarModelWebView(
                    store: store,
                    path: path,
                    themeScript: themeScript,
                    reducedScript: CarModelStoreKt.modelReducedMotionScript(reduced: reduceMotion),
                    selected: state.selected,
                    free: state.free
                )
                .id(state.attempt)
                .accessibilityElement()
                .accessibilityLabel(tr("m_garage_model_aria", ["name": name]))
                if !state.shown {
                    skeleton
                } else {
                    Button {
                        store.setFree(free: !state.free)
                    } label: {
                        Text(tr(state.free ? "garage_model_touch_done" : "garage_model_touch_free"))
                            .font(.footnote)
                    }
                    .buttonStyle(.bordered)
                    .padding(8)
                }
            }
        } else {
            skeleton
        }
    }

    private var skeleton: some View {
        VStack(spacing: 8) {
            ProgressView()
            Text(tr("garage_model_loading", ["size": state.sizeText ?? ""]))
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.tertiarySystemFill))
    }

    private func problemView(_ text: String) -> some View {
        VStack(spacing: 8) {
            Text(text)
                .font(.footnote)
                .multilineTextAlignment(.center)
            if state.canRetry {
                Button(tr("common_retry")) {
                    store.retry()
                }
                .buttonStyle(.bordered)
            }
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.tertiarySystemFill))
    }

    /// The app's accent colour as the page wants it, for the light or dark appearance that is on now.
    private var themeScript: String {
        let style: UIUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        let color = UIColor(Color.accentColor).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
        var red: CGFloat = 0
        var green: CGFloat = 0
        var blue: CGFloat = 0
        var alpha: CGFloat = 0
        color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        return CarModelStoreKt.modelThemeScript(
            red: Int32((red * 255).rounded()),
            green: Int32((green * 255).rounded()),
            blue: Int32((blue * 255).rounded())
        )
    }
}

/// One web view of one page load. `selected` and `free` are only here so that SwiftUI calls `updateUIView` when they change;
/// what goes to the page is read from the store.
struct CarModelWebView: UIViewRepresentable {
    let store: CarModelStore
    let path: String
    let themeScript: String
    let reducedScript: String
    let selected: String?
    let free: Bool

    func makeCoordinator() -> CarModelCoordinator {
        CarModelCoordinator(store: store, path: path)
    }

    func makeUIView(context: Context) -> WKWebView {
        let coordinator = context.coordinator
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WKWebsiteDataStore.nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.setURLSchemeHandler(coordinator.schemeHandler, forURLScheme: ModelBridgeKt.MODEL_VIEWER_IOS_SCHEME)
        configuration.userContentController.add(coordinator, name: ModelBridgeKt.MODEL_HOST_NAME)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = coordinator
        view.uiDelegate = coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.bounces = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        coordinator.view = view
        coordinator.theme = themeScript
        coordinator.reduced = reducedScript
        if let url = coordinator.pageURL {
            view.load(URLRequest(url: url))
        } else {
            store.onViewerFailed()
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.theme = themeScript
        coordinator.reduced = reducedScript
        coordinator.active = store.activeScript()
        coordinator.touch = store.touchScript()
        coordinator.sync()
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: CarModelCoordinator) {
        coordinator.released = true
        view.stopLoading()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.configuration.userContentController.removeAllScriptMessageHandlers()
    }
}

/// The delegate of the 3D view's web view: takes the page's messages, cancels every navigation but the first load,
/// opens no windows and sends the store's messages to the page. The page reaches nothing else.
final class CarModelCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let store: CarModelStore
    let schemeHandler: CarModelSchemeHandler
    weak var view: WKWebView?
    var released = false
    var theme = ""
    var reduced = ""
    var active = ""
    var touch = ""
    private var ready = false
    private var readySeen = false
    private var loadStarted = false
    private var sentTheme = ""
    private var sentReduced = ""
    private var sentActive = ""
    private var sentTouch = ""

    let pageURL: URL? = URL(string: ModelBridgeKt.MODEL_VIEWER_IOS_SCHEME + "://" + ModelBridgeKt.MODEL_VIEWER_HOST + ModelBridgeKt.MODEL_VIEWER_PAGE_PATH)

    init(store: CarModelStore, path: String) {
        self.store = store
        schemeHandler = CarModelSchemeHandler(filePath: path, onFailure: { [weak store] in store?.onViewerFailed() })
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        // the page is untrusted: only its own top frame, only a string of the protocol, `ready` once per page load
        guard !released, message.frameInfo.isMainFrame, let text = message.body as? String else { return }
        guard text.utf16.count <= Int(ModelBridgeKt.MODEL_MAX_PAGE_MESSAGE) else { return }
        guard let kind = ModelBridgeKt.decodePageMessage(raw: text)?.kind else { return }
        if kind == ModelBridgeKt.MODEL_PAGE_READY {
            if readySeen { return }
            readySeen = true
        }
        if store.onPageMessage(raw: text) {
            start()
        }
    }

    /// Everything the page needs once it said `ready`, in order; the model's own address goes last.
    private func start() {
        ready = true
        send(theme)
        send(reduced)
        for script in store.startMessages() {
            send(script)
        }
        sentTheme = theme
        sentReduced = reduced
        sentActive = active
        sentTouch = touch
    }

    /// What changed since the last time; nothing goes out before the page said `ready`.
    func sync() {
        guard ready, !released else { return }
        if sentTheme != theme {
            send(theme)
            sentTheme = theme
        }
        if sentReduced != reduced {
            send(reduced)
            sentReduced = reduced
        }
        if sentTouch != touch {
            send(touch)
            sentTouch = touch
        }
        if sentActive != active {
            send(active)
            sentActive = active
        }
    }

    private func send(_ script: String) {
        view?.evaluateJavaScript(script, completionHandler: nil)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if !loadStarted, navigationAction.request.url == pageURL {
            loadStarted = true
            if !released {
                store.viewerAttached()
            }
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard !released else { return }
        store.onViewerFailed()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard !released else { return }
        store.onViewerFailed()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard !released else { return }
        store.onViewerFailed()
    }

    /// The page never gets the camera or the microphone.
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.deny)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        nil
    }
}

/// Answers every request of the page itself, the way the web app's server would: the page from the bundle, the model from the
/// cache file, nothing for anything else. A request is answered completely inside `start`, so there is nothing to cancel.
final class CarModelSchemeHandler: NSObject, WKURLSchemeHandler {
    private let filePath: String
    private let onFailure: () -> Void

    init(filePath: String, onFailure: @escaping () -> Void) {
        self.filePath = filePath
        self.onFailure = onFailure
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let request = urlSchemeTask.request
        guard let url = request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let ours = url.scheme == ModelBridgeKt.MODEL_VIEWER_IOS_SCHEME && url.host == ModelBridgeKt.MODEL_VIEWER_HOST
        guard ours, request.httpMethod == nil || request.httpMethod == "GET" else {
            respond(urlSchemeTask, url: url, status: 404, type: "text/plain", data: Data())
            return
        }
        if url.path == ModelBridgeKt.MODEL_VIEWER_PAGE_PATH {
            if let file = Bundle.main.url(forResource: ModelBridgeKt.MODEL_VIEWER_RESOURCE, withExtension: ModelBridgeKt.MODEL_VIEWER_RESOURCE_EXTENSION),
               let data = try? Data(contentsOf: file) {
                respond(urlSchemeTask, url: url, status: 200, type: "text/html; charset=utf-8", data: data)
            } else {
                NSLog("the page of the 3D view is not in the app bundle")
                onFailure()
                respond(urlSchemeTask, url: url, status: 404, type: "text/plain", data: Data())
            }
        } else if url.path == ModelBridgeKt.MODEL_FILE_PATH {
            do {
                let data = try Data(contentsOf: URL(fileURLWithPath: filePath), options: .mappedIfSafe)
                respond(urlSchemeTask, url: url, status: 200, type: "application/octet-stream", data: data)
            } catch {
                NSLog("the model file could not be read: %@", error.localizedDescription)
                respond(urlSchemeTask, url: url, status: 404, type: "text/plain", data: Data())
            }
        } else {
            respond(urlSchemeTask, url: url, status: 404, type: "text/plain", data: Data())
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private func respond(_ task: WKURLSchemeTask, url: URL, status: Int, type: String, data: Data) {
        let headers = [
            "Content-Type": type,
            "Content-Length": String(data.count),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        ]
        guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else {
            task.didFailWithError(URLError(.badServerResponse))
            return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }
}
