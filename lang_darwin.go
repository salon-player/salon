package main

import (
	"os"
	"os/exec"
	"strings"
	"time"
)

// Programs opened from Finder get no LANG, so the language list from
// System Settings is read when the environment does not name one.
func systemLanguage() string {
	env := []string{os.Getenv("LANGUAGE"), os.Getenv("LC_ALL"), os.Getenv("LC_MESSAGES"), os.Getenv("LANG")}
	if strings.Join(env, "") != "" {
		return localeLanguage(env...)
	}
	cmd := exec.Command("/usr/bin/defaults", "read", "-g", "AppleLanguages")
	done := make(chan []byte, 1)
	go func() {
		out, _ := cmd.Output()
		done <- out
	}()
	select {
	case out := <-done:
		return localeLanguage(firstAppleLanguage(string(out)))
	case <-time.After(2 * time.Second):
		if cmd.Process != nil {
			cmd.Process.Kill()
		}
		return "en"
	}
}

// firstAppleLanguage takes the first entry of a list such as
// ("pl-PL", en).
func firstAppleLanguage(list string) string {
	list = strings.Trim(strings.TrimSpace(list), "()")
	first, _, _ := strings.Cut(list, ",")
	return strings.Trim(strings.TrimSpace(first), `"`)
}
