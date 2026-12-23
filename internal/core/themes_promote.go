package core

import (
	"context"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
)

// Platform themes from personal ones: system admins copy their own
// personal themes to the instance; everyone else suggests a personal theme
// and a system admin accepts it (a copy becomes an instance theme) or
// declines it. The personal theme always stays as it is.

// ownPersonalTheme loads a personal theme of the actor.
func (s *Service) ownPersonalTheme(ctx context.Context, a Actor, id string) (store.Theme, error) {
	if err := s.fullUser(a); err != nil {
		return store.Theme{}, err
	}
	t, err := s.DB.GetTheme(ctx, id)
	if err != nil {
		return t, err
	}
	if t.Scope != "user" || t.OwnerID != a.User.ID {
		return t, ErrNotFound
	}
	return t, nil
}

// copyToInstance stores a copy of a theme as an instance theme.
func (s *Service) copyToInstance(ctx context.Context, a Actor, t store.Theme) (store.Theme, error) {
	now := store.Now()
	c := store.Theme{ID: newID(), Scope: "instance", Name: t.Name, Data: t.Data, CSS: t.CSS, CreatedBy: a.User.ID, CreatedAt: now, UpdatedAt: now}
	if c.CSS != "" {
		c.CSSReleased = s.appVersion()
	}
	if err := s.DB.SaveTheme(ctx, c); err != nil {
		return c, err
	}
	return c, nil
}

// PromoteTheme copies one of the admin's personal themes to the platform.
func (s *Service) PromoteTheme(ctx context.Context, a Actor, id string) (ThemeView, error) {
	if !a.User.IsAdmin {
		return ThemeView{}, ErrForbidden
	}
	t, err := s.ownPersonalTheme(ctx, a, id)
	if err != nil {
		return ThemeView{}, err
	}
	c, err := s.copyToInstance(ctx, a, t)
	if err != nil {
		return ThemeView{}, err
	}
	s.event(ctx, a, "theme.promote", c.ID, map[string]string{"from": t.ID, "name": c.Name})
	return s.themeView(a, c, "", true), nil
}

// SubmitThemeInput suggests a personal theme for the platform.
type SubmitThemeInput struct {
	Note string `json:"note"`
}

// SubmitTheme offers a personal theme to the system admins. A theme has at
// most one open suggestion; suggesting it again updates the note.
func (s *Service) SubmitTheme(ctx context.Context, a Actor, id string, in SubmitThemeInput) (store.ThemeSubmission, error) {
	t, err := s.ownPersonalTheme(ctx, a, id)
	if err != nil {
		return store.ThemeSubmission{}, err
	}
	note := excerpt(strings.TrimSpace(in.Note), 500)
	open, err := s.DB.ThemeSubmissions(ctx, "pending", t.ID)
	if err != nil {
		return store.ThemeSubmission{}, err
	}
	if len(open) > 0 {
		x := open[0]
		x.Note = note
		return x, s.DB.SaveThemeSubmission(ctx, x)
	}
	x := store.ThemeSubmission{ID: newID(), ThemeID: t.ID, UserID: a.User.ID, Note: note, Status: "pending", CreatedAt: store.Now()}
	if err := s.DB.SaveThemeSubmission(ctx, x); err != nil {
		return x, err
	}
	s.event(ctx, a, "theme.submit", x.ID, map[string]string{"theme": t.ID, "name": t.Name})
	if users, err := s.DB.ListUsers(ctx); err == nil {
		for _, u := range users {
			if u.IsAdmin && !u.Disabled && u.ID != a.User.ID {
				s.notify(ctx, u, Note{Kind: "theme.submitted", Subject: x.ID, Title: t.Name, Body: note, Actor: a.User.Name, Link: "/admin/appearance"})
			}
		}
	}
	return x, nil
}

