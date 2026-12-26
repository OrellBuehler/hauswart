package auth

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json/v2"
	"slices"
	"testing"

	"github.com/go-webauthn/webauthn/protocol/webauthncbor"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	present    = 1
	verified   = 4
	backupable = 8
	backedUp   = 16
	attested   = 64
	extended   = 128
)

// device is a passkey as a phone holds it, for the algorithms and refusals the API tests do not reach.
type device struct {
	id, cose []byte
	alg      int
	key      crypto.Signer
	counter  uint32
}

func newDevice(t *testing.T, alg int) *device {
	t.Helper()
	d := &device{id: make([]byte, 16), alg: alg}
	rand.Read(d.id)
	var cose map[int]any
	switch alg {
	case -7, -35:
		curve, crv := elliptic.P256(), 1
		if alg == -35 {
			curve, crv = elliptic.P384(), 2
		}
		key, err := ecdsa.GenerateKey(curve, rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		public, err := key.PublicKey.Bytes()
		if err != nil {
			t.Fatal(err)
		}
		half := (len(public) - 1) / 2
		d.key, cose = key, map[int]any{1: 2, 3: alg, -1: crv, -2: public[1 : 1+half], -3: public[1+half:]}
	case -8:
		public, key, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		d.key, cose = key, map[int]any{1: 1, 3: alg, -1: 6, -2: []byte(public)}
	case -257:
		key, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatal(err)
		}
		d.key, cose = key, map[int]any{1: 3, 3: alg, -1: key.N.Bytes(), -2: []byte{1, 0, 1}}
	}
	encoded, err := webauthncbor.Marshal(cose)
	if err != nil {
		t.Fatal(err)
	}
	d.cose = encoded
	return d
}

func (d *device) sign(data []byte) []byte {
	var hash crypto.Hash
	if d.alg != -8 {
		hash = crypto.SHA256
		if d.alg == -35 {
			hash = crypto.SHA384
		}
		h := hash.New()
		h.Write(data)
		data = h.Sum(nil)
	}
	signature, err := d.key.Sign(rand.Reader, data, hash)
	if err != nil {
		panic(err)
	}
	return signature
}

// answer is how a ceremony goes; the zero value is a good one.
type answer struct {
	origin, rpID string
	flags        byte
	client       map[string]any
	format       string
	statement    map[string]any
	extensions   map[string]any
	rawID        string
}

func (a answer) clientData(kind, challenge string) []byte {
	data := map[string]any{"type": kind, "challenge": challenge, "origin": "http://localhost", "crossOrigin": false}
	if a.origin != "" {
		data["origin"] = a.origin
	}
	for k, v := range a.client {
		data[k] = v
	}
	out, _ := json.Marshal(data)
	return out
}

func (d *device) authData(a answer, credential []byte) []byte {
	rpID := a.rpID
	if rpID == "" {
		rpID = "localhost"
	}
	flags := a.flags
	if flags == 0 {
		flags = present | verified
	}
	var extensions []byte
	if a.extensions != nil {
		extensions, _ = webauthncbor.Marshal(a.extensions)
		flags |= extended
	}
	if credential != nil {
		flags |= attested
	}
	hash := sha256.Sum256([]byte(rpID))
	return slices.Concat(hash[:], []byte{flags}, binary.BigEndian.AppendUint32(nil, d.counter), credential, extensions)
}

var b64 = base64.RawURLEncoding.EncodeToString

func (d *device) create(challenge string, a answer) contract.CreatePasskeyRequestCredential {
	data := a.clientData("webauthn.create", challenge)
	authData := d.authData(a, slices.Concat(make([]byte, 16), binary.BigEndian.AppendUint16(nil, uint16(len(d.id))), d.id, d.cose))
	format, statement := a.format, a.statement
	if format == "" {
		format = "none"
	}
	if format == "packed" && statement == nil {
		hash := sha256.Sum256(data)
		statement = map[string]any{"alg": d.alg, "sig": d.sign(slices.Concat(authData, hash[:]))}
	}
	if statement == nil {
		statement = map[string]any{}
	}
	object, _ := webauthncbor.Marshal(map[string]any{"fmt": format, "attStmt": statement, "authData": authData})
	raw := a.rawID
	if raw == "" {
		raw = b64(d.id)
	}
	return contract.CreatePasskeyRequestCredential{ID: b64(d.id), RawID: raw, Type: "public-key",
		Response: contract.CreatePasskeyRequestCredentialResponse{ClientDataJSON: b64(data), AttestationObject: b64(object)}}
}

func (d *device) get(challenge string, a answer) contract.PasskeySignInRequestCredential {
	data := a.clientData("webauthn.get", challenge)
	authData := d.authData(a, nil)
	hash := sha256.Sum256(data)
	raw := a.rawID
	if raw == "" {
		raw = b64(d.id)
	}
	return contract.PasskeySignInRequestCredential{ID: b64(d.id), RawID: raw, Type: "public-key",
		Response: contract.PasskeySignInRequestCredentialResponse{ClientDataJSON: b64(data), AuthenticatorData: b64(authData),
			Signature: b64(d.sign(slices.Concat(authData, hash[:])))}}
}

