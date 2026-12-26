// Package mcp is the MCP server of hauswart. It is a REST client of the versioned API like any other: its tools reach
// the household only through the contract's operations, with the token they were given.
package mcp

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"uuid"

	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
)

// Options say which API a server talks to, and as whom.
type Options struct {
	Do Do
	// URL the API's paths are appended to.
	URL, Token string
	Me         contract.User
	Scopes     []string
	Household  contract.Household
	Version    string
}

// Server offers the tools the token's scopes allow. It holds no state between messages.
type Server struct {
	base    session
	tools   []*tool
	version string
}

const instructions = `hauswart manages one household's apartment: recurring maintenance tasks (cleaning, filters, plants, payments), devices, plants and vehicles (assets; vehicles have an odometer, a fuel log and tire sets), rooms, documentation pages (manuals, how-tos, emergency information), defects, spare parts with stock, contacts, insurance policies, comments and notifications. search finds across all of them. Invoices, receipts and manuals that live in the user's own document system (Paperless-ngx) are found with search_documents and linked to assets, rooms, tasks and more with link_document; that needs a connected document system. A task can carry steps that say how to do it (get_task shows them, set_task_steps writes them); when a task has none, write them from the manual of its device (get_task lists its files, get_attachment reads a PDF a range of pages at a time) or from the manufacturer's site, with pictures from attach_from_url or imageUrl. Receipts the household uploads in the app wait in a queue for you to book: list_ai_tasks shows them, get_ai_task shows the receipt with everything needed to book it, complete_ai_task or dismiss_ai_task closes it. Dates are YYYY-MM-DD in the household's time zone (whoami shows today). Ids come from the list tools; rooms, assets and people can also be given by name. Start with list_upcoming to see what is due. Fields that are empty are left out of results.`

const noRead = "The token has no read scope; the MCP server needs at least read."

// New builds a server for a token somebody has already looked up.
func New(o Options) (*Server, error) {
	if !slices.Contains(o.Scopes, "read") {
		return nil, errors.New(noRead)
	}
	srv := &Server{
		base: session{
			api:       &client{o.Do, o.URL, o.Token},
			me:        o.Me,
			scopes:    o.Scopes,
			household: o.Household,
			now:       clock.Now,
			newKey:    func() string { return uuid.NewV4().String() },
		},
		version: o.Version,
	}
	for _, t := range catalogue {
		if !slices.ContainsFunc(t.needs(), func(scope string) bool { return !slices.Contains(o.Scopes, scope) }) {
			srv.tools = append(srv.tools, t)
		}
	}
	if testHook != nil {
		testHook(srv)
	}
	return srv, nil
}

// testHook adjusts a server in the build the TypeScript tests drive (tag mcptest); nil otherwise.
var testHook func(*Server)

// Connect asks the API who the token is (the stdio server), and builds the server for it.
func Connect(ctx context.Context, o Options) (*Server, error) {
	s := &session{ctx: ctx, api: &client{o.Do, o.URL, o.Token}}
	me, err := get(s, contract.OpAuthMe, nil)
	if err == nil {
		o.Household, err = get(s, contract.OpHouseholdGet, nil)
	}
	if err != nil {
		return nil, errors.New(handshakeMessage(o.URL, err))
	}
	o.Me, o.Scopes = me.User, me.Scopes
	return New(o)
}

// handshakeMessage turns a rejected token or an unreachable server into one actionable message.
func handshakeMessage(url string, err error) string {
	var e *apiError
	if !errors.As(err, &e) {
		return "Could not reach " + url + ": " + err.Error()
	}
	switch e.code {
	case contract.ErrorCodeUnauthenticated:
		return url + " rejected the token (401): it is wrong, expired or revoked. Create a new token of kind mcp in Settings > API tokens."
	case contract.ErrorCodeSetupRequired:
		return url + " has not been set up yet: open it in a browser and create the first user."
	case contract.ErrorCodeForbidden:
		return noRead
	case contract.ErrorCodeRateLimited:
		return "hauswart is rate limiting this token; try again shortly."
	}
	return "hauswart answered " + strconv.Itoa(e.status) + " " + e.code + ": " + e.message
}

func (srv *Server) instructions() string {
	if slices.Contains(srv.base.scopes, "write") {
		return instructions
	}
	return instructions + " This token is read-only: tools that change data are not available."
}
