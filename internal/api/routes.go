package api

import (
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
)

// node is one segment of the paths of the registry. A fixed segment wins over a parameter.
type node struct {
	fixed   map[string]*node
	param   *node
	methods map[string]route
}

func (n *node) add(segments []string, method string, r route) {
	if len(segments) == 0 {
		if n.methods == nil {
			n.methods = map[string]route{}
		}
		n.methods[method] = r
		return
	}
	next := segments[0]
	if strings.HasPrefix(next, "{") {
		if n.param == nil {
			n.param = &node{}
		}
		n.param.add(segments[1:], method, r)
		return
	}
	if n.fixed == nil {
		n.fixed = map[string]*node{}
	}
	if n.fixed[next] == nil {
		n.fixed[next] = &node{}
	}
	n.fixed[next].add(segments[1:], method, r)
}

func (n *node) find(segments []string) *node {
	if len(segments) == 0 {
		if n.methods == nil {
			return nil
		}
		return n
	}
	if next := n.fixed[segments[0]]; next != nil {
		if found := next.find(segments[1:]); found != nil {
			return found
		}
	}
	if n.param != nil && segments[0] != "" {
		return n.param.find(segments[1:])
	}
	return nil
}

// Router finds the operation of a request.
type Router struct{ root node }

func NewRouter() *Router {
	router := &Router{}
	for _, e := range contract.Endpoints {
		r := routes[e.Info().ID]
		r.meta = e.Info()
		if r.meta.ID == contract.OpOpenapi.ID {
			r.serve = serveOpenAPI
		} else if r.serve == nil {
			r.serve = notPorted
		}
		router.root.add(strings.Split(r.meta.Path, "/"), r.meta.Method, r)
	}
	return router
}

// Versioned says whether a path belongs to the versioned API (/api/v1/, /api/v2/).
func Versioned(path string) bool {
	version, _, below := strings.Cut(strings.TrimPrefix(path, "/api/"), "/")
	return below && strings.HasPrefix(path, "/api/") && slices.Contains(contract.APIVersions, version)
}

// Serve answers a request of the versioned API.
func (router *Router) Serve(c *Call) {
	segments := strings.Split(c.R.URL.EscapedPath(), "/")
	found := router.root.find(segments)
	if found == nil {
		WriteError(c.W, app.NewError(contract.ErrorCodeNotFound, "Not found"))
		return
	}
	method := c.R.Method
	if method == http.MethodHead {
		method = http.MethodGet
	}
	r, ok := found.methods[method]
	if !ok {
		c.W.Header().Set("Allow", strings.Join(slices.Sorted(maps.Keys(found.methods)), ", "))
		WriteError(c.W, app.Invalid(c.R.Method+" method not allowed").WithStatus(http.StatusMethodNotAllowed))
		return
	}
	for i, segment := range strings.Split(r.meta.Path, "/") {
		if strings.HasPrefix(segment, "{") {
			value, err := url.PathUnescape(segments[i])
			if err != nil {
				WriteError(c.W, app.Invalid("Malformed URI"))
				return
			}
			c.R.SetPathValue(strings.Trim(segment, "{}"), value)
		}
	}
	r.serve(c)
}

func notPorted(c *Call) {
	WriteError(c.W, app.NewError(contract.ErrorCodeInternal, "Not implemented").WithStatus(http.StatusNotImplemented))
}
