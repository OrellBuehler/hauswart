package ch.orellbuehler.hauswart.android.ui.defects

import android.content.ActivityNotFoundException
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AddAPhoto
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChoiceField
import ch.orellbuehler.hauswart.android.ui.components.DateField
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.MoreFields
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.QueuedNotice
import ch.orellbuehler.hauswart.android.ui.components.SaveBar
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.components.rememberFormLeave
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.android.ui.sections.displayNameOf
import ch.orellbuehler.hauswart.android.ui.sections.draftUri
import ch.orellbuehler.hauswart.android.ui.sections.shrinkPhoto
import ch.orellbuehler.hauswart.android.ui.sections.writePhoto
import ch.orellbuehler.hauswart.feature.defects.DEADLINE_MODE_MANUAL
import ch.orellbuehler.hauswart.feature.defects.DefectEditStore
import ch.orellbuehler.hauswart.feature.defects.DefectForm
import ch.orellbuehler.hauswart.feature.defects.DefectPhoto
import ch.orellbuehler.hauswart.feature.defects.defectFormOf
import ch.orellbuehler.hauswart.feature.defects.savedTextOf
import ch.orellbuehler.hauswart.feature.files.formatBytes
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.launch
import java.io.File

private val DefectFormSaver = Saver<DefectForm?, String>(save = { form -> form?.let(::savedTextOf) }, restore = ::defectFormOf)

