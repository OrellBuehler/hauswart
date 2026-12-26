package core

// What a guest sees of a link: nothing the flags of a record and the link itself do not allow.

import (
	"errors"
	"slices"
	"strconv"
	"sync"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/files"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/markdown"
	"github.com/orellbuehler/hauswart/internal/row"
)

// guestPageSections are the sections of the documentation a link shares as a whole.
var guestPageSections = []string{"emergency", "rules", "howto"}

type GuestContact struct {
	ID, Name              string
	Company, Phone, Email *string
}

type GuestFile struct {
	ID, Filename string
	Caption      *string
	Mime         string
}

type GuestHint struct {
	ID, Title, Kind, HTML string
	Files                 []GuestFile
}

type GuestDevice struct {
	ID, Name string
	RoomName *string
	Hints    []GuestHint
}

type GuestPageLink struct{ Slug, Title string }

type GuestPages struct{ Emergency, Rules, Howto, Other []GuestPageLink }

// GuestHome is everything the guest start page shows.
type GuestHome struct {
	HouseholdName               string
	EmergencyContacts, Contacts []GuestContact
	Devices                     []GuestDevice
	Pages                       GuestPages
}

type GuestPage struct{ Title, HTML string }

// pageAccessible says whether a link shows a page: it must be guest visible and either chosen by id or in one of the
// link's page sections.
func pageAccessible(s guestSelection, p row.DocPage) bool {
	if p.ArchivedAt != nil || !p.GuestVisible {
		return false
	}
	return slices.Contains(s.PageIDs, p.ID) ||
		slices.Contains(guestPageSections, p.Section) && slices.Contains(s.Sections, p.Section)
}

const (
	guestRenderMax = 300
	guestRenderTTL = 60_000
)

type guestRender struct {
	html string
	at   int64
}

// guestRenders keeps rendered guest HTML (the token not yet filled in), because anyone with a link can ask.
var guestRenders = struct {
	sync.Mutex
	byKey map[string]guestRender
	// order is the keys as they came, the oldest goes first.
	order []string
}{byKey: map[string]guestRender{}}

func renderGuestHTML(c *app.Ctx, key, md string, secrets bool) (string, error) {
	guestRenders.Lock()
	cached, known := guestRenders.byKey[key]
	guestRenders.Unlock()
	if known && clock.Now()-cached.at < guestRenderTTL {
		return cached.html, nil
	}
	attachments, err := attachmentsByID(c, referencedAttachmentIDs(md))
	if err != nil {
		return "", err
	}
	html, err := markdown.Render(md, markdown.Options{
		Secrets: secrets,
		AttachmentURL: func(id string) string {
			if attachments[id].GuestVisible {
				return guestAttachmentURL(id)
			}
			return ""
		},
		PageURL: func(slug string) string { return guestPageURL(Slugify(slug)) },
	})
	switch {
	case errors.Is(err, markdown.ErrTooLarge):
		logs.Warn("guest.render_failed", "code", "too_large")
		return "", nil
	case errors.Is(err, markdown.ErrTooComplex):
		logs.Warn("guest.render_failed", "code", "too_complex")
		return "", nil
	case err != nil:
		return "", err
	}
	guestRenders.Lock()
	defer guestRenders.Unlock()
	if _, there := guestRenders.byKey[key]; !there {
		if len(guestRenders.order) >= guestRenderMax {
			delete(guestRenders.byKey, guestRenders.order[0])
			guestRenders.order = guestRenders.order[1:]
		}
		guestRenders.order = append(guestRenders.order, key)
	}
	guestRenders.byKey[key] = guestRender{html, clock.Now()}
	return html, nil
}

func guestContacts(contacts []row.Contact) []GuestContact {
	return mapSlice(contacts, func(k row.Contact) GuestContact {
		return GuestContact{ID: k.ID, Name: k.Name, Company: k.Company, Phone: k.Phone, Email: k.Email}
	})
}

