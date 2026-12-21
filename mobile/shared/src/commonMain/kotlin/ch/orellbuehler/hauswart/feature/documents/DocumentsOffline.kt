package ch.orellbuehler.hauswart.feature.documents

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.DocumentLink
import ch.orellbuehler.hauswart.api.generated.ExternalDocument
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the document screens keep for reading without a connection. The documents are the signed-in person's own (their own
 * document system, their own links to it): the copy on the device is kept per person, so another person on the same device never
 * sees them.
 *
 * - `documents.connection`: whether the person has a working document system, with the word on its health.
 * - `documents.first`: the first page (25) of the list without filters. Searching, the filters, "more" and the document's details
 *   need the document system and the server.
 * - `documents.links`: every link of the household's things to the person's documents (the section of a device or a room reads it).
 * - Thumbnails go through the file cache (see [cachedFile]) once they were shown.
 */
internal object DocumentKeys : KeyGroup() {
    val CONNECTION = key("documents.connection", DocumentConnection.serializer())
    val FIRST = key("documents.first", ListSerializer(ExternalDocument.serializer()))
    val LINKS = key("documents.links", ListSerializer(DocumentLink.serializer()))
}

/** What a screen needs to know about the person's document system. */
@Serializable
internal data class DocumentConnection(
    val connected: Boolean,
    val provider: String = DOCUMENT_PROVIDER,
    val status: String = "",
    val lastError: String = "",
)

internal const val DOCUMENT_PROVIDER = "paperless"

internal suspend fun fetchConnection(app: HauswartApp): DocumentConnection {
    val connection =
        app.api.integrations
            .integrationsList()
            .items
            .firstOrNull { it.kind == DOCUMENT_PROVIDER && it.available && it.configured && it.enabled }
            ?: return DocumentConnection(false)
    return DocumentConnection(true, connection.kind, connection.status, connection.lastError.orEmpty())
}

internal suspend fun fetchFirstDocuments(app: HauswartApp): List<ExternalDocument> =
    app.api.documents
        .documentsList(limit = DOCUMENTS_PAGE_SIZE)
        .items

internal const val DOCUMENTS_PAGE_SIZE = 25L

internal suspend fun fetchAllLinks(app: HauswartApp): List<DocumentLink> =
    fetchAll { cursor ->
        val page = app.api.documents.documentLinksList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

internal suspend fun OfflineReads.connection(app: HauswartApp): DocumentConnection = read(DocumentKeys.CONNECTION) { fetchConnection(app) }

/** The links of one thing: from the server, else out of the whole list the copy holds. */
internal suspend fun OfflineReads.linksOf(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
): List<DocumentLink> =
    readPart(
        DocumentKeys.LINKS,
        {
            fetchAll { cursor ->
                val page = app.api.documents.documentLinksList(cursor = cursor, limit = 200, ownerType = ownerType, ownerId = ownerId)
                page.items to page.nextCursor
            }
        },
        { all -> all.filter { it.ownerType == ownerType && it.ownerId == ownerId } },
    )

/** The connection, the first page and the links: three requests (one more per 200 links); nothing else of the document system. */
internal val DOCUMENTS_SOURCE =
    ReplicaSource("documents", setOf("documents"), keysOf(DocumentKeys.CONNECTION, DocumentKeys.FIRST, DocumentKeys.LINKS)) {
        val connection = fetchConnection(app)
        keep(DocumentKeys.CONNECTION, connection)
        if (connection.connected) {
            keep(DocumentKeys.FIRST, fetchFirstDocuments(app))
            keep(DocumentKeys.LINKS, fetchAllLinks(app))
        } else {
            keep(DocumentKeys.FIRST, emptyList())
            keep(DocumentKeys.LINKS, emptyList())
        }
    }

/**
 * The bytes of a file of the document system that was shown once (a thumbnail): from the device, else from the server and then kept.
 * Without the server and without a copy the failure is the caller's. Nothing is kept for a person who is not signed in.
 */
internal suspend fun cachedFile(
    app: HauswartApp,
    key: String,
    type: String,
    fetch: suspend () -> ByteArray,
): ByteArray {
    app.files.get(key)?.let { return it.bytes }
    val owner = app.offlineOwner()
    val bytes = fetch()
    if (owner != null) app.files.put(key, bytes, owner, type)
    return bytes
}
