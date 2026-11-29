package main

import (
	"encoding/base64"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
	"unicode/utf16"
)

// Windows shows toasts for a registered app identity. Salon registers its own
// for the current user (HKCU\Software\Classes\AppUserModelId\SalonPlayer:
// name "Salon" and its icon), so the toast is Salon's and not the engine's.
// Windows PowerShell talks to the toast API without extra components.
const toastScript = `
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Classes\AppUserModelId\SalonPlayer'
if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
Set-ItemProperty -Path $key -Name DisplayName -Value 'Salon'
if ($env:SALON_ICON) { Set-ItemProperty -Path $key -Name IconUri -Value $env:SALON_ICON }
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($env:SALON_TOAST)
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
$toast.Tag = 'now'
$toast.Group = 'salon'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('SalonPlayer').Show($toast)
`

func showNotice(n notice, act func(string)) error {
	encoded := utf16.Encode([]rune(toastScript))
	raw := make([]byte, 2*len(encoded))
	for i, c := range encoded {
		raw[2*i], raw[2*i+1] = byte(c), byte(c>>8)
	}
	shell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.Command(shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", base64.StdEncoding.EncodeToString(raw))
	cmd.Env = append(os.Environ(), "SALON_TOAST="+toastXML(n), "SALON_ICON="+n.Icon)
	// No console window flashes up.
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	if e := cmd.Start(); e != nil {
		return errNoNotifications
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case e := <-done:
		if e != nil {
			return errNoNotifications
		}
		return nil
	case <-time.After(15 * time.Second):
		cmd.Process.Kill()
		return errNoNotifications
	}
}