/** Records a defect when [id] is null, else edits it; [assetId] and [roomId] preset a new one. */
@Composable
fun DefectEditScreen(
    nav: NavController,
    id: String?,
    assetId: String?,
    roomId: String?,
) {
    val store = rememberStore(key = id ?: "new") { DefectEditStore(it, id, assetId, roomId) }
    val state = store.collect()
    val initial = state.initial
    val loadError = state.loadError
    var typed by rememberSaveable(stateSaver = DefectFormSaver) { mutableStateOf(null) }
    val form = initial?.let { typed ?: it }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var photoNotice by remember { mutableStateOf<String?>(null) }
    // The draft files of the photos, kept over a recreation of the screen or the process: the store is new then, the files are not.
    var draftPaths by rememberSaveable { mutableStateOf(emptyList<String>()) }

    LaunchedEffect(Unit) { draftPaths.forEach(store::adoptPhoto) }
    LaunchedEffect(state.photos) {
        val paths = state.photos.map { it.path }
        if (paths.isNotEmpty()) draftPaths = paths
    }

    fun adopt(file: File) {
        scope.launch {
            if (shrinkPhoto(file)) {
                store.adoptPhoto(file.path)
            } else {
                store.discardPhoto(file.path)
                photoNotice = "m_attach_cannot_read"
            }
        }
    }

    fun addPhoto(uri: Uri?) {
        if (uri == null) return
        photoNotice = null
        val name = context.displayNameOf(uri)?.substringBeforeLast('.', "")?.ifBlank { null } ?: "photo"
        val path = store.draftPhotoPath("$name.jpg")
        if (path == null) {
            photoNotice = "m_attach_cannot_read"
            return
        }
        scope.launch {
            if (context.writePhoto(uri, File(path))) {
                store.adoptPhoto(path)
            } else {
                store.discardPhoto(path)
                photoNotice = "m_attach_cannot_read"
            }
        }
    }

    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { addPhoto(it) }
    var capture by rememberSaveable { mutableStateOf<String?>(null) }
    val takePhoto =
        rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
            val path = capture
            capture = null
            if (path != null) {
                if (taken) adopt(File(path)) else store.discardPhoto(path)
            }
        }

    LaunchedEffect(state.savedId) {
        val saved = state.savedId ?: return@LaunchedEffect
        if (id == null) {
            nav.navigate(Routes.defect(saved)) { popUpTo(Routes.DEFECTS) }
        } else {
            nav.popBackStack()
        }
    }

    val leave =
        rememberFormLeave(
            dirty = ((form != null && form != initial) || state.photos.isNotEmpty()) && !state.queued,
            onLeave = {
                store.discardPhotos()
                nav.popBackStack()
            },
        )
    AppScaffold(
        title = if (state.isNew) tr("defect_new") else tr("defect_edit_title", "number" to state.number),
        onBack = leave,
        bottomBar = {
            if (form != null && !state.queued) {
                Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
                    Column {
                        state.error?.let { InlineError(it.message, Modifier.padding(horizontal = ScreenPadding).padding(top = 12.dp)) }
                        SaveBar(onSave = { form?.let(store::save) }, pending = state.saving)
                    }
                }
            }
        },
    ) { padding ->
        val current = form
        when {
            state.queued ->
                QueuedNotice(
                    tr("m_outbox_queued_change"),
                    onClose = { nav.popBackStack() },
                    modifier = Modifier.padding(padding),
                )
            current != null ->
                Column(
                    Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(ScreenPadding),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    state.offlineText?.let { OfflineNote(it) }
                    TextField(
                        label = tr("defect_title"),
                        value = current.title,
                        onChange = { typed = current.copy(title = it) },
                        error = state.fieldErrors["title"],
                        capitalization = KeyboardCapitalization.Sentences,
                    )
                    TextField(
                        label = tr("defect_description"),
                        value = current.details,
                        onChange = { typed = current.copy(details = it) },
                        error = state.fieldErrors["descriptionMd"],
                        singleLine = false,
                        minLines = 3,
                        capitalization = KeyboardCapitalization.Sentences,
                    )
                    ChoiceField(
                        label = tr("defect_severity"),
                        value = current.severity,
                        options = state.severities.pairs(),
                        onChange = { typed = current.copy(severity = it) },
                        error = state.fieldErrors["severity"],
                    )
                    ChoiceField(
                        label = tr("defect_room"),
                        value = current.roomId,
                        options = state.rooms.pairs(),
                        onChange = { typed = current.copy(roomId = it) },
                        error = state.fieldErrors["roomId"],
                    )
                    ChoiceField(
                        label = tr("defect_asset"),
                        value = current.assetId,
                        options = state.assets.pairs(),
                        onChange = { typed = store.withAsset(current, it) },
                        error = state.fieldErrors["assetId"],
                    )
                    if (state.photosEnabled) {
                        PhotosBlock(
                            photos = state.photos,
                            error = state.photoError ?: photoNotice?.let { tr(it) },
                            enabled = !state.saving,
                            onCamera = {
                                val path = store.draftPhotoPath("photo.jpg")
                                if (path == null) {
                                    photoNotice = "m_attach_cannot_read"
                                } else {
                                    capture = path
                                    try {
                                        takePhoto.launch(context.draftUri(path))
                                    } catch (_: ActivityNotFoundException) {
                                        capture = null
                                        store.discardPhoto(path)
                                        photoNotice = "m_attach_no_camera"
                                    }
                                }
                            },
                            onLibrary = { pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                            onRemove = { index ->
                                if (state.photos.size == 1) draftPaths = emptyList()
                                store.removePhoto(index)
                            },
                        )
                    }
                    MoreFields(
                        filled = state.moreFilled(current),
                        summary = state.moreSummary(current),
                        invalid = state.moreHasError,
                    ) {
                        TextField(
                            label = tr("defect_location_detail"),
                            value = current.locationDetail,
                            onChange = { typed = current.copy(locationDetail = it) },
                            error = state.fieldErrors["locationDetail"],
                            hint = tr("defect_location_detail_placeholder"),
                        )
                        DateField(
                            label = tr("defect_discovered_on"),
                            value = current.discoveredOn,
                            onChange = { typed = current.copy(discoveredOn = it) },
                            error = state.fieldErrors["discoveredOn"],
                            clearable = false,
                        )
                        ChoiceField(
                            label = tr("defect_responsible"),
                            value = current.contactId,
                            options = state.contacts.pairs(),
                            onChange = { typed = current.copy(contactId = it) },
                            error = state.fieldErrors["responsibleContactId"],
                        )
                        if (state.noContacts) {
                            Text(
                                tr("defect_responsible_empty"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        ChoiceField(
                            label = tr("defect_deadline"),
                            value = current.deadlineMode,
                            options = state.deadlineModes.pairs(),
                            onChange = { typed = current.copy(deadlineMode = it) },
                        )
                        if (current.deadlineMode == DEADLINE_MODE_MANUAL) {
                            DateField(
                                label = tr("defect_deadline_date"),
                                value = current.deadlineDate,
                                onChange = { typed = current.copy(deadlineDate = it) },
                                error = state.fieldErrors["deadlineDate"],
                                clearable = false,
                            )
                        }
                        store.deadlineHints(current).forEach {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            loadError != null -> ErrorBox(loadError, Modifier.padding(padding), onRetry = store::retry)
            else -> LoadingBox(Modifier.padding(padding))
        }
    }
}

/** The photos of a new defect: what was chosen so far, each with a button to take it out, and one to add another from the camera or the library. */
@Composable
private fun PhotosBlock(
    photos: List<DefectPhoto>,
    error: String?,
    enabled: Boolean,
    onCamera: () -> Unit,
    onLibrary: () -> Unit,
    onRemove: (Int) -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(tr("m_defect_photos_title"), style = MaterialTheme.typography.titleSmall)
        photos.forEachIndexed { index, photo ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(photo.name, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        formatBytes(photo.size),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(onClick = { onRemove(index) }, enabled = enabled) {
                    Icon(Icons.Outlined.Close, contentDescription = tr("m_defect_photos_remove"))
                }
            }
        }
        error?.let { InlineError(it) }
        Box {
            FilledTonalButton(onClick = { menuOpen = true }, enabled = enabled) {
                Icon(Icons.Outlined.AddAPhoto, contentDescription = null, Modifier.size(18.dp))
                Text(tr("m_defect_photos_add"), Modifier.padding(start = 8.dp), maxLines = 1)
            }
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                DropdownMenuItem(
                    text = { Text(tr("attach_take_photo")) },
                    leadingIcon = { Icon(Icons.Outlined.AddAPhoto, contentDescription = null) },
                    onClick = {
                        menuOpen = false
                        onCamera()
                    },
                )
                DropdownMenuItem(
                    text = { Text(tr("m_attach_from_library")) },
                    leadingIcon = { Icon(Icons.Outlined.PhotoLibrary, contentDescription = null) },
                    onClick = {
                        menuOpen = false
                        onLibrary()
                    },
                )
            }
        }
        Text(
            tr("m_defect_photos_hint"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
