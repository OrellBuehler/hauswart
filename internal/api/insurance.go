package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpInsurancePoliciesList, core.ListInsurancePolicies)
	create(contract.OpInsurancePoliciesCreate, core.CreateInsurancePolicy)
	get(contract.OpInsurancePoliciesGet, core.GetInsurancePolicy)
	update(contract.OpInsurancePoliciesUpdate, core.UpdateInsurancePolicy)
	remove(contract.OpInsurancePoliciesDelete, core.DeleteInsurancePolicy)
	listOf(contract.OpAssetInsurancePoliciesList, core.ListAssetInsurancePolicies)
}
