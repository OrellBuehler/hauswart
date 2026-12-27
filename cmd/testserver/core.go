package main

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"reflect"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/paperless"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

// What a test sets up beside the API (src/lib/testing/core.ts), by name. The context comes first.
var coreFunctions = map[string]any{
	"createAppointment": core.CreateAppointment,
	"createAsset":       core.CreateAsset,
	"createAttachment": func(c *app.Ctx, in core.NewAttachment) (map[string]any, error) {
		added, err := core.AddAttachment(c, in)
		return map[string]any{"id": added.ID, "size": added.Size}, err
	},
	"createContact": core.CreateContact,
	"createCost":    core.CreateCost,
	"createHint":    core.CreateHint,
	"createPage":    core.CreatePage,
	"createRoom":    core.CreateRoom,
	"createTask":    core.CreateTask,
	"recordSuggestion": func(c *app.Ctx, in core.SuggestionInput) (map[string]any, error) {
		s, _, err := core.RecordSuggestion(c, in)
		return map[string]any{"id": s.ID, "kind": s.Kind, "payload": s.Payload}, err
	},
	"saveConnection": func(c *app.Ctx, kind string, userID *string, in connectionInput) (map[string]any, error) {
		saved, err := saveConnection(c, kind, userID, in)
		return map[string]any{"id": saved.ID, "baseUrl": saved.BaseURL}, err
	},
	"pruneFinishedUploads": core.PruneFinishedUploads,
	"resetTwoFactorOf":     auth.ResetTwoFactorOf,
	"resumeUploads":        core.ResumeUploads,
	"sweepTasks":           core.SweepTasks,
	"syncDocuments": func(c *app.Ctx, ignoreBackoff bool) error {
		if ignoreBackoff {
			if err := core.OnConnectionChanged.Emit(c, paperless.Kind); err != nil {
				return err
			}
		}
		return paperless.Sweep(context.Background(), c)
	},
	"updateHousehold": core.UpdateHousehold,
	"updatePage":      core.UpdatePage,
	"upsertFinanceBillTask": func(c *app.Ctx, in core.BillTaskInput) (map[string]any, error) {
		_, taskID, err := core.UpsertFinanceBillTask(c, in)
		return map[string]any{"taskId": taskID}, err
	},
}

type connectionInput struct {
	BaseURL          string
	Token            string
	AllowInsecureTLS bool
	Config           map[string]any
	Enabled          *bool
}

// saveConnection writes the row, without asking an adapter or looking at the host.
func saveConnection(c *app.Ctx, kind string, userID *string, in connectionInput) (saved row.Connection, err error) {
	sealed, err := secrets.Encrypt(in.Token)
	if err != nil {
		return saved, err
	}
	if in.Config == nil {
		in.Config = map[string]any{}
	}
	set := db.Set{"base_url": in.BaseURL, "token_enc": sealed, "allow_insecure_tls": in.AllowInsecureTLS,
		"config_json": in.Config, "enabled": in.Enabled == nil || *in.Enabled}
	existing, err := core.ConnectionOf(c, kind, userID)
	if err != nil {
		return saved, err
	}
	if existing != nil {
		updated, err := db.UpdateOne[row.Connection](c.DB, set, "WHERE id = ?", existing.ID)
		if err != nil {
			return saved, err
		}
		return *updated, nil
	}
	set["kind"], set["user_id"] = kind, userID
	return db.Insert[row.Connection](c.DB, set)
}

// runCore calls one of the functions as the person named, or as nobody.
func runCore(w http.ResponseWriter, r *http.Request) (err error) {
	defer func() {
		if p := recover(); p != nil {
			logs.Panic("server.panic", p)
			err = fmt.Errorf("panic: %v", p)
		}
	}()
	var in struct {
		Fn   string           `json:"fn"`
		As   string           `json:"as"`
		Now  int64            `json:"now"`
		Args []jsontext.Value `json:"args"`
	}
	if err := json.UnmarshalRead(r.Body, &in); err != nil {
		return err
	}
	fn, ok := coreFunctions[in.Fn]
	if !ok {
		return fmt.Errorf("cmd/testserver/core.go has no %s", in.Fn)
	}
	if in.Now == 0 {
		in.Now = clock.Now()
	}
	c := app.New(db.Current().Session(), in.Now)
	if in.As != "" {
		user, err := db.Get[row.User](c.DB, in.As)
		if err != nil || user == nil {
			return fmt.Errorf("no user %s: %v", in.As, err)
		}
		caller := auth.Caller(*user)
		c.User = &caller
		c.Principal = &app.Principal{User: caller, Scopes: contract.Scopes}
	}
	f := reflect.ValueOf(fn)
	args := []reflect.Value{reflect.ValueOf(c)}
	for i := 1; i < f.Type().NumIn(); i++ {
		arg := reflect.New(f.Type().In(i))
		if n := i - 1; n < len(in.Args) {
			if err := json.Unmarshal(in.Args[n], arg.Interface(), json.MatchCaseInsensitiveNames(true)); err != nil {
				return fmt.Errorf("argument %d of %s: %w", n, in.Fn, err)
			}
		}
		args = append(args, arg.Elem())
	}
	results := f.Call(args)
	if err, _ := results[len(results)-1].Interface().(error); err != nil {
		return fmt.Errorf("%s: %w", in.Fn, err)
	}
	if len(results) == 1 {
		_, err := io.WriteString(w, "null")
		return err
	}
	return json.MarshalWrite(w, results[0].Interface())
}
