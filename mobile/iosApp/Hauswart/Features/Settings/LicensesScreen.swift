import shared
import SwiftUI

/// The notices of the libraries in the app.
struct LicensesScreen: View {
    private let notices = LicensesKt.licenseNotices(platform: "ios")

    var body: some View {
        List {
            Section {
                ForEach(notices, id: \.name) { notice in
                    DisclosureGroup {
                        Text(notice.text)
                            .font(.footnote)
                            .textSelection(.enabled)
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(notice.name)
                            Text(notice.libraries)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            } footer: {
                Text(tr("m_settings_licenses_intro"))
            }
        }
        .navigationTitle(tr("m_settings_licenses"))
        .navigationBarTitleDisplayMode(.inline)
    }
}
