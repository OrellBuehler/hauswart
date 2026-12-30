package api

import (
	"net/http"

	hauswart "github.com/orellbuehler/hauswart"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
)

func init() {
	bind(contract.OpHealth, health)
}

func health(*Req[none, none, none]) (contract.HealthResponse, error) {
	return contract.HealthResponse{
		Status:  "ok",
		Version: config.Version,
		LatestApps: &contract.HealthResponseLatestApps{
			Ios:     contract.LatestApps["ios"],
			Android: contract.LatestApps["android"],
		},
	}, nil
}

func serveOpenAPI(c *Call) {
	c.W.Header().Set("Content-Type", jsonType)
	c.W.Header().Set("Cache-Control", "no-store")
	c.W.WriteHeader(http.StatusOK)
	c.W.Write(hauswart.OpenAPI)
}
