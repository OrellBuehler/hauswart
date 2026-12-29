import CoreGraphics
import Foundation
import FoundationModels

/// Asks the language model of Apple Intelligence what a receipt says. It runs on the iPhone, nothing leaves it. A phone without
/// Apple Intelligence, a model that is not downloaded yet and an answer that takes too long all give nil: the rules of the
/// shared code (`ReceiptReading.kt`) have read the receipt already, and they decide what of the answer counts.
enum ReceiptModel {
    struct Answer {
        let shop: String?
        let date: String?
        let amount: String?
    }

    private static let limit = Duration.seconds(8)

    static var isReady: Bool {
        guard #available(iOS 26.0, *) else { return false }
        let model = SystemLanguageModel.default
        return model.isAvailable && model.supportsLocale(Locale.current)
    }

    static func answer(text: String, picture: CGImage?) async -> Answer? {
        guard #available(iOS 26.0, *) else { return nil }
        let work = _Concurrency.Task { await ask(text: text, picture: picture) }
        let clock = _Concurrency.Task {
            try? await _Concurrency.Task.sleep(for: limit)
            work.cancel()
        }
        let answer = await withTaskCancellationHandler {
            await work.value
        } onCancel: {
            work.cancel()
        }
        clock.cancel()
        return answer
    }

    /// With the picture where the model can see (iOS 27): a shop is often a drawn logo that the text recognition misses.
    @available(iOS 26.0, *)
    private static func ask(text: String, picture: CGImage?) async -> Answer? {
        if #available(iOS 27.0, *), let picture {
            do {
                let response = try await session().respond(
                    generating: ReceiptFacts.self,
                    options: GenerationOptions(samplingMode: .greedy)
                ) {
                    prompt(text)
                    Attachment(picture)
                }
                return answer(response.content)
            } catch {
                log(error)
            }
        }
        if _Concurrency.Task.isCancelled { return nil }
        do {
            let response = try await session().respond(
                to: prompt(text),
                generating: ReceiptFacts.self,
                options: GenerationOptions(samplingMode: .greedy)
            )
            return answer(response.content)
        } catch {
            log(error)
            return nil
        }
    }

    @available(iOS 26.0, *)
    private static func session() -> LanguageModelSession {
        LanguageModelSession(instructions: """
        You read receipts and invoices. Their text was recognised in a photo and can have mistakes. \
        Answer only with what the receipt says, and leave out what it does not say. \
        The person's locale is \(Locale.current.identifier).
        """)
    }

    private static func prompt(_ text: String) -> String {
        "Find the shop, the date and the total of this receipt:\n\n" + text
    }

    @available(iOS 26.0, *)
    private static func answer(_ facts: ReceiptFacts) -> Answer {
        Answer(shop: facts.shop, date: facts.date, amount: facts.amount)
    }

    /// Only the kind of the error: its text can quote the receipt.
    private static func log(_ error: Error) {
        NSLog("the language model did not read the receipt: %@ %ld", String(describing: type(of: error)), (error as NSError).code)
    }
}

@available(iOS 26.0, *)
@Generable
struct ReceiptFacts {
    @Guide(description: "The name of the shop or company that issued the receipt, as it is printed, without its address")
    var shop: String?

    @Guide(description: "The day of the purchase or of the invoice as YYYY-MM-DD, not the day it has to be paid by")
    var date: String?

    @Guide(description: "The total that was paid or has to be paid, as it is printed, for example 45.80")
    var amount: String?
}
