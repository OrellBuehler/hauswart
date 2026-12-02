import { afterEach, describe, expect, it } from "vitest";
import {
  VEHICLE_MODEL_EXTENSIONS,
  VEHICLE_MODEL_REFUSAL_CODES,
} from "#lib/api/enums.ts";
import { ApiError } from "#lib/api/errors.ts";
import { MAX_MODEL_BYTES } from "#lib/api/schemas/vehicle-models.ts";
import {
  getLocale as baseGetLocale,
  overwriteGetLocale,
} from "#lib/paraglide/runtime.js";
import {
  modelRefusal,
  modelUploadError,
  partsSaveError,
  precheckModel,
  refusalMessage,
} from "./model-errors";

afterEach(() => overwriteGetLocale(baseGetLocale));

const refused = (code: string, extension?: string) =>
  new ApiError("invalid_request", "Invalid request", {
    status: code === "too_large" ? 413 : 400,
    details: {
      body: { formErrors: [], fieldErrors: { file: ["English text"] } },
      code,
      field: "file",
      ...(extension ? { extension } : {}),
    },
  });

describe("modelRefusal", () => {
  it("reads the code from the details, never from the English text", () => {
    expect(modelRefusal(refused("not_glb"))).toMatchObject({
      code: "not_glb",
      field: "file",
    });
    expect(
      modelRefusal(
        refused("unsupported_extension", "KHR_draco_mesh_compression"),
      ),
    ).toMatchObject({ extension: "KHR_draco_mesh_compression" });
  });

  it("is null for any other error", () => {
    expect(
      modelRefusal(new ApiError("not_found", "x", { status: 404 })),
    ).toBeNull();
    expect(
      modelRefusal(
        new ApiError("invalid_request", "x", {
          details: { code: "unheard_of", field: "file" },
        }),
      ),
    ).toBeNull();
    expect(modelRefusal(new Error("boom"))).toBeNull();
    expect(modelRefusal(undefined)).toBeNull();
  });
});

describe("the words for a refusal", () => {
  for (const locale of ["de", "en"] as const) {
    it(`has a sentence for every code in ${locale}`, () => {
      overwriteGetLocale(() => locale);
      const sentences = VEHICLE_MODEL_REFUSAL_CODES.map((code) =>
        refusalMessage(code, "KHR_draco_mesh_compression"),
      );
      for (const sentence of sentences) {
        expect(sentence.trim()).not.toBe("");
        // no key shown as text, no English text in the German app
        expect(sentence).not.toMatch(/^garage_model_/);
      }
      expect(refusalMessage("too_large")).toContain("25");
      expect(refusalMessage("external_data").length).toBeGreaterThan(20);
    });
  }

  it("names the extension and says the model must be exported without it", () => {
    overwriteGetLocale(() => "en");
    for (const extension of VEHICLE_MODEL_EXTENSIONS) {
      const text = refusalMessage("unsupported_extension", extension);
      expect(text).toContain(extension);
      expect(text).toMatch(/without/i);
    }
    overwriteGetLocale(() => "de");
    const text = refusalMessage(
      "unsupported_extension",
      "EXT_meshopt_compression",
    );
    expect(text).toContain("EXT_meshopt_compression");
    expect(text).toContain("ohne");
  });

  it("says that textures and buffers have to be embedded for external data", () => {
    overwriteGetLocale(() => "en");
    expect(refusalMessage("external_data")).toMatch(/embedded/i);
    overwriteGetLocale(() => "de");
    expect(refusalMessage("external_data")).toMatch(/eingebettet/i);
  });

  it("gives a different sentence for the kinds of refusal that need different advice", () => {
    overwriteGetLocale(() => "en");
    const distinct = new Set(
      VEHICLE_MODEL_REFUSAL_CODES.map((code) =>
        refusalMessage(code, "KHR_draco_mesh_compression"),
      ),
    );
    expect(distinct.size).toBeGreaterThanOrEqual(6);
  });
});

describe("modelUploadError", () => {
  it("words a refusal by its code", () => {
    overwriteGetLocale(() => "en");
    expect(modelUploadError(refused("not_glb"))).toBe(
      refusalMessage("not_glb"),
    );
    expect(modelUploadError(refused("too_large"))).toBe(
      refusalMessage("too_large"),
    );
  });

  it("words a 413 without details as the limit of the server or a proxy, not as the 25 MB rule", () => {
    overwriteGetLocale(() => "en");
    const limit = new ApiError("invalid_request", "Request body too large", {
      status: 413,
    });
    const text = modelUploadError(limit);
    expect(text).not.toBe(refusalMessage("too_large"));
    expect(text).toMatch(/proxy/);
    expect(text).not.toMatch(/25 MB/);
  });

  it("words the geometry and image refusals, the size caps named", () => {
    overwriteGetLocale(() => "en");
    expect(refusalMessage("image_too_large")).toMatch(/8192/);
    expect(refusalMessage("image_too_large")).toMatch(/64 megapixels/);
    for (const code of [
      "sparse_accessor",
      "invalid_accessor",
      "invalid_image",
    ] as const) {
      expect(modelUploadError(refused(code))).toBe(refusalMessage(code));
    }
  });

  it("words anything else as usual", () => {
    overwriteGetLocale(() => "en");
    expect(
      modelUploadError(new ApiError("not_found", "x", { status: 404 })),
    ).not.toBe(refusalMessage("too_large"));
    expect(modelUploadError(new Error("boom")).length).toBeGreaterThan(0);
  });
});

describe("partsSaveError", () => {
  it("shows the server's sentence about the part map as it is", () => {
    const err = new ApiError("invalid_request", "Invalid request", {
      status: 400,
      details: {
        body: {
          formErrors: [],
          fieldErrors: { parts: ["2 names are not nodes of the model"] },
        },
      },
    });
    expect(partsSaveError(err)).toBe("2 names are not nodes of the model");
  });

  it("falls back to the generic message", () => {
    overwriteGetLocale(() => "en");
    const text = partsSaveError(
      new ApiError("not_found", "x", { status: 404 }),
    );
    expect(text.length).toBeGreaterThan(0);
    expect(partsSaveError(new Error("boom")).length).toBeGreaterThan(0);
    const plain = new ApiError("invalid_request", "x", { status: 400 });
    expect(partsSaveError(plain).length).toBeGreaterThan(0);
  });
});

describe("precheckModel", () => {
  const glb = (extra = 8) =>
    new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12 + extra, 0, 0, 0]);

  it("lets a file that looks like a binary glTF through", () => {
    expect(precheckModel(1024, glb())).toBeNull();
    expect(precheckModel(MAX_MODEL_BYTES, glb())).toBeNull();
  });

  it("refuses what is over the limit", () => {
    expect(precheckModel(MAX_MODEL_BYTES + 1, glb())).toBe("too_large");
  });

  it("refuses what has no glTF magic or is too short", () => {
    expect(precheckModel(2048, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(
      "not_glb",
    );
    expect(precheckModel(11, glb())).toBe("not_glb");
    expect(precheckModel(0, new Uint8Array())).toBe("not_glb");
    expect(precheckModel(100, new Uint8Array([0x67, 0x6c]))).toBe("not_glb");
  });
});