func guestPages(c *app.Ctx, s guestSelection) (out GuestPages, err error) {
	out = GuestPages{Emergency: []GuestPageLink{}, Rules: []GuestPageLink{}, Howto: []GuestPageLink{}, Other: []GuestPageLink{}}
	pages, err := db.List[row.DocPage](c.DB, "WHERE archived_at IS NULL AND guest_visible = 1 ORDER BY pinned DESC, sort_order, title, id")
	for _, p := range pages {
		if !pageAccessible(s, p) {
			continue
		}
		group := &out.Other
		switch p.Section {
		case "emergency":
			group = &out.Emergency
		case "rules":
			group = &out.Rules
		case "howto":
			group = &out.Howto
		}
		*group = append(*group, GuestPageLink{p.Slug, p.Title})
	}
	return out, err
}

// guestHintFiles are the guest visible attachments of the hints, by hint.
func guestHintFiles(c *app.Ctx, hintIDs []string) (map[string][]GuestFile, error) {
	out := map[string][]GuestFile{}
	if len(hintIDs) == 0 {
		return out, nil
	}
	files, err := db.List[row.Attachment](c.DB, "WHERE owner_type = 'asset_hint' AND owner_id IN (?) AND guest_visible = 1 ORDER BY created_at, id", db.In(hintIDs))
	for _, f := range files {
		out[f.OwnerID] = append(out[f.OwnerID], GuestFile{ID: f.ID, Filename: f.Filename, Caption: f.Caption, Mime: f.Mime})
	}
	return out, err
}

// guestDevices are the assets of the emergency page and those with a hint for guests.
func guestDevices(c *app.Ctx, l row.GuestLink, token string) ([]GuestDevice, error) {
	hints, err := db.List[row.AssetHint](c.DB, "WHERE guest_visible = 1 ORDER BY pinned DESC, sort_order, created_at, id")
	if err != nil {
		return nil, err
	}
	type device struct {
		ID, Name        string
		ShowOnEmergency bool
		RoomName        *string
	}
	assets, err := db.Query[device](c.DB, `SELECT a.id, a.name, a.show_on_emergency, r.name FROM assets a
		LEFT JOIN rooms r ON r.id = a.room_id WHERE a.archived_at IS NULL ORDER BY a.name, a.id`)
	if err != nil {
		return nil, err
	}
	out, shown := []GuestDevice{}, map[string]int{}
	for _, a := range assets {
		if a.ShowOnEmergency || slices.ContainsFunc(hints, func(h row.AssetHint) bool { return h.AssetID == a.ID }) {
			shown[a.ID] = len(out)
			out = append(out, GuestDevice{ID: a.ID, Name: a.Name, RoomName: a.RoomName, Hints: []GuestHint{}})
		}
	}
	hints = slices.DeleteFunc(hints, func(h row.AssetHint) bool { _, there := shown[h.AssetID]; return !there })
	files, err := guestHintFiles(c, mapSlice(hints, func(h row.AssetHint) string { return h.ID }))
	if err != nil {
		return nil, err
	}
	for _, h := range hints {
		key := "hint:" + h.ID + ":" + strconv.FormatInt(int64(h.UpdatedAt), 10) + ":" + strconv.FormatBool(l.IncludeSecrets)
		html, err := renderGuestHTML(c, key, h.BodyMd, l.IncludeSecrets)
		if err != nil {
			return nil, err
		}
		device := &out[shown[h.AssetID]]
		device.Hints = append(device.Hints, GuestHint{
			ID: h.ID, Title: h.Title, Kind: h.Kind, HTML: fillGuestToken(html, token), Files: append([]GuestFile{}, files[h.ID]...),
		})
	}
	return out, nil
}

