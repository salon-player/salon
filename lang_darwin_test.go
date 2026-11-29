package main

import "testing"

func TestFirstAppleLanguage(t *testing.T) {
	for list, want := range map[string]string{"(\n    \"pl-PL\",\n    en\n)\n": "pl-PL", "(\n    en,\n    pl\n)": "en", "": ""} {
		if got := firstAppleLanguage(list); got != want {
			t.Errorf("%q: %q", list, got)
		}
	}
}
