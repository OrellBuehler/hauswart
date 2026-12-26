package api

import "context"

// Context ends when the client hangs up; what waits for the network takes it.
func (r *Req[P, Q, B]) Context() context.Context { return r.Call.R.Context() }
