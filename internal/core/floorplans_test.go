package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestFloorPlansAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/floorplans.json.gz", map[string]any{
		"listFloorPlans":  ListFloorPlans,
		"getFloorPlan":    GetFloorPlan,
		"saveScan":        SaveScan,
		"updateFloorPlan": UpdateFloorPlan,
		"deleteFloorPlan": DeleteFloorPlan,
		"updatePlanRoom":  UpdatePlanRoom,
		"deletePlanRoom":  DeletePlanRoom,
		"placeAsset":      PlaceAsset,
		"unplaceAsset":    UnplaceAsset,

		"createRoom": createRoom,
		"getRoom":    getRoom,
		"listRooms":  ListRooms,
		"deleteRoom": DeleteRoom,
	})
}
