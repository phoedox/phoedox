package core

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"testing"

	"golang.org/x/crypto/ssh"

	"github.com/phoedox/phoedox/internal/secret"
	"github.com/phoedox/phoedox/internal/store"
)

func TestSafeKeys(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(priv)
	pkcs8 := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	blk, _ := ssh.MarshalPrivateKey(priv, "")
	openssh := pem.EncodeToMemory(blk)
	seed := []byte(base64.StdEncoding.EncodeToString(priv.Seed()))
	for name, data := range map[string][]byte{"pkcs8": pkcs8, "openssh": openssh, "seed": seed} {
		k, kind, err := parseSafeKey(data)
		if err != nil || kind != "ed25519" {
			t.Fatalf("%s: %v %s", name, err, kind)
		}
		sig, alg, err := safeSign(k, kind, "", []byte("release 1.2.3"))
		if err != nil || alg != "ed25519" || !ed25519.Verify(pub, []byte("release 1.2.3"), sig) {
			t.Fatalf("%s: signature does not verify (%v)", name, err)
		}
	}
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	ecDER, _ := x509.MarshalECPrivateKey(ec)
	k, kind, err := parseSafeKey(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: ecDER}))
	if err != nil || kind != "ecdsa" {
		t.Fatalf("ec: %v %s", err, kind)
	}
	sig, _, _ := safeSign(k, kind, "", []byte("x"))
	d := sha256.Sum256([]byte("x"))
	if !ecdsa.VerifyASN1(&ec.PublicKey, d[:], sig) {
		t.Fatal("ecdsa signature does not verify")
	}
	if _, _, err := parseSafeKey([]byte("just a recovery code list")); err == nil {
		t.Fatal("text taken for a key")
	}
}

func TestSafeStorage(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, stranger := setup(t)
	s.Box, _ = secret.New(bytes.Repeat([]byte{7}, 32))
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Releases"})
	if err != nil {
		t.Fatal(err)
	}
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	_ = s.SetMember(ctx, owner, p.Slug, stranger.User.Email, store.RoleEditor)
	editor := stranger
	rk, _ := rsa.GenerateKey(rand.Reader, 2048)
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(rk)})

	// Writing: editors yes, readers no; a file is sealed and the key found.
	if _, err := s.SafePut(ctx, reader, "project", p.Slug, SafePutInput{Name: "k.pem", Content: keyPEM}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("readers must not write: %v", err)
	}
	f, err := s.SafePut(ctx, editor, "project", p.Slug, SafePutInput{Name: "release.pem", Content: keyPEM})
	if err != nil || f.KeyKind != "rsa" || f.PublicKey == "" || f.Size != len(keyPEM) {
		t.Fatalf("put: %+v %v", f, err)
	}
	raw, _ := s.DB.SafeFile(ctx, f.ID)
	if raw.Data == "" || string(keyPEM) == raw.Data {
		t.Fatal("content is stored in plain text")
	}
	// Same name replaces, keeping the id.
	if g, err := s.SafePut(ctx, editor, "project", p.Slug, SafePutInput{Name: "release.pem", Content: keyPEM, Description: "v2"}); err != nil || g.ID != f.ID {
		t.Fatalf("replace: %+v %v", g, err)
	}
	if _, err := s.SafeList(ctx, reader, p.Slug); !errors.Is(err, ErrForbidden) {
		t.Fatalf("readers must not list: %v", err)
	}
	l, err := s.SafeList(ctx, editor, p.Slug)
	if err != nil || len(l.Files) != 1 || l.CanApprove {
		t.Fatalf("editor list: %+v %v", l, err)
	}
	// People read the content (the server checks their identity first).
	if _, data, err := s.SafeContent(ctx, editor, f.ID); err != nil || string(data) != string(keyPEM) {
		t.Fatalf("content: %v", err)
	}

	// AI: actions need an approval; the first call files a request.
	ai := Actor{User: owner.User, Via: "mcp", TokenID: "oauth:client1"}
	msg := []byte("artifact sha")
	res, err := s.SafeSign(ctx, ai, p.Slug, "release.pem", msg, "", "sign release 1.0")
	if err != nil || res.Status != "approval_needed" || res.Signature != "" || res.Link == "" {
		t.Fatalf("first sign: %+v %v", res, err)
	}
	if again, _ := s.SafeSign(ctx, ai, p.Slug, "release.pem", msg, "", ""); again.Status != "approval_needed" {
		t.Fatalf("second sign: %+v", again)
	}
	if _, _, err := s.SafeContent(ctx, ai, f.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("AI must not use the people's read: %v", err)
	}
	l, _ = s.SafeList(ctx, owner, p.Slug)
	if len(l.Requests) != 1 || l.Requests[0].Scope != SafeUse || l.Requests[0].Client != "oauth" || !l.CanApprove {
		t.Fatalf("requests: %+v", l)
	}
	req := l.Requests[0]
	// Editors approve only when the owner allows it; AI clients never.
	if _, err := s.SafeDecide(ctx, editor, req.ID, true, 15); !errors.Is(err, ErrForbidden) {
		t.Fatalf("editor approved: %v", err)
	}
	if _, err := s.SafeDecide(ctx, ai, req.ID, true, 15); !errors.Is(err, ErrForbidden) {
		t.Fatalf("AI approved itself: %v", err)
	}
	if _, err := s.SafeDecide(ctx, owner, req.ID, true, 15); err != nil {
		t.Fatal(err)
	}
	res, err = s.SafeSign(ctx, ai, p.Slug, "release.pem", msg, "", "")
	if err != nil || res.Status != "ok" || res.Algorithm != "rsa-pkcs1v15-sha256" {
		t.Fatalf("approved sign: %+v %v", res, err)
	}
	sig, _ := base64.StdEncoding.DecodeString(res.Signature)
	d := sha256.Sum256(msg)
	if err := rsa.VerifyPKCS1v15(&rk.PublicKey, 5, d[:], sig); err != nil { // 5 = crypto.SHA256
		t.Fatalf("signature: %v", err)
	}
	// Decrypt with the same approval.
	ct, _ := rsa.EncryptOAEP(sha256.New(), rand.Reader, &rk.PublicKey, []byte("db-password"), nil)
	if res, err := s.SafeDecrypt(ctx, ai, p.Slug, "release.pem", ct, "", ""); err != nil || res.Plaintext != "db-password" {
		t.Fatalf("decrypt: %+v %v", res, err)
	}
	// Another AI session needs its own approval.
	other := Actor{User: owner.User, Via: "mcp", TokenID: "chat:x"}
	if res, _ := s.SafeSign(ctx, other, p.Slug, "release.pem", msg, "", ""); res.Status != "approval_needed" {
		t.Fatalf("other session: %+v", res)
	}
	// Reading the file is a separate approval.
	if res, _ := s.SafeRead(ctx, ai, p.Slug, "release.pem", "show me"); res.Status != "approval_needed" || res.Content != "" {
		t.Fatalf("read without approval: %+v", res)
	}
	// Revoking ends the approval at once.
	if _, err := s.SafeRevoke(ctx, owner, req.ID); err != nil {
		t.Fatal(err)
	}
	if res, _ := s.SafeSign(ctx, ai, p.Slug, "release.pem", msg, "", ""); res.Status != "approval_needed" {
		t.Fatalf("after revoke: %+v", res)
	}
	// With the setting, editors approve.
	if err := s.SetSafeEditorsApprove(ctx, editor, p.Slug, true); !errors.Is(err, ErrForbidden) {
		t.Fatalf("editors must not change the setting: %v", err)
	}
	if err := s.SetSafeEditorsApprove(ctx, owner, p.Slug, true); err != nil {
		t.Fatal(err)
	}
	l, _ = s.SafeList(ctx, editor, p.Slug)
	var read store.SafeGrant
	for _, r := range l.Requests {
		if r.Scope == SafeRead && r.Session == ai.String() {
			read = r.SafeGrant
		}
	}
	if !l.CanApprove || read.ID == "" {
		t.Fatalf("editor with setting: %+v", l)
	}
	if _, err := s.SafeDecide(ctx, editor, read.ID, true, 5); err != nil {
		t.Fatal(err)
	}
	if res, err := s.SafeRead(ctx, ai, p.Slug, "release.pem", ""); err != nil || res.Status != "ok" || res.Content != string(keyPEM) || res.Encoding != "text" {
		t.Fatalf("approved read: %+v %v", res.Status, err)
	}
	// Delete.
	if err := s.SafeDelete(ctx, reader, f.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("reader deleted: %v", err)
	}
	if err := s.SafeDelete(ctx, editor, f.ID); err != nil {
		t.Fatal(err)
	}
	if l, _ := s.SafeList(ctx, owner, p.Slug); len(l.Files) != 0 || len(l.Requests) != 0 {
		t.Fatalf("after delete: %+v", l)
	}
}

