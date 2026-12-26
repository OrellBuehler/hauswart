package netguard

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// The checks that resolve a name depend on the resolver and the policy a test had set, which a recording does not
// hold; policy_test.go covers them.
func TestAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/netguard.json.gz", map[string]any{
		"classifyAddress":       ClassifyAddress,
		"classifyPublicAddress": ClassifyPublicAddress,
		"isHostAllowed":         HostAllowed,
		"normalizeHostEntry": func(entry string) *string {
			if host, ok := contract.NormalizeHostEntry(entry); ok {
				return &host
			}
			return nil
		},
	}, "assertHostAllowed", "assertPublicUrl", "resolvePublicUrl", "setHostResolver", "setLenientHostPolicy")
}
