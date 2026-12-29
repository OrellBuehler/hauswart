import { api } from "#lib/api/browser.ts";
import type { DocumentProviderKind } from "#lib/api/enums.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { ExternalDocumentDetail } from "#lib/api/schemas/documents.ts";
import { pickerErrorMessage } from "#lib/connections/errors.ts";

/** What the document system says about the selected document, asked live. Only the latest question counts. */
export class DocumentDetail {
  value = $state.raw<ExternalDocumentDetail | undefined>();
  error = $state<string | undefined>();
  #latest = 0;

  async load(
    provider: DocumentProviderKind,
    externalId: number,
  ): Promise<void> {
    const ticket = ++this.#latest;
    if (this.value?.externalId !== externalId) this.value = undefined;
    this.error = undefined;
    try {
      const value = await api.call(endpoints.documentsGet, {
        params: { provider, externalId },
      });
      if (ticket === this.#latest) this.value = value;
    } catch (err) {
      if (ticket === this.#latest) {
        this.error = pickerErrorMessage(err, provider);
      }
    }
  }
}
