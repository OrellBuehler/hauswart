import { afterAll, afterEach, beforeEach } from "vitest";
import { ownAdapters } from "./adapters.ts";
import { saveConnection } from "./core.ts";
import { FakePaperless, startFakePaperless } from "./fake-paperless.ts";

/**
 * One fake Paperless per test file, emptied before every test, with the server's own adapter running. `connect(userId)`
 * stores that person's connection to the fake; call it inside a test, after `useTestDB()` has opened the database.
 */
export function useFakePaperless() {
  const fake: FakePaperless = startFakePaperless();
  afterAll(() => fake.stop());
  beforeEach(() => {
    fake.reset();
    ownAdapters.add("paperless");
  });
  afterEach(() => ownAdapters.clear());
  return {
    fake,
    connect: (
      userId: string,
      over: {
        token?: string;
        config?: Record<string, unknown>;
        enabled?: boolean;
      } = {},
    ) =>
      saveConnection({}, "paperless", userId, {
        baseUrl: fake.baseUrl,
        token: over.token ?? fake.token,
        allowInsecureTls: false,
        config: over.config,
        enabled: over.enabled,
      }),
  };
}

/** What the tests of the document API share: two people with their own accounts, a fake with some taxonomy. */
export const TEST_CONFIG = {
  sharedTagIds: [1],
  receiptTagIds: [2],
  manualTagIds: [3],
  warrantyFieldId: 7,
  warrantyExtendedFieldId: 8,
  uploadTagIds: [5],
  uploadStoragePathId: 3,
  uploadCorrespondentId: 20,
  shareGroupIds: [50],
};

export function seedTaxonomy(fake: FakePaperless): void {
  fake.tags = [
    { id: 1, name: "Apartment" },
    { id: 2, name: "Receipt" },
    { id: 3, name: "Manual" },
    { id: 4, name: "Private" },
    { id: 5, name: "From hauswart" },
  ];
  fake.correspondents = [
    { id: 20, name: "Example Shop" },
    { id: 21, name: "Acme Heating" },
  ];
  fake.customFields = [
    { id: 7, name: "Warranty until", data_type: "date" },
    { id: 8, name: "Warranty extended", data_type: "date" },
  ];
  fake.groups = [{ id: 50, name: "Household" }];
  fake.storagePaths = [{ id: 3, name: "Apartment", path: "apartment/{title}" }];
}
