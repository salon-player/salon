//go:build !windows && !darwin

package main

import "os"

func systemLanguage() string {
	// LANGUAGE lists message languages in order of preference and wins when set.
	return localeLanguage(os.Getenv("LANGUAGE"), os.Getenv("LC_ALL"), os.Getenv("LC_MESSAGES"), os.Getenv("LANG"))
}