// GetGuestHome is the guest start page of a link.
func GetGuestHome(c *app.Ctx, l row.GuestLink, token string) (out GuestHome, err error) {
	selection, err := selectionOf(l)
	if err != nil {
		return out, err
	}
	wants := func(section string) bool { return slices.Contains(selection.Sections, section) }

	shared, err := db.List[row.Contact](c.DB, "WHERE guest_visible = 1 ORDER BY sort_order, name, id")
	if err != nil {
		return out, err
	}
	emergency := []row.Contact{}
	if wants(contract.GuestSectionEmergency) {
		emergency = slices.DeleteFunc(slices.Clone(shared), func(k row.Contact) bool { return !k.Emergency })
	}
	others := []row.Contact{}
	if wants(contract.GuestSectionContacts) {
		others = slices.DeleteFunc(shared, func(k row.Contact) bool {
			return slices.ContainsFunc(emergency, func(e row.Contact) bool { return e.ID == k.ID })
		})
	}
	out.EmergencyContacts, out.Contacts = guestContacts(emergency), guestContacts(others)

	if out.Pages, err = guestPages(c, selection); err != nil {
		return out, err
	}
	out.Devices = []GuestDevice{}
	if wants(contract.GuestSectionDevices) {
		if out.Devices, err = guestDevices(c, l, token); err != nil {
			return out, err
		}
	}
	household, err := GetHousehold(c)
	out.HouseholdName = household.Name
	return out, err
}

// GetGuestPage is a page as the link shows it, nil when it does not.
func GetGuestPage(c *app.Ctx, l row.GuestLink, token, slug string) (*GuestPage, error) {
	selection, err := selectionOf(l)
	if err != nil {
		return nil, err
	}
	page, err := db.Find[row.DocPage](c.DB, "WHERE slug = ?", slug)
	if err != nil || page == nil || !pageAccessible(selection, *page) {
		return nil, err
	}
	html := page.RenderedHTMLGuest
	if l.IncludeSecrets {
		key := "page:" + page.ID + ":" + strconv.FormatInt(page.Rev, 10) + ":true"
		if html, err = renderGuestHTML(c, key, page.BodyMd, true); err != nil {
			return nil, err
		}
	}
	return &GuestPage{Title: page.Title, HTML: fillGuestToken(html, token)}, nil
}

// GetGuestFile is an attachment a guest may download: guest visible itself AND owned by something the link shares (a
// page it shows, or a guest visible hint of a device it lists). Anything else is nil, whether it exists or not.
func GetGuestFile(c *app.Ctx, l row.GuestLink, id string) (*row.Attachment, error) {
	a, err := db.Get[row.Attachment](c.DB, id)
	if err != nil || a == nil || !a.GuestVisible {
		return nil, err
	}
	selection, err := selectionOf(l)
	if err != nil {
		return nil, err
	}
	shared := false
	switch a.OwnerType {
	case "page":
		var page *row.DocPage
		page, err = db.Get[row.DocPage](c.DB, a.OwnerID)
		shared = page != nil && pageAccessible(selection, *page)
	case "asset_hint":
		if slices.Contains(selection.Sections, contract.GuestSectionDevices) {
			shared, err = db.Value[bool](c.DB, `SELECT EXISTS (SELECT 1 FROM asset_hints h JOIN assets a ON a.id = h.asset_id
				WHERE h.id = ? AND h.guest_visible = 1 AND a.archived_at IS NULL)`, a.OwnerID)
		}
	}
	if !shared {
		return nil, err
	}
	return a, err
}

// OpenGuestFile is what to send for a file a guest asks for, nil when the link does not give it or the file is gone.
func OpenGuestFile(c *app.Ctx, l row.GuestLink, id string) (*files.Served, error) {
	a, err := GetGuestFile(c, l, id)
	if err != nil || a == nil {
		return nil, err
	}
	path, err := attachmentPath(*a, "content")
	if err != nil || path == "" {
		if err == nil {
			logs.Warn("guest.file_missing", "id", a.ID)
		}
		return nil, err
	}
	return &files.Served{
		Mime: a.Mime, Filename: a.Filename, Disposition: files.DefaultDisposition(a.Mime), Cache: "no-store", Path: path,
	}, nil
}
