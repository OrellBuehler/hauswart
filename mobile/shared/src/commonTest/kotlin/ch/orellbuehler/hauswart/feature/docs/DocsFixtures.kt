package ch.orellbuehler.hauswart.feature.docs

internal fun docSummaryJson(
    slug: String,
    title: String = "Boiler",
    section: String = "general",
    pinned: Boolean = false,
    archived: Boolean = false,
    updatedAt: String = "2026-03-01T10:00:00.000Z",
): String =
    """{"id":"p-$slug","slug":"$slug","title":"$title","section":"$section","assetId":null,"roomId":null,
        "sortOrder":0,"guestVisible":false,"pinned":$pinned,"rev":3,"excerpt":"About $title","commentCount":0,"updatedBy":null,
        "updatedByName":"Anna","archivedAt":${if (archived) "\"2026-02-01T00:00:00.000Z\"" else "null"},
        "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"$updatedAt"}"""

internal fun docPageJson(
    slug: String,
    title: String = "Boiler",
    body: String = "# Boiler",
    html: String = "<h1>Boiler</h1>",
    section: String = "general",
    updatedAt: String = "2026-03-01T10:00:00.000Z",
): String =
    docSummaryJson(slug, title, section, updatedAt = updatedAt).dropLast(1) +
        ""","bodyMd":"${body.replace("\n", "\\n")}","renderedHtml":"${html.replace("\"", "\\\"")}","headings":[],"backlinks":[]}"""
