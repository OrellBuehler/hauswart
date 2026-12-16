package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.testing.TestApp

private fun String?.json(): String = if (this == null) "null" else "\"$this\""

private const val EQUAL_SHARES =
    """[{"userId":"u1","userName":"Anna","shareBps":5000,"amountMinor":2125},
        {"userId":"u2","userName":"Ben","shareBps":5000,"amountMinor":2125}]"""

internal fun costEntry(
    id: String,
    title: String = "Wocheneinkauf",
    date: String = "2026-11-12",
    amountMinor: Long = 4250,
    category: String = "groceries",
    bookId: String = "b1",
    bookName: String = "Haushalt",
    paidBy: String? = "u1",
    paidByName: String? = "Anna",
    splitMode: String = "equal",
    shares: String = EQUAL_SHARES,
    /** Left out when null, as an older server does. */
    customSplitBy: String? = null,
    payee: String? = null,
    notes: String? = null,
    reviewNeeded: Boolean = false,
    countsAsExpense: Boolean = true,
    source: String = "manual",
    fuelLogId: String? = null,
    assetId: String? = null,
    assetName: String? = null,
    tags: String = "[]",
    currency: String = "CHF",
    deductible: String = "unknown",
    taxRelevant: Boolean = false,
    /** The entry's `payers` as JSON; left out (as an older server does) when null. */
    payers: String? = null,
    /** The entry's `bearers` as JSON; left out when null. */
    bearers: String? = null,
    exchangeRate: String? = null,
    convertedAmountMinor: Long? = null,
    convertedCurrency: String? = null,
): String =
    """{"id":"$id","bookId":"$bookId","bookName":"$bookName","bookTaxRelevant":$taxRelevant,"date":"$date","title":"$title",
        "amountMinor":$amountMinor,"currency":"$currency","category":"$category","assetId":${assetId.json()},"assetName":${assetName.json()},
        "roomId":null,"roomName":null,"defectId":null,"defectNumber":null,"defectTitle":null,"serviceLogId":null,"serviceLogTitle":null,
        "payee":${payee.json()},"notes":${notes.json()},"paidByUserId":${paidBy.json()},"paidByName":${paidByName.json()},
        ${payers?.let { "\"payers\":$it," } ?: ""}${bearers?.let { "\"bearers\":$it," } ?: ""}${peopleCurrencyFields(
        exchangeRate,
        convertedAmountMinor,
        convertedCurrency,
    )}
        "splitMode":"$splitMode",${customSplitBy?.let {
        "\"customSplitBy\":\"$it\","
    } ?: ""}"shares":$shares,"tags":$tags,"countsAsExpense":$countsAsExpense,"deductible":"$deductible",
        "source":"$source","providerUrl":null,"fuelLogId":${fuelLogId.json()},"reviewNeeded":$reviewNeeded,"reviewedAt":null,
        "reviewedByUserId":null,"receiptTaskId":null,"financeLinked":false,"recurrenceId":null,"commentCount":0,"createdBy":"u1",
        "createdAt":"2026-11-12T10:00:00.000Z","updatedAt":"2026-11-12T10:00:00.000Z"}"""

private fun peopleCurrencyFields(
    exchangeRate: String?,
    convertedAmountMinor: Long?,
    convertedCurrency: String?,
): String =
    if (exchangeRate == null && convertedAmountMinor == null && convertedCurrency == null) {
        ""
    } else {
        """"exchangeRate":${exchangeRate.json()},"convertedAmountMinor":${convertedAmountMinor ?: "null"},"convertedCurrency":${convertedCurrency.json()},"""
    }

internal fun costBook(
    id: String,
    name: String,
    split: String = "equal",
    isDefault: Boolean = false,
    archived: Boolean = false,
    taxRelevant: Boolean = false,
    entryCount: Int = 3,
    /** `participants` as JSON; left out (as an older server does) when null. */
    participants: String? = null,
    group: Boolean? = null,
): String =
    """{"id":"$id","name":"$name","slug":"${name.lowercase()}","icon":null,"defaultSplitMode":"$split","taxRelevant":$taxRelevant,
        "archivedAt":${if (archived) "\"2026-01-01T00:00:00.000Z\"" else "null"},"sortOrder":0,"isDefault":$isDefault,
        ${group?.let { "\"group\":$it," } ?: ""}${participants?.let { "\"participants\":$it," } ?: ""}
        "entryCount":$entryCount,"settlementCount":0,"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}"""

/** One row of `participants`: a member (by [userId]) or a person outside the household (by [participantId]). */
internal fun participant(
    id: String,
    name: String,
    outside: Boolean = false,
    archived: Boolean = false,
): String =
    """{"id":"$id","userId":${if (outside) "null" else "\"$id\""},"participantId":${if (outside) "\"$id\"" else "null"},"name":"$name","outside":$outside,"archived":$archived}"""

