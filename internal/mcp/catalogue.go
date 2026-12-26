package mcp

// catalogue is every tool, in the order tools/list shows them.
var catalogue = []*tool{
	whoami,
	listUpcoming,
	listCompletions, savePreparation, listTasks, getTask, previewTrigger, createTask, updateTask, completeTask, skipTask, snoozeTask, undoCompletion,
	setTaskSteps,
	getAttachment, attachFromURL,
	listRooms, saveRoom, listAssets, getAsset, createAsset, updateAsset,
	getStats, listNotifications, markNotificationsRead,
	search, listPages, getPage, createPage, updatePage, restorePageRevision,
	searchDocuments, getDocument, listDocumentLinks, linkDocument, unlinkDocument,
	updateDefect, listDefects, getDefect, createDefect, setDefectStatus,
	listParts, adjustStock, savePart, linkPart,
	listContacts, getContact, saveContact, linkContact,
	listComments, addComment,
	listCosts, costSummary, createCost, updateCost,
	listCostBooks, getBalances, recordSettlement, listSettlements, updateSettlement, saveCostBook,
	listCostTags, saveCostTag,
	getBudgetStatus, saveCostBudget,
	listCostRecurrences, saveCostRecurrence,
	listHints, saveHint, addServiceLog, listServiceLog, updateServiceLog, listWarranties,
	listInsurancePolicies, getInsurancePolicy, saveInsurancePolicy,
	addAssetNote, listAssetNotes, resolveAssetNote,
}
