package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpCommentsList, core.ListComments)
	bind(contract.OpCommentsCreate, func(r *Req[none, none, contract.CreateCommentRequest]) (contract.Comment, error) {
		return core.CreateComment(r.Context(), r.Ctx, r.Body)
	})
	update(contract.OpCommentsUpdate, core.UpdateComment)
	remove(contract.OpCommentsDelete, core.DeleteComment)
}