func passkeyFixture(t *testing.T) (c *app.Ctx, rp RelyingParty, add func(*device, answer) (row.Passkey, error), signIn func(*device, answer) bool) {
	s := golden.NewDB(t).Session()
	user, err := db.Insert[row.User](s, db.Set{"username": "ada", "password_hash": "x"})
	if err != nil {
		t.Fatal(err)
	}
	c = app.New(s, 1_800_000_000_000)
	c.User = &app.User{ID: user.ID, Username: "ada"}
	rp = RelyingPartyAt("http://localhost")
	challenge := 0
	next := func(owner string) string {
		challenge++
		value := b64(binary.BigEndian.AppendUint64(make([]byte, 24), uint64(challenge)))
		rememberChallenge(value, owner, c.Now)
		return value
	}
	add = func(d *device, a answer) (row.Passkey, error) {
		return AddPasskey(c, rp, "Phone", d.create(next(user.ID), a))
	}
	signIn = func(d *device, a answer) bool {
		t.Helper()
		who, err := VerifyPasskey(c, rp, d.get(next(""), a))
		if err != nil {
			t.Fatal(err)
		}
		return who != nil && who.ID == user.ID
	}
	return c, rp, add, signIn
}

func TestPasskeyAlgorithms(t *testing.T) {
	c, _, add, signIn := passkeyFixture(t)
	for _, alg := range []int{-8, -7, -257} {
		for _, format := range []string{"none", "packed"} {
			d := newDevice(t, alg)
			record, err := add(d, answer{format: format})
			if err != nil {
				t.Fatalf("%d %s: %v", alg, format, err)
			}
			if record.PublicKey != b64(d.cose) || record.CredentialID != b64(d.id) || record.BackedUp || record.Counter != 0 {
				t.Errorf("%d %s stored %+v", alg, format, record)
			}
			if !signIn(d, answer{}) || !signIn(d, answer{}) {
				t.Errorf("%d %s does not sign in", alg, format)
			}
		}
	}
	// Counter, backup state and extension outputs of a synced key.
	d := newDevice(t, -7)
	d.counter = 3
	synced := answer{flags: present | verified | backupable | backedUp, extensions: map[string]any{"credProtect": 2},
		client: map[string]any{"crossOrigin": true}}
	record, err := add(d, synced)
	if err != nil || record.Counter != 3 || !record.BackedUp || record.PublicKey != b64(d.cose) {
		t.Fatalf("%+v %v", record, err)
	}
	d.counter = 4
	if !signIn(d, synced) {
		t.Error("the synced key does not sign in")
	}
	stored, err := db.Get[row.Passkey](c.DB, record.ID)
	if err != nil || stored.Counter != 4 || stored.LastUsedAt == nil {
		t.Errorf("%+v %v", stored, err)
	}
}

func TestPasskeyRefusals(t *testing.T) {
	c, rp, add, signIn := passkeyFixture(t)
	known := newDevice(t, -7)
	if _, err := add(known, answer{}); err != nil {
		t.Fatal(err)
	}
	bad := map[string]answer{
		"another port":                     {origin: "http://localhost:81"},
		"a path behind the origin":         {origin: "http://localhost/x"},
		"the origin in capitals":           {origin: "http://LOCALHOST"},
		"another site":                     {rpID: "example.org"},
		"nobody there":                     {flags: verified},
		"not unlocked":                     {flags: present},
		"backed up but not to be":          {flags: present | verified | backedUp},
		"framed by another site":           {client: map[string]any{"crossOrigin": true, "topOrigin": "https://example.org"}},
		"a top origin without a frame":     {client: map[string]any{"topOrigin": "http://localhost"}},
		"an id that differs from rawId":    {rawID: b64([]byte("another"))},
		"a token binding without a status": {client: map[string]any{"tokenBinding": map[string]any{}}},
	}
	for name, a := range bad {
		if _, err := add(newDevice(t, -7), a); !app.HasCode(err, contract.ErrorCodeInvalidRequest) {
			t.Errorf("adding with %s: %v", name, err)
		}
		if signIn(known, a) {
			t.Errorf("signed in with %s", name)
		}
	}
	for name, a := range map[string]answer{
		"an unknown format":                  {format: "made-up"},
		"a statement where none is":          {statement: map[string]any{"alg": -7}},
		"a self attestation that fits not":   {format: "packed", statement: map[string]any{"alg": -7, "sig": []byte("no")}},
		"a self attestation of another kind": {format: "packed", statement: map[string]any{"alg": -8, "sig": []byte("no")}},
	} {
		if _, err := add(newDevice(t, -7), a); !app.HasCode(err, contract.ErrorCodeInvalidRequest) {
			t.Errorf("adding with %s: %v", name, err)
		}
	}
	if _, err := add(newDevice(t, -35), answer{}); !app.HasCode(err, contract.ErrorCodeInvalidRequest) {
		t.Errorf("adding an algorithm that was not offered: %v", err)
	}
	// An answer to a creation is no answer to a sign-in.
	wrong := known.create(b64([]byte("creation")), answer{})
	rememberChallenge(b64([]byte("creation")), "", c.Now)
	who, err := VerifyPasskey(c, rp, contract.PasskeySignInRequestCredential{ID: wrong.ID, RawID: wrong.RawID, Type: wrong.Type,
		Response: contract.PasskeySignInRequestCredentialResponse{ClientDataJSON: wrong.Response.ClientDataJSON,
			AuthenticatorData: b64(known.authData(answer{}, nil)), Signature: b64(known.sign(nil))}})
	if who != nil || err != nil {
		t.Errorf("a creation signed in: %v %v", who, err)
	}
	if !signIn(known, answer{}) {
		t.Error("the passkey itself stopped working")
	}
}

func TestCodeBehindPassword(t *testing.T) {
	for password, want := range map[string]string{"secret123456": "secret", "1234567": "1", "a\n000000": "a\n", "é123456": "é"} {
		before, code, ok := codeBehind(password)
		if !ok || before != want || before+code != password {
			t.Errorf("%q: %q %q %v", password, before, code, ok)
		}
	}
	for _, password := range []string{"", "123456", "secret12345", "secret 12345x", "secret١٢٣٤٥٦"} {
		if _, _, ok := codeBehind(password); ok {
			t.Errorf("%q holds a code", password)
		}
	}
}
