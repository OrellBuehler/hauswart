package mcp

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// toolError is a failure the model can act on: it names the API's error code.
type toolError struct{ code, message string }

func (e *toolError) Error() string { return e.message }

func refuse(code, message string, args ...any) error {
	if len(args) > 0 {
		message = fmt.Sprintf(message, args...)
	}
	return &toolError{code, message}
}

func invalid(message string, args ...any) error {
	return refuse(contract.ErrorCodeInvalidRequest, message, args...)
}

func notFound(message string, args ...any) error {
	return refuse(contract.ErrorCodeNotFound, message, args...)
}

const unreachable = "unreachable"

// describe is the code and message a failed tool call answers with.
func describe(err error) (code, message string) {
	var te *toolError
	var ae *apiError
	var network *transportError
	switch {
	case errors.As(err, &te):
		return te.code, te.message
	case errors.As(err, &ae):
		if detail := describeDetails(ae.details); detail != "" {
			return ae.code, ae.message + " (" + detail + ")"
		}
		return ae.code, ae.message
	case errors.As(err, &network):
		var timeout net.Error
		if errors.Is(err, context.DeadlineExceeded) || errors.As(err, &timeout) && timeout.Timeout() {
			return unreachable, "The hauswart server timed out."
		}
		return unreachable, "Could not reach the hauswart server: " + network.Error()
	}
	return contract.ErrorCodeInternal, err.Error()
}

// describeDetails writes the details of a 400 (`body.title: Too small; ...`) or the people of a cost book's 409.
func describeDetails(details any) string {
	sources, ok := details.(*schema.Obj)
	if !ok {
		return ""
	}
	var lines []string
	for _, source := range sources.Keys {
		if people, ok := sources.Get(source).([]any); ok && source == "people" {
			names := make([]string, len(people))
			for i, p := range people {
				names[i] = describePerson(p)
			}
			lines = append(lines, "people: "+strings.Join(names, ", "))
			continue
		}
		flat, ok := sources.Get(source).(*schema.Obj)
		if !ok {
			continue
		}
		forms, _ := flat.Get("formErrors").([]any)
		for _, m := range forms {
			lines = append(lines, fmt.Sprintf("%s: %v", source, m))
		}
		fields, ok := flat.Get("fieldErrors").(*schema.Obj)
		if !ok {
			continue
		}
		for _, field := range fields.Keys {
			messages, _ := fields.Get(field).([]any)
			texts := make([]string, len(messages))
			for i, m := range messages {
				texts[i] = fmt.Sprint(m)
			}
			lines = append(lines, source+"."+field+": "+strings.Join(texts, ", "))
		}
	}
	return strings.Join(lines, "; ")
}

// describePerson is `Carla (3 entries, 1 payment)`: what somebody is part of in a cost book.
func describePerson(v any) string {
	p, ok := v.(*schema.Obj)
	if !ok {
		return "Somebody"
	}
	name, ok := p.Get("name").(string)
	if !ok {
		name = "Somebody"
	}
	var parts []string
	if n, _ := p.Get("entryCount").(float64); n != 0 {
		parts = append(parts, plural(int(n), "entry", "entries"))
	}
	if n, _ := p.Get("settlementCount").(float64); n != 0 {
		parts = append(parts, plural(int(n), "payment"))
	}
	if len(parts) == 0 {
		return name
	}
	return name + " (" + strings.Join(parts, ", ") + ")"
}
