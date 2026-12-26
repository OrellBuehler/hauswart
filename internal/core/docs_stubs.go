package core

// noteHTML is the HTML a client shows for a note or description (the comment profile), nil for no text. Renderings are
// kept in a bounded in-process cache.
func noteHTML(md *string) *string { panic("not ported: docs/note-html.ts") }

// memberPageURL, guestPageURL and guestAttachmentURL are the links in rendered pages; the token goes in later (fillGuestToken).
func memberPageURL(slug string) string         { panic("not ported: docs/render.ts") }
func guestPageURL(slug string) string          { panic("not ported: docs/render.ts") }
func guestAttachmentURL(id string) string      { panic("not ported: docs/render.ts") }
func fillGuestToken(html, token string) string { panic("not ported: docs/render.ts") }

// referencedAttachmentIDs are the attachments a page shows or links to.
func referencedAttachmentIDs(md string) []string { panic("not ported: docs/render.ts") }

// markdownError is a rendering that was refused, as the API answers it.
func markdownError(err error) error { panic("not ported: api/errors.ts markdownApiError") }
