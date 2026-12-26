package api

import (
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpPagesList, core.ListPages)
	create(contract.OpPagesCreate, core.CreatePage)
	bind(contract.OpPagesPreview, func(r *Req[none, none, contract.PreviewPageRequest]) (contract.PreviewPageResponse, error) {
		if err := auth.PreviewRequests.Hit(r.User.ID); err != nil {
			return contract.PreviewPageResponse{}, err
		}
		return core.PreviewPage(r.Ctx, r.Body)
	})
	bind(contract.OpPagesGet, func(r *Req[contract.PageParams, none, none]) (contract.DocPage, error) {
		return core.GetPage(r.Ctx, r.Params.Slug)
	})
	bind(contract.OpPagesUpdate, func(r *Req[contract.PageParams, none, contract.UpdatePageRequest]) (contract.DocPage, error) {
		return core.UpdatePage(r.Ctx, r.Params.Slug, r.Body)
	})
	bind(contract.OpPagesDelete, func(r *Req[contract.PageParams, none, none]) (none, error) {
		return none{}, core.DeletePage(r.Ctx, r.Params.Slug)
	})
	bind(contract.OpPageRevisionsList, func(r *Req[contract.PageParams, none, none]) (contract.ListRevisionsResponse, error) {
		return core.ListPageRevisions(r.Ctx, r.Params.Slug)
	})
	bind(contract.OpPageRevisionsGet, func(r *Req[contract.PageRevisionParams, none, none]) (contract.PageRevision, error) {
		return core.GetPageRevision(r.Ctx, r.Params.Slug, r.Params.Rev)
	})
	bind(contract.OpPageRevisionsRestore, func(r *Req[contract.PageRevisionParams, none, none]) (contract.DocPage, error) {
		return core.RestorePageRevision(r.Ctx, r.Params.Slug, r.Params.Rev)
	})
}
