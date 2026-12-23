package core

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"strings"

	"golang.org/x/crypto/ssh"
)

// Keys in the safe storage (ADR-0121): Phoedox finds a private key in a
// file and runs signing or decryption with it, so AI clients only get the
// result. Supported: PEM (PKCS#8, PKCS#1, SEC 1), OpenSSH private keys
// without passphrase, and a bare base64 ed25519 seed or key.

var errNoKey = errors.New("no usable private key")

// parseSafeKey finds a private key in the file content.
func parseSafeKey(data []byte) (crypto.Signer, string, error) {
	rest := data
	for {
		var b *pem.Block
		b, rest = pem.Decode(rest)
		if b == nil {
			break
		}
		var k any
		var err error
		switch b.Type {
		case "PRIVATE KEY":
			k, err = x509.ParsePKCS8PrivateKey(b.Bytes)
		case "RSA PRIVATE KEY":
			k, err = x509.ParsePKCS1PrivateKey(b.Bytes)
		case "EC PRIVATE KEY":
			k, err = x509.ParseECPrivateKey(b.Bytes)
		case "OPENSSH PRIVATE KEY":
			k, err = ssh.ParseRawPrivateKey(pem.EncodeToMemory(b))
		default:
			continue
		}
		if err != nil {
			continue
		}
		if s, kind := signerOf(k); s != nil {
			return s, kind, nil
		}
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(data)))
	if err == nil {
		switch len(raw) {
		case ed25519.SeedSize:
			return ed25519.NewKeyFromSeed(raw), "ed25519", nil
		case ed25519.PrivateKeySize:
			return ed25519.PrivateKey(raw), "ed25519", nil
		}
	}
	return nil, "", errNoKey
}

func signerOf(k any) (crypto.Signer, string) {
	switch v := k.(type) {
	case ed25519.PrivateKey:
		return v, "ed25519"
	case *ed25519.PrivateKey:
		return *v, "ed25519"
	case *ecdsa.PrivateKey:
		return v, "ecdsa"
	case *rsa.PrivateKey:
		return v, "rsa"
	}
	return nil, ""
}

// publicPEM is the public half of a key as PEM (safe to show).
func publicPEM(s crypto.Signer) string {
	der, err := x509.MarshalPKIXPublicKey(s.Public())
	if err != nil {
		return ""
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))
}

// safeSign signs a message: ed25519 signs it as is, ECDSA and RSA
// (PKCS #1 v1.5, or PSS) sign its SHA-256 digest.
func safeSign(s crypto.Signer, kind, scheme string, msg []byte) ([]byte, string, error) {
	switch kind {
	case "ed25519":
		sig, err := s.Sign(rand.Reader, msg, crypto.Hash(0))
		return sig, "ed25519", err
	case "ecdsa":
		d := sha256.Sum256(msg)
		sig, err := s.Sign(rand.Reader, d[:], crypto.SHA256)
		return sig, "ecdsa-sha256", err
	case "rsa":
		d := sha256.Sum256(msg)
		if scheme == "pss" {
			sig, err := s.Sign(rand.Reader, d[:], &rsa.PSSOptions{SaltLength: rsa.PSSSaltLengthEqualsHash, Hash: crypto.SHA256})
			return sig, "rsa-pss-sha256", err
		}
		sig, err := s.Sign(rand.Reader, d[:], crypto.SHA256)
		return sig, "rsa-pkcs1v15-sha256", err
	}
	return nil, "", errNoKey
}

// safeDecrypt decrypts with an RSA key: OAEP with SHA-256 (default) or
// SHA-1, or PKCS #1 v1.5.
func safeDecrypt(s crypto.Signer, kind, scheme string, ct []byte) ([]byte, string, error) {
	k, ok := s.(*rsa.PrivateKey)
	if kind != "rsa" || !ok {
		return nil, "", errors.New("only RSA keys decrypt")
	}
	switch scheme {
	case "", "oaep-sha256":
		pt, err := rsa.DecryptOAEP(sha256.New(), rand.Reader, k, ct, nil)
		return pt, "oaep-sha256", err
	case "oaep-sha1":
		pt, err := rsa.DecryptOAEP(sha1.New(), rand.Reader, k, ct, nil)
		return pt, "oaep-sha1", err
	case "pkcs1v15":
		pt, err := rsa.DecryptPKCS1v15(rand.Reader, k, ct)
		return pt, "pkcs1v15", err
	}
	return nil, "", errors.New("unknown scheme")
}
