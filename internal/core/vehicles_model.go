package core

import (
	"fmt"
	"math"
	"net/http"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/vehicles"
)

// modelMime is the type of a binary glTF: stored as it is, never an attachment.
const modelMime = "model/gltf-binary"

// English texts of the refusals, for people reading a response; clients go by `details.code`.
var modelRefusals = map[string]string{
	contract.VehicleModelRefusalCodeTooLarge:                    "The file is too large",
	contract.VehicleModelRefusalCodeNotGlb:                      "This is not a binary glTF (.glb) file",
	contract.VehicleModelRefusalCodeUnsupportedContainerVersion: "Only version 2 of the GLB format is supported",
	contract.VehicleModelRefusalCodeLengthMismatch:              "The file is cut off or has bytes after its end",
	contract.VehicleModelRefusalCodeChunkOutOfBounds:            "The file is damaged: a part of it reaches past its end",
	contract.VehicleModelRefusalCodeFirstChunkNotJSON:           "The file is damaged: it does not start with its JSON part",
	contract.VehicleModelRefusalCodeUnexpectedChunk:             "The file has parts other than one JSON part and at most one binary part",
	contract.VehicleModelRefusalCodeJSONTooLarge:                "The description in the file is too large",
	contract.VehicleModelRefusalCodeInvalidJSON:                 "The description in the file cannot be read",
	contract.VehicleModelRefusalCodeUnsupportedGltfVersion:      "Only glTF 2.x is supported",
	contract.VehicleModelRefusalCodeExternalData:                "The model must be self-contained: buffers and images belong in the file itself, not in other files or data addresses",
	contract.VehicleModelRefusalCodeUnsupportedExtension:        "The model is compressed in a way the app cannot read",
	contract.VehicleModelRefusalCodeSparseAccessor:              "Sparse accessors are not supported",
	contract.VehicleModelRefusalCodeInvalidAccessor:             "The geometry in the file is inconsistent: data reaches past the file or has an impossible size",
	contract.VehicleModelRefusalCodeInvalidImage:                "An embedded texture is not a readable PNG or JPEG image",
	contract.VehicleModelRefusalCodeImageTooLarge:               "An embedded texture is too large",
}

// modelRefusal is the 400 (413 for a file that is too large) for a refused file; `details` say which rule it broke.
func modelRefusal(check vehicles.ModelCheck) error {
	details := map[string]any{"code": check.Code, "field": "file"}
	if check.Extension != "" {
		details["extension"] = check.Extension
	}
	e := app.InvalidFieldWith("file", modelRefusals[check.Code], details)
	if check.Code == contract.VehicleModelRefusalCodeTooLarge {
		e.WithStatus(http.StatusRequestEntityTooLarge)
	}
	return e
}

func vehicleModelRow(c *app.Ctx, assetID string) (*row.VehicleModel, error) {
	return db.Find[row.VehicleModel](c.DB, "WHERE asset_id = ?", assetID)
}

// modelPartNames are the node names of a part map, part by part.
func modelPartNames(parts map[string][]string) (names []string) {
	for _, part := range contract.VehicleModelPartsValues {
		names = append(names, parts[part]...)
	}
	return names
}

func wireVehicleModel(m row.VehicleModel) contract.VehicleModel {
	out := wire[contract.VehicleModel](m, "Parts", "FileURL")
	list := func(part string) []string { return append([]string{}, m.PartMap[part]...) }
	out.Parts = contract.VehicleModelParts{
		Wheels: list(contract.VehicleModelPartWheels), Engine: list(contract.VehicleModelPartEngine),
		Energy: list(contract.VehicleModelPartEnergy), Body: list(contract.VehicleModelPartBody),
		Accessories: list(contract.VehicleModelPartAccessories),
	}
	out.FileURL = "/api/v1/assets/" + m.AssetID + "/vehicle/model/file"
	return out
}

// storedVehicleModel: 404 for an asset that is no vehicle or has no model.
func storedVehicleModel(c *app.Ctx, assetID string) (row.VehicleModel, error) {
	if err := assertVehicleForRead(c, assetID); err != nil {
		return row.VehicleModel{}, err
	}
	m, err := vehicleModelRow(c, assetID)
	if err != nil || m == nil {
		return row.VehicleModel{}, orNotFound(err, "3D model")
	}
	return *m, nil
}

func GetVehicleModel(c *app.Ctx, assetID string) (contract.VehicleModel, error) {
	m, err := storedVehicleModel(c, assetID)
	if err != nil {
		return contract.VehicleModel{}, err
	}
	return wireVehicleModel(m), nil
}

// releaseModelFileNow removes a file nothing refers to any more. A failure is only logged: the row is changed already,
// so the request has succeeded, and the daily sweep takes the file later.
func releaseModelFileNow(c *app.Ctx, sha256 string) {
	if _, err := sweepStoredFile(c, sha256); err != nil {
		logs.Error("vehicle_models.sweep_failed", err)
	}
}

// discardModelFile takes back a file written for a request that then failed, unless something uses it. The grace of the
// sweep is for files a concurrent request may be about to use; this one is known to belong to nobody.
func discardModelFile(c *app.Ctx, sha256 string) {
	if _, err := deleteIfUnreferenced(c, sha256, math.MinInt64); err != nil {
		logs.Error("vehicle_models.discard_failed", err)
	}
}