internal fun participants(vararg rows: String) = "[${rows.joinToString(",")}]"

/** The people of a household book on a server that lists them: every member. */
internal val HOUSEHOLD_PEOPLE = participants(participant("u1", "Anna"), participant("u2", "Ben"))

/** A payer or bearer row of an entry. */
internal fun entryParty(
    id: String,
    name: String,
    amountMinor: Long,
    outside: Boolean = false,
    shareBps: Long? = null,
    convertedAmountMinor: Long? = null,
): String =
    """{"userId":${if (outside) "null" else "\"$id\""},"participantId":${if (outside) "\"$id\"" else "null"},""" +
        """"name":"$name","outside":$outside,""" +
        (shareBps?.let { """"shareBps":$it,""" } ?: "") +
        """"amountMinor":$amountMinor,"convertedAmountMinor":${convertedAmountMinor ?: "null"}}"""

internal fun page(vararg items: String) = """{"items":[${items.joinToString(",")}],"nextCursor":null}"""

internal fun summary(
    year: Int = 2026,
    expenseTotalMinor: Long = 12300,
    reviewNeededCount: Int = 0,
    equityTotalMinor: Long = 0,
    otherCurrencyCount: Int = 0,
): String =
    """{"year":$year,"currency":"CHF","otherCurrencyCount":$otherCurrencyCount,"expenseTotalMinor":$expenseTotalMinor,
        "equityTotalMinor":$equityTotalMinor,"byCategory":[],"byMonth":[{"month":"2026-11","totalMinor":$expenseTotalMinor,"count":3}],
        "byAsset":[],"byDeductible":[],"people":[],"settlement":[],"unassignedPayerCount":0,"reviewNeededCount":$reviewNeededCount}"""

/** `,"canRecord":false` as a server that sends it, nothing as an older one. */
private fun canRecordField(value: Boolean?): String = if (value == null) "" else ",\"canRecord\":$value"

private fun suggestedPayments(
    withPayment: Boolean,
    canRecord: Boolean?,
): String =
    if (withPayment) {
        """[{"fromUserId":"u2","fromName":"Ben","toUserId":"u1","toName":"Anna","amountMinor":2125${canRecordField(canRecord)}}]"""
    } else {
        "[]"
    }

/** `,"canEdit":false` as a server that sends it, nothing as an older one. */
private fun canEditField(value: Boolean?): String = if (value == null) "" else ",\"canEdit\":$value"

/** Anna owes nobody; Ben owes Anna 21.25. */
internal fun balances(
    withPayment: Boolean = true,
    bookJson: String = "null",
    cross: String = "null",
    /** Left out (as an older server does) when null. */
    canRecord: Boolean? = null,
): String =
    """{"book":$bookJson,"currency":"CHF","otherCurrencyCount":0,"unassignedPayerCount":0,
        "people":[{"userId":"u1","userName":"Anna","paidMinor":4250,"shareMinor":2125,"sentMinor":0,"receivedMinor":0,"balanceMinor":${if (withPayment) 2125 else 0}},
                  {"userId":"u2","userName":"Ben","paidMinor":0,"shareMinor":2125,"sentMinor":0,"receivedMinor":0,"balanceMinor":${if (withPayment) -2125 else 0}}],
        "crossBookSettlements":$cross,
        "suggestedPayments":${suggestedPayments(withPayment, canRecord)}}"""

internal fun settlement(
    id: String,
    amountMinor: Long = 2125,
    bookId: String? = "b1",
    note: String? = null,
    /** The person who paid and their name; a person outside the household has the id of their participant row. */
    from: String = "u2",
    fromName: String = "Ben",
    /** Left out (as an older server does) when null. */
    fromOutside: Boolean? = null,
    to: String = "u1",
    toName: String = "Anna",
    toOutside: Boolean? = null,
    currency: String = "CHF",
    exchangeRate: String? = null,
    convertedAmountMinor: Long? = null,
    convertedCurrency: String? = null,
    /** Left out (as an older server does) when null. */
    canEdit: Boolean? = null,
): String =
    """{"id":"$id","bookId":${bookId.json()},"bookName":${if (bookId == null) "null" else "\"Haushalt\""},"fromUserId":"$from","fromName":"$fromName",
        ${fromOutside?.let { """"fromParticipantId":${if (it) "\"$from\"" else "null"},"fromOutside":$it,""" } ?: ""}
        "toUserId":"$to","toName":"$toName",${toOutside?.let {
        """"toParticipantId":${if (it) "\"$to\"" else "null"},"toOutside":$it,"""
    } ?: ""}
        "amountMinor":$amountMinor,"currency":"$currency",${peopleCurrencyFields(exchangeRate, convertedAmountMinor, convertedCurrency)}
        "date":"2026-11-10","note":${note.json()},
        "createdBy":"u2","createdAt":"2026-11-10T10:00:00.000Z","updatedAt":"2026-11-10T10:00:00.000Z"${canEditField(canEdit)}}"""

