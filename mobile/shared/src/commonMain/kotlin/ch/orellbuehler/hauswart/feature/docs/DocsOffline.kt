package ch.orellbuehler.hauswart.feature.docs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.DocPage
import ch.orellbuehler.hauswart.api.generated.DocPageSummary
import ch.orellbuehler.hauswart.api.generated.PagesCreateRequest
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.Detail
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens of the documentation keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`):
 *
 * - `docs.all`: every page, archived ones included, as `GET /pages` answers (without the text). The list screen filters it by
 *   section and archive and, offline, searches it in the title, the excerpt and the address (the server's full-text search over the
 *   text needs the server).
 * - `docs.page.<slug>`: a page with its text, its rendering, headings and links (`GET /pages/{slug}`). The pictures of a page are
 *   files and go through the file cache once the page was shown (see [DocImages]). Revisions are online-only.
 */
internal object DocKeys : KeyGroup() {
    val ALL = key("docs.all", ListSerializer(DocPageSummary.serializer()))
    val PAGE = family("docs.page.", DocPage.serializer())
}

internal fun docPageKey(slug: String) = DocKeys.PAGE.of(slug)

internal suspend fun fetchAllPages(
    app: HauswartApp,
    section: String? = null,
    query: String? = null,
    includeArchived: Boolean? = true,
): List<DocPageSummary> =
    fetchAll { cursor ->
        val page =
            app.api.docs.pagesList(
                cursor = cursor,
                limit = 200,
                section = section,
                q = query,
                includeArchived = includeArchived,
            )
        page.items to page.nextCursor
    }

/**
 * The pages a screen asks the server for with these filters; without the server taken out of the whole list. A text is looked for in
 * the title, the excerpt and the address only; best matches are not ranked (the list keeps the server's order).
 */
internal suspend fun OfflineReads.pages(
    app: HauswartApp,
    section: String?,
    query: String?,
    includeArchived: Boolean,
): List<DocPageSummary> =
    readPart(
        DocKeys.ALL,
        { fetchAllPages(app, section, query, if (includeArchived) true else null) },
        { all ->
            all.filter { page ->
                (section == null || page.section == section) &&
                    (includeArchived || page.archivedAt == null) &&
                    (
                        query == null ||
                            listOf(page.title, page.excerpt, page.slug).any { it.contains(query, ignoreCase = true) }
                    )
            }
        },
    )

internal suspend fun OfflineReads.page(
    app: HauswartApp,
    slug: String,
): DocPage = read(docPageKey(slug)) { app.api.docs.pagesGet(slug) }

/** What a page looked like in the list when its text was fetched: the whole row (every save moves `updatedAt`, every comment `commentCount`). */
internal fun pageStamp(page: DocPageSummary): String = OfflineCache.hashOf(ApiHttp.JSON.encodeToString(DocPageSummary.serializer(), page))

/** How many pages a full pass fetches again although their row did not change. */
internal const val PAGE_QUOTA = 3

/** The whole list (one request, more for over 200 pages), then the text of each page whose row changed and a quota of the others. */
internal val DOCS_SOURCE =
    ReplicaSource("docs", setOf("docs"), keysOf(DocKeys.ALL, DocKeys.PAGE)) {
        val pages = fetchAllPages(app)
        keep(DocKeys.ALL, pages)
        val wanted =
            pages.map {
                Detail(
                    it.slug,
                    pageStamp(it),
                    if (it.section ==
                        "emergency"
                    ) {
                        0
                    } else if (it.pinned) {
                        1
                    } else {
                        2
                    },
                    rolling = true,
                )
            }
        details("docs", wanted, minOf(rollingQuota(), PAGE_QUOTA)) { slug ->
            keep(docPageKey(slug), app.api.docs.pagesGet(slug))
        }
    }

/*
 * The one action of the documentation that is kept on the device without a server and sent when it answers again: a new page
 * (`POST /pages`, one request with the whole text; the server renders it when it arrives). It names the list as `docs/new`.
 * Editing, archiving, pinning and deleting a page, and restoring a revision, stay online-only (they could overwrite what somebody
 * else saved meanwhile).
 */

internal const val DOCS_NEW = "docs/new"

internal suspend fun newPageDelivery(
    app: HauswartApp,
    body: PagesCreateRequest,
    key: String? = null,
): Delivery<DocPage> {
    val request =
        requestOf(
            "/api/v1/pages",
            PagesCreateRequest.serializer(),
            body,
            listOf("docs"),
            OutboxLabel("m_outbox_label_page_new", mapOf("title" to body.title)),
            DOCS_NEW,
            key,
        )
    return sendOrQueue(app, request, DocPage.serializer()) { app.api.docs.pagesCreate(body) }
}