// WithdrawThemeSubmission takes back an open suggestion of the actor.
func (s *Service) WithdrawThemeSubmission(ctx context.Context, a Actor, themeID string) error {
	t, err := s.ownPersonalTheme(ctx, a, themeID)
	if err != nil {
		return err
	}
	open, err := s.DB.ThemeSubmissions(ctx, "pending", t.ID)
	if err != nil {
		return err
	}
	for _, x := range open {
		x.Status = "withdrawn"
		now := store.Now()
		x.DecidedBy, x.DecidedAt = a.User.ID, &now
		if err := s.DB.SaveThemeSubmission(ctx, x); err != nil {
			return err
		}
		s.event(ctx, a, "theme.submit_withdraw", x.ID, map[string]string{"theme": t.ID})
	}
	return nil
}

// ThemeSubmissionView is a suggestion as system admins see it: the theme's
// current state, so they can look at it before they decide.
type ThemeSubmissionView struct {
	store.ThemeSubmission
	Name     string    `json:"name"`
	UserName string    `json:"userName"`
	Swatch   []string  `json:"swatch"`
	Data     ThemeData `json:"data"`
	CSS      string    `json:"css"`
}

// ThemeSubmissions lists the open suggestions (system admins).
func (s *Service) ThemeSubmissions(ctx context.Context, a Actor) ([]ThemeSubmissionView, error) {
	if !a.User.IsAdmin {
		return nil, ErrForbidden
	}
	xs, err := s.DB.ThemeSubmissions(ctx, "pending", "")
	if err != nil {
		return nil, err
	}
	out := []ThemeSubmissionView{}
	for _, x := range xs {
		t, err := s.DB.GetTheme(ctx, x.ThemeID)
		if err != nil {
			continue
		}
		v := ThemeSubmissionView{ThemeSubmission: x, Name: t.Name, Data: themeData(t), CSS: t.CSS}
		v.Swatch = swatch(v.Data)
		if u, err := s.DB.UserByID(ctx, x.UserID); err == nil {
			v.UserName = u.Name
		}
		out = append(out, v)
	}
	return out, nil
}

// DecideThemeSubmission accepts a suggestion (a copy of the theme as it is
// now becomes an instance theme) or declines it; the person is told.
func (s *Service) DecideThemeSubmission(ctx context.Context, a Actor, id string, accept bool) (store.ThemeSubmission, error) {
	if !a.User.IsAdmin {
		return store.ThemeSubmission{}, ErrForbidden
	}
	if err := s.fullUser(a); err != nil {
		return store.ThemeSubmission{}, err
	}
	x, err := s.DB.GetThemeSubmission(ctx, id)
	if err != nil {
		return x, err
	}
	if x.Status != "pending" {
		return x, invalid("validation.theme_submission_decided", nil, "the suggestion was decided already")
	}
	t, err := s.DB.GetTheme(ctx, x.ThemeID)
	if err != nil {
		return x, err
	}
	now := store.Now()
	x.DecidedBy, x.DecidedAt = a.User.ID, &now
	x.Status = "declined"
	if accept {
		c, err := s.copyToInstance(ctx, a, t)
		if err != nil {
			return x, err
		}
		x.Status, x.CopyID = "accepted", c.ID
	}
	if err := s.DB.SaveThemeSubmission(ctx, x); err != nil {
		return x, err
	}
	s.event(ctx, a, "theme.submit_"+x.Status, x.ID, map[string]string{"theme": t.ID, "name": t.Name, "copy": x.CopyID})
	if u, err := s.DB.UserByID(ctx, x.UserID); err == nil {
		s.notify(ctx, u, Note{Kind: "theme.submission_" + x.Status, Subject: x.ID, Title: t.Name, Actor: a.User.Name, Link: "/settings/appearance"})
	}
	return x, nil
}

// themeSubmissionStatus is the state of the latest suggestion of a theme
// ("" = never suggested).
func (s *Service) themeSubmissionStatus(ctx context.Context, themeID string) string {
	xs, err := s.DB.ThemeSubmissions(ctx, "", themeID)
	if err != nil || len(xs) == 0 || xs[0].Status == "withdrawn" {
		return ""
	}
	return xs[0].Status
}
