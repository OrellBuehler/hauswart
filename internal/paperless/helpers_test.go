package paperless

import (
	"encoding/json/v2"
	"reflect"

	"github.com/orellbuehler/hauswart/internal/core"
)

func testConnection(baseURL, token string) core.ResolvedConnection {
	return core.ResolvedConnection{ID: "connection", Kind: Kind, BaseURL: baseURL, Token: token, AllowLoopback: true,
		Config: map[string]any{}}
}

func sameJSON(a, b string) bool {
	var x, y any
	if json.Unmarshal([]byte(a), &x) != nil || json.Unmarshal([]byte(b), &y) != nil {
		return false
	}
	return reflect.DeepEqual(x, y)
}