func TestSafeStorageOrg(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, stranger := setup(t)
	s.Box, _ = secret.New(bytes.Repeat([]byte{7}, 32))
	admin := Actor{User: store.User{ID: stranger.User.ID, Name: stranger.User.Name, IsAdmin: true}, Via: "web"}
	o, err := s.CreateOrg(ctx, admin, OrgInput{Name: "Firma", AdminEmail: "owner@x.de"})
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Team", Org: &o.Slug})
	if err != nil {
		t.Fatal(err)
	}
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleEditor)
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(priv)
	key := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	if _, err := s.SafePut(ctx, reader, "org", o.Slug, SafePutInput{Name: "company.pem", Content: key}); err == nil {
		t.Fatal("non-admins must not write to the organization's storage")
	}
	f, err := s.SafePut(ctx, owner, "org", o.Slug, SafePutInput{Name: "company.pem", Content: key})
	if err != nil {
		t.Fatal(err)
	}
	// The project sees the org file; its editor may not manage it.
	l, err := s.SafeList(ctx, reader, p.Slug)
	if err != nil || len(l.Files) != 1 || !l.Files[0].Org || l.Files[0].CanManage {
		t.Fatalf("project list: %+v %v", l, err)
	}
	ai := Actor{User: reader.User, Via: "mcp", TokenID: "tok"}
	if res, _ := s.SafeSign(ctx, ai, p.Slug, "company.pem", []byte("x"), "", ""); res.Status != "approval_needed" {
		t.Fatalf("org sign: %+v", res)
	}
	ol, err := s.OrgSafeList(ctx, owner, o.Slug)
	if err != nil || len(ol.Requests) != 1 || ol.Requests[0].Project != p.Slug {
		t.Fatalf("org requests: %+v %v", ol, err)
	}
	if _, err := s.SafeDecide(ctx, reader, ol.Requests[0].ID, true, 15); err == nil {
		t.Fatal("project editors must not approve org files")
	}
	if _, err := s.SafeDecide(ctx, owner, ol.Requests[0].ID, true, 15); err != nil {
		t.Fatal(err)
	}
	if res, err := s.SafeSign(ctx, ai, p.Slug, f.ID, []byte("x"), "", ""); err != nil || res.Status != "ok" {
		t.Fatalf("org sign approved: %+v %v", res, err)
	}
}
