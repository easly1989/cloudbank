package main

import (
	"slices"
	"strings"
	"testing"
)

func TestIdentify(t *testing.T) {
	const holder = "Copyright (c) 2026 Somebody\n\n"
	for _, c := range []struct{ name, text, want string }{
		{"the MIT licence", "MIT License\n\n" + holder + mitText, "MIT"},
		{"the Apache licence", apacheText, "Apache-2.0"},
		{"a condition inside it", holder + strings.Replace(mitText, "\nThe above", "\nThe Software shall be used for Good, not Evil. The above", 1), "unknown, in LICENSE"},
		{"a condition after it", holder + mitText + strings.Repeat("You may not sell the Software. ", 10), "unknown, in LICENSE"},
		{"another licence", "GNU GENERAL PUBLIC LICENSE\nVersion 2, June 1991", "unknown, in LICENSE"},
	} {
		if got := identify("LICENSE", []byte(c.text)); !slices.Equal(got, []string{c.want}) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

func TestUnlistedPartOfWorkbox(t *testing.T) {
	for script, want := range map[string]string{
		`self["workbox:core:7.4.0"];self["workbox:routing:7.4.0"]`:            "",
		`self["workbox:core:7.4.0"];self["workbox:cacheable-response:7.4.0"]`: "workbox-cacheable-response",
	} {
		if got := unlisted([]byte(script)); got != want {
			t.Errorf("%s: %q, want %q", script, got, want)
		}
	}
}

func TestCheckRefusesWhatIsNotAllowed(t *testing.T) {
	text := []string{"text"}
	if err := check([]part{{"good 1", []string{"MIT", "ISC"}, text}}); err != nil {
		t.Error(err)
	}
	err := check([]part{
		{"good 1", []string{"MIT"}, text},
		{"other 2", []string{"MIT", "GPL-2.0-only"}, text},
		{"none 3", nil, text},
		{"empty 4", []string{""}, text},
		{"silent 5", []string{"MIT"}, nil},
	})
	want := `other 2: the licence "GPL-2.0-only" is not allowed
none 3: no licence found
empty 4: the licence "" is not allowed
silent 5: no text of its licence`
	if err == nil || err.Error() != want {
		t.Errorf("got:\n%v\nwant:\n%s", err, want)
	}
}
