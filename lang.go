package main

import (
	"os"
	"strings"
	"sync/atomic"
)

// The interface language: chosen in the settings, or Polish on a Polish system
// and English otherwise. SALON_LANG=pl or SALON_LANG=en overrides both.
var (
	override = os.Getenv("SALON_LANG")
	current  atomic.Value
)

func init() { useLanguage("auto") }

func lang() string { return current.Load().(string) }

// useLanguage applies the language from the settings: "pl", "en" or "auto".
func useLanguage(choice string) { current.Store(chooseLanguage(override, choice, systemLanguage)) }

func chooseLanguage(override, choice string, system func() string) string {
	return pickLanguage(override, func() string { return pickLanguage(choice, system) })
}

func pickLanguage(override string, system func() string) string {
	switch strings.ToLower(override) {
	case "pl", "en":
		return strings.ToLower(override)
	}
	return system()
}

// localeLanguage reads a POSIX locale value such as "pl_PL.UTF-8" or a LANGUAGE list such as "pl:en".
func localeLanguage(values ...string) string {
	for _, v := range values {
		if v == "" || v == "C" || v == "POSIX" || strings.HasPrefix(v, "C.") {
			continue
		}
		if strings.HasPrefix(strings.ToLower(v), "pl") {
			return "pl"
		}
		return "en"
	}
	return "en"
}

// tr picks the text for the interface language.
func tr(pl, en string) string {
	if lang() == "pl" {
		return pl
	}
	return en
}

// acceptLanguage asks YouTube for titles and results in the interface language.
func acceptLanguage() string {
	return tr("pl-PL,pl;q=0.9,en;q=0.7", "en-US,en;q=0.9")
}
