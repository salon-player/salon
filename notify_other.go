//go:build !linux && !windows

package main

func showNotice(n notice, act func(string)) error { return errNoNotifications }