/** A household of Anna (u1, signed in) and Ben (u2) with two books: Haushalt (default, equal) and Wohnung (ownership, tax relevant). */
internal fun TestApp.costsHousehold() {
    household()
    on(
        "GET",
        "/api/v1/users/directory",
        """{"items":[{"id":"u1","displayName":"Anna","ownershipBps":6000},{"id":"u2","displayName":"Ben","ownershipBps":4000}],"nextCursor":null}""",
    )
    on(
        "GET",
        "/api/v1/cost-books",
        page(
            costBook("b1", "Haushalt", isDefault = true),
            costBook("b2", "Wohnung", split = "ownership", taxRelevant = true),
        ),
    )
}

/** The people of the group book "Reise": Anna and Ben (members), Carla (outside) and Dario (outside, archived). */
internal val GROUP_PEOPLE =
    participants(
        participant("u1", "Anna"),
        participant("u2", "Ben"),
        participant("p1", "Carla", outside = true),
        participant("p2", "Dario", outside = true, archived = true),
    )

/**
 * A server that knows people in books, several payers and converted currencies: the books list their people, and there is a group book
 * "Reise" with two members and two people outside the household. Euros were converted at 0.9432 before.
 */
internal fun TestApp.costsPeopleHousehold(
    rates: String = """{"baseCurrency":"CHF","items":[{"currency":"EUR","rate":"0.9432","date":"2026-11-01"}]}""",
) {
    household()
    on(
        "GET",
        "/api/v1/users/directory",
        """{"items":[{"id":"u1","displayName":"Anna","ownershipBps":6000},{"id":"u2","displayName":"Ben","ownershipBps":4000}],"nextCursor":null}""",
    )
    on(
        "GET",
        "/api/v1/cost-books",
        page(
            costBook("b1", "Haushalt", isDefault = true, group = false, participants = HOUSEHOLD_PEOPLE),
            costBook("b2", "Wohnung", split = "ownership", taxRelevant = true, group = false, participants = HOUSEHOLD_PEOPLE),
            costBook("g1", "Reise", split = "equal", group = true, participants = GROUP_PEOPLE),
        ),
    )
    on("GET", "/api/v1/costs/exchange-rates", rates)
}

private fun party(
    id: String,
    name: String,
    outside: Boolean,
    paid: Long,
    share: Long,
    balance: Long,
): String =
    """{"userId":${if (outside) "null" else "\"$id\""},"participantId":${if (outside) "\"$id\"" else "null"},"name":"$name","outside":$outside,
        "paidMinor":$paid,"shareMinor":$share,"sentMinor":0,"receivedMinor":0,"balanceMinor":$balance}"""

/** Anna paid 90.00 for three; Ben and Carla (outside) owe her 30.00 each. */
internal fun groupBalances(): String =
    """{"book":{"id":"g1","name":"Reise"},"currency":"CHF","otherCurrencyCount":0,"unassignedPayerCount":0,
        "people":[{"userId":"u1","userName":"Anna","paidMinor":9000,"shareMinor":3000,"sentMinor":0,"receivedMinor":0,"balanceMinor":6000},
                  {"userId":"u2","userName":"Ben","paidMinor":0,"shareMinor":3000,"sentMinor":0,"receivedMinor":0,"balanceMinor":-3000}],
        "crossBookSettlements":null,"group":true,
        "parties":[${party(
        "u1",
        "Anna",
        false,
        9000,
        3000,
        6000,
    )},${party("u2", "Ben", false, 0, 3000, -3000)},${party("p1", "Carla", true, 0, 3000, -3000)}],
        "suggestedTransfers":[
          {"fromUserId":"u2","fromParticipantId":null,"fromName":"Ben","fromOutside":false,"toUserId":"u1","toParticipantId":null,"toName":"Anna","toOutside":false,"amountMinor":3000},
          {"fromUserId":null,"fromParticipantId":"p1","fromName":"Carla","fromOutside":true,"toUserId":"u1","toParticipantId":null,"toName":"Anna","toOutside":false,"amountMinor":3000}],
        "suggestedPayments":[{"fromUserId":"u2","fromName":"Ben","toUserId":"u1","toName":"Anna","amountMinor":3000}]}"""
