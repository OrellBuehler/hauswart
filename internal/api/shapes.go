package api

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
)

// Most operations are one call of a service. These bind them by their shape; bind takes the rest.

type of[P, Q, B, R any] = contract.Endpoint[P, Q, B, R]

func read[R any](e of[none, none, none, R], f func(*app.Ctx) (R, error)) {
	bind(e, func(r *Req[none, none, none]) (R, error) { return f(r.Ctx) })
}

func list[Q, R any](e of[none, Q, none, R], f func(*app.Ctx, Q) (R, error)) {
	bind(e, func(r *Req[none, Q, none]) (R, error) { return f(r.Ctx, r.Query) })
}

func create[B, R any](e of[none, none, B, R], f func(*app.Ctx, B) (R, error)) {
	bind(e, func(r *Req[none, none, B]) (R, error) { return f(r.Ctx, r.Body) })
}

func get[R any](e of[contract.IDParams, none, none, R], f func(*app.Ctx, string) (R, error)) {
	bind(e, func(r *Req[contract.IDParams, none, none]) (R, error) { return f(r.Ctx, r.Params.ID) })
}

func listOf[Q, R any](e of[contract.IDParams, Q, none, R], f func(*app.Ctx, string, Q) (R, error)) {
	bind(e, func(r *Req[contract.IDParams, Q, none]) (R, error) { return f(r.Ctx, r.Params.ID, r.Query) })
}

func update[B, R any](e of[contract.IDParams, none, B, R], f func(*app.Ctx, string, B) (R, error)) {
	bind(e, func(r *Req[contract.IDParams, none, B]) (R, error) { return f(r.Ctx, r.Params.ID, r.Body) })
}

func remove(e of[contract.IDParams, none, none, none], f func(*app.Ctx, string) error) {
	bind(e, func(r *Req[contract.IDParams, none, none]) (none, error) { return none{}, f(r.Ctx, r.Params.ID) })
}
