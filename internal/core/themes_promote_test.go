package core

import (
	"context"
	"errors"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

func TestThemePromotionAndSuggestions(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, stranger := setup(t)
	admin := Actor{User: store.User{ID: stranger.User.ID, Name: stranger.User.Name, IsAdmin: true}, Via: "web"}
	data := ThemeData{Light: map[string]string{"accent": "#0a5d7d"}}
	mine, err := s.CreateTheme(ctx, admin, ThemeInput{Scope: "user", Name: "Admin's", Data: data})
	if err != nil {
		t.Fatal(err)
	}
	// Admins copy their own personal themes; the personal one stays.
	c, err := s.PromoteTheme(ctx, admin, mine.ID)
	if err != nil {
		t.Fatal(err)
	}
	if c.Scope != "instance" || c.ID == mine.ID || c.Name != "Admin's" {
		t.Fatalf("copy: %+v", c.Theme)
	}
	if v, err := s.GetTheme(ctx, admin, mine.ID); err != nil || v.Scope != "user" {
		t.Fatalf("personal theme changed: %+v %v", v.Theme, err)
	}
	// Others may not promote, not even their own.
	theirs, err := s.CreateTheme(ctx, owner, ThemeInput{Scope: "user", Name: "Neon", Data: data})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.PromoteTheme(ctx, owner, theirs.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("non-admins must not promote: %v", err)
	}
	// Admins cannot promote other people's personal themes directly.
	if _, err := s.PromoteTheme(ctx, admin, theirs.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("admins promote only their own: %v", err)
	}
	// Suggest: only the owner, once (a second call updates the note).
	if _, err := s.SubmitTheme(ctx, reader, theirs.ID, SubmitThemeInput{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("others must not suggest someone's theme: %v", err)
	}
	x, err := s.SubmitTheme(ctx, owner, theirs.ID, SubmitThemeInput{Note: "for night shifts"})
	if err != nil {
		t.Fatal(err)
	}
	if y, err := s.SubmitTheme(ctx, owner, theirs.ID, SubmitThemeInput{Note: "better"}); err != nil || y.ID != x.ID || y.Note != "better" {
		t.Fatalf("second suggestion: %+v %v", y, err)
	}
	cat, _ := s.Themes(ctx, owner, "")
	for _, th := range cat.Available {
		if th.ID == theirs.ID && th.Suggested != "pending" {
			t.Fatalf("catalog state: %q", th.Suggested)
		}
	}
	// Only system admins see and decide suggestions.
	if _, err := s.ThemeSubmissions(ctx, owner); !errors.Is(err, ErrForbidden) {
		t.Fatalf("list for non-admins: %v", err)
	}
	list, err := s.ThemeSubmissions(ctx, admin)
	if err != nil || len(list) != 1 || list[0].Name != "Neon" || list[0].Note != "better" || len(list[0].Swatch) != 8 {
		t.Fatalf("list: %+v %v", list, err)
	}
	if _, err := s.DecideThemeSubmission(ctx, owner, x.ID, true); !errors.Is(err, ErrForbidden) {
		t.Fatalf("non-admins must not decide: %v", err)
	}
	d, err := s.DecideThemeSubmission(ctx, admin, x.ID, true)
	if err != nil || d.Status != "accepted" || d.CopyID == "" {
		t.Fatalf("accept: %+v %v", d, err)
	}
	if cp, err := s.DB.GetTheme(ctx, d.CopyID); err != nil || cp.Scope != "instance" || cp.Name != "Neon" {
		t.Fatalf("accepted copy: %+v %v", cp, err)
	}
	if _, err := s.DecideThemeSubmission(ctx, admin, x.ID, false); err == nil {
		t.Fatal("deciding twice must fail")
	}
	n, _ := s.Notifications(ctx, owner, false, 20)
	found := false
	for _, it := range n.Items {
		found = found || it.Kind == "theme.submission_accepted"
	}
	if !found {
		t.Fatal("the person was not told")
	}
	// A new suggestion can be withdrawn.
	if _, err := s.SubmitTheme(ctx, owner, theirs.ID, SubmitThemeInput{}); err != nil {
		t.Fatal(err)
	}
	if err := s.WithdrawThemeSubmission(ctx, owner, theirs.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.ThemeSubmissions(ctx, admin); len(list) != 0 {
		t.Fatalf("withdrawn still listed: %+v", list)
	}
}
