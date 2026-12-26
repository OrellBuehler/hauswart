package homeassistant

import (
	"errors"
	"strings"

	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/logs"
)

var messages = map[string]string{
	"invalid_url":      "Enter a valid http:// or https:// address without credentials.",
	"blocked_host":     "The address of Home Assistant points to a link-local, cloud metadata or (for members) loopback address, which hauswart does not connect to.",
	"unauthorized":     "Home Assistant rejected the access token.",
	"forbidden":        "The Home Assistant user does not have permission for this request.",
	"not_found":        "Home Assistant could not find the requested item.",
	"bad_request":      "Home Assistant rejected the request.",
	"redirect":         "Home Assistant answered with a redirect. Check that the address uses the right scheme (https) and host.",
	"timeout":          "Home Assistant did not answer in time.",
	"network":          "Home Assistant could not be reached.",
	"tls":              "The TLS certificate of Home Assistant could not be verified. Fix the certificate or allow insecure TLS for this connection.",
	"server":           "Home Assistant reported a server error.",
	"invalid_response": "Home Assistant sent a response that could not be understood.",
	"too_large":        "The response from Home Assistant is too large.",
	"invalid_input":    "The request to Home Assistant was not valid.",
}

// fail is a failed call, with a message that never holds response bodies, tokens or entity states.
func fail(code string) *core.IntegrationError {
	return &core.IntegrationError{Code: code, Message: messages[code]}
}

// failWith adds a detail in brackets to the message.
func failWith(code, detail string, cause error) *core.IntegrationError {
	e := fail(code)
	e.Cause = cause
	if detail != "" {
		e.Message = strings.TrimSuffix(e.Message, ".") + " (" + detail + ")."
	}
	return e
}

// errorCode is the short name of a failure, for storage and logs.
func errorCode(err error) string {
	if failure, ok := errors.AsType[*core.IntegrationError](err); ok {
		return failure.Code
	}
	return logs.Kind(err)
}

func hasCode(err error, code string) bool {
	failure, ok := errors.AsType[*core.IntegrationError](err)
	return ok && failure.Code == code
}

// inputError is input that cannot be used: a filter pattern, a field of a notification.
type inputError string

func (e inputError) Error() string { return string(e) }
func (e inputError) Kind() string  { return "HaInputError" }