// PutVehicleModel stores the model of a vehicle, or replaces it. A new file keeps the part map when every node name in
// it is a node of the new file, else the map starts empty.
func PutVehicleModel(c *app.Ctx, assetID string, in contract.PutVehicleModelRequest) (out contract.VehicleModel, err error) {
	// Before the file is looked at: only a vehicle has a model.
	if err := assertVehicleForWrite(c, assetID, "a 3D model"); err != nil {
		return out, err
	}
	checked := vehicles.CheckModel(in.File.Bytes)
	if checked.Code != "" {
		return out, modelRefusal(checked)
	}
	stored, err := putCheckedFile(c, in.File.Bytes)
	if err != nil {
		return out, err
	}
	filename := withExtension(sanitizeFilename(in.File.Name, "model"), "glb")

	var replaced *string
	err = c.Tx(func() error {
		// The vehicle may have been deleted or changed its kind while the file was written.
		if err := assertVehicleForWrite(c, assetID, "a 3D model"); err != nil {
			return err
		}
		before, err := vehicleModelRow(c, assetID)
		if err != nil {
			return err
		}
		parts := map[string][]string{}
		if before != nil {
			replaced = &before.Sha256
			if !slices.ContainsFunc(modelPartNames(before.PartMap), func(name string) bool { return !slices.Contains(checked.Nodes, name) }) {
				parts = before.PartMap
			}
		}
		_, err = db.InsertOr[row.VehicleModel](c.DB, db.Set{
			"asset_id": assetID, "sha256": stored.SHA256, "path": stored.Path, "size": stored.Size, "filename": filename,
			"nodes": checked.Nodes, "part_map": parts, "created_at": c.Instant(), "updated_at": c.Instant(),
		}, `ON CONFLICT(asset_id) DO UPDATE SET sha256 = excluded.sha256, path = excluded.path, size = excluded.size,
			filename = excluded.filename, nodes = excluded.nodes, part_map = excluded.part_map, updated_at = excluded.updated_at`)
		return err
	})
	if err != nil {
		discardModelFile(c, stored.SHA256)
		return out, err
	}
	if replaced != nil && *replaced != stored.SHA256 {
		releaseModelFileNow(c, *replaced)
	}
	return GetVehicleModel(c, assetID)
}

// SetVehicleModelParts replaces the part map. A part left out is empty.
func SetVehicleModelParts(c *app.Ctx, assetID string, in contract.PatchVehicleModelRequest) (out contract.VehicleModel, err error) {
	err = c.Tx(func() error {
		if err := assertVehicleForWrite(c, assetID, "a 3D model"); err != nil {
			return err
		}
		m, err := vehicleModelRow(c, assetID)
		if err != nil || m == nil {
			return orNotFound(err, "3D model")
		}
		p := in.Parts
		parts := map[string][]string{}
		for part, names := range map[string][]string{
			contract.VehicleModelPartWheels: p.Wheels, contract.VehicleModelPartEngine: p.Engine,
			contract.VehicleModelPartEnergy: p.Energy, contract.VehicleModelPartBody: p.Body,
			contract.VehicleModelPartAccessories: p.Accessories,
		} {
			parts[part] = append([]string{}, names...)
		}

		nodes := make(map[string]bool, len(m.Nodes))
		for _, name := range m.Nodes {
			nodes[name] = true
		}
		seen, repeated, unknown := map[string]bool{}, map[string]bool{}, 0
		for _, name := range modelPartNames(parts) {
			if seen[name] {
				repeated[name] = true
			}
			seen[name] = true
			if !nodes[name] {
				unknown++
			}
		}
		are := func(n int) string {
			if n == 1 {
				return "name is"
			}
			return "names are"
		}
		if n := len(repeated); n > 0 {
			return app.InvalidField("parts", fmt.Sprintf("A node belongs to one part at most: %d %s used more than once", n, are(n)))
		}
		if unknown > 0 {
			return app.InvalidField("parts", fmt.Sprintf("%d %s no node of this model", unknown, are(unknown)))
		}
		if _, err := db.Update[row.VehicleModel](c.DB, db.Set{"part_map": parts, "updated_at": c.Instant()},
			"WHERE asset_id = ?", assetID); err != nil {
			return err
		}
		out, err = GetVehicleModel(c, assetID)
		return err
	})
	return out, err
}

// DeleteVehicleModel deletes the model of a vehicle and releases its file.
func DeleteVehicleModel(c *app.Ctx, assetID string) error {
	if err := assertVehicleForWrite(c, assetID, "a 3D model"); err != nil {
		return err
	}
	removed, err := db.QueryOne[string](c.DB, "DELETE FROM vehicle_models WHERE asset_id = ? RETURNING sha256", assetID)
	if err != nil || removed == nil {
		return orNotFound(err, "3D model")
	}
	releaseModelFileNow(c, *removed)
	return nil
}

// VehicleModelFile serves the stored model as an attachment: the viewer reads it with fetch(), and an address opened in
// a tab saves it instead of showing a file no browser can show. no-cache and not immutable: the address stays the same
// when the vehicle gets another model, so the browser asks (the ETag, the hash of the file, makes that a 304).
func VehicleModelFile(c *app.Ctx, assetID, ifNoneMatch string) (contract.Binary, error) {
	m, err := storedVehicleModel(c, assetID)
	if err != nil {
		return contract.Binary{}, err
	}
	path, err := openFile(m.Path)
	if err != nil {
		return contract.Binary{}, err
	}
	if path == "" {
		logs.Warn("vehicle_models.file_missing", "id", m.AssetID)
		return contract.Binary{}, app.NotFound("File")
	}
	return fileResponse(path, fileOptions{
		Mime: modelMime, Filename: m.Filename, Disposition: "attachment", ETag: `"` + m.Sha256 + `"`,
		IfNoneMatch: ifNoneMatch, Cache: "no-cache",
	})
}
