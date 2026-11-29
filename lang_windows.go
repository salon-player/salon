//go:build windows

package main

import "syscall"

func systemLanguage() string {
	// LANGID of the Windows display language; 0x15 is the primary language ID of Polish.
	id, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GetUserDefaultUILanguage").Call()
	if id&0x3ff == 0x15 {
		return "pl"
	}
	return "en"
}
