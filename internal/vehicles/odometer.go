// Package vehicles is what is worked out about a vehicle without a database: fuel consumption, distances, tires and the
// check of an uploaded 3D model (src/lib/vehicles and src/lib/server/vehicles/model-file.ts).
package vehicles

import "strings"

const odometerKeyPrefix = "odometer:"

// OdometerKey is the signal under which a vehicle's newest reading is stored, and the entity id a `counter_delta`
// trigger reads it by. It is no entity of an outside system: the adapters never ask for it.
func OdometerKey(assetID string) string { return odometerKeyPrefix + assetID }

// AssetIDOfOdometerKey is the vehicle of such a key; false for any other.
func AssetIDOfOdometerKey(key string) (string, bool) {
	id, ok := strings.CutPrefix(key, odometerKeyPrefix)
	return id, ok && id != ""
}
