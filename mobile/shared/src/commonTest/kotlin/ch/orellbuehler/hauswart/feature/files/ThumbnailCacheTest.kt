package ch.orellbuehler.hauswart.feature.files

import ch.orellbuehler.hauswart.TOPIC_RECONNECTED
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ThumbnailCacheTest {
    @Test
    fun aThumbnailThatFailedIsAskedForAgainWhenTheServerAnswersAgain() =
        runTest {
            val scope = CoroutineScope(UnconfinedTestDispatcher(testScheduler))
            val topics = MutableSharedFlow<String>(extraBufferCapacity = 8)
            var calls = 0
            val cache =
                ThumbnailCache(
                    scope,
                    parallel = 2,
                    fetch = {
                        if (++calls == 1) error("no connection")
                        byteArrayOf(1, 2)
                    },
                    changed = {},
                    changes = topics,
                )
            cache.request("t1")
            assertTrue(cache.hasFailed("t1"))
            cache.request("t1")
            assertTrue(calls == 1, "a failed one is not asked for again by the screen")
            topics.emit("tasks")
            assertTrue(cache.hasFailed("t1"), "another topic is no reason")
            topics.emit(TOPIC_RECONNECTED)
            assertFalse(cache.hasFailed("t1"))
            assertContentEquals(byteArrayOf(1, 2), assertNotNull(cache.get("t1")))
            assertTrue(calls == 2)
            scope.cancel()
        }
}
