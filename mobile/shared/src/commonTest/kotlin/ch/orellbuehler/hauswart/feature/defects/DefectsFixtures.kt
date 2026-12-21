package ch.orellbuehler.hauswart.feature.defects

/** A defect as `GET /defects` lists it; [updatedAt] and [comments] are what the sync stamp of its row is made of. */
internal fun defectJson(
    id: String,
    number: Int = 1,
    title: String = "Scratch in the floor",
    status: String = "open",
    comments: Int = 0,
    updatedAt: String = "2026-11-01T08:00:00.000Z",
    resolution: String = "",
    asset: Boolean = false,
): String =
    """{"id":"$id","number":$number,"title":"$title","descriptionMd":"Scratch","status":"$status","severity":"medium","roomId":null,
        "roomName":null,"assetId":${if (asset) "\"a1\"" else "null"},"assetName":${if (asset) "\"Oven\"" else "null"},"locationDetail":null,
        "discoveredOn":"2026-11-01","reportedOn":null,"responsibleContactId":null,"responsibleContactName":null,"deadlineDate":"2026-12-01",
        "deadlineSource":"manual","fixedOn":null,"resolutionMd":"$resolution","costEntryId":null,"costs":{"totalMinor":0,"count":0},
        "reminderTaskId":null,"commentCount":$comments,"createdBy":null,"createdAt":"2026-11-01T08:00:00.000Z","updatedAt":"$updatedAt"}"""

/** A defect with its history, as `GET /defects/{id}` answers. */
internal fun defectDetailJson(
    id: String,
    number: Int = 1,
    title: String = "Scratch in the floor",
    status: String = "open",
    comments: Int = 0,
    resolution: String = "",
): String =
    defectJson(id, number, title, status, comments, resolution = resolution).dropLast(1) +
        ""","events":[{"id":"e1","defectId":"$id","at":"2026-11-01T08:00:00.000Z","userId":"u1","userName":"Anna","type":"created",
        "fromStatus":null,"toStatus":null,"bodyMd":"","externalRef":null}]}"""

internal fun commentJson(
    id: String,
    body: String,
    ownerType: String = "defect",
    ownerId: String = "d1",
): String =
    """{"id":"$id","entityType":"$ownerType","entityId":"$ownerId","author":{"id":"u1","displayName":"Anna"},"bodyMd":"$body",
        "createdAt":"2026-11-01T10:00:00.000Z","editedAt":null,"deleted":false,"canEdit":true,"canDelete":true}"""

internal fun attachmentJson(
    id: String,
    ownerType: String = "defect",
    ownerId: String = "d1",
    filename: String = "$id.jpg",
    mime: String = "image/jpeg",
): String =
    """{"id":"$id","ownerType":"$ownerType","ownerId":"$ownerId","filename":"$filename","mime":"$mime","size":2048,"width":null,
        "height":null,"caption":null,"guestVisible":false,"url":"/api/v1/attachments/$id/content",
        "thumbUrl":${if (mime.startsWith("image/")) "\"/api/v1/attachments/$id/thumb\"" else "null"},"uploadedBy":null,
        "createdAt":"2026-11-01T00:00:00.000Z","updatedAt":"2026-11-01T00:00:00.000Z"}"""
