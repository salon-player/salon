package main

import (
	"os"
	"path/filepath"
	"runtime"
)

// Salon is a folder with the program, the engine and the bridge extension.
// On macOS the same parts sit inside Salon.app:
//
//	Salon.app/Contents/MacOS/Salon            the program
//	Salon.app/Contents/Resources/bridge       the bridge extension
//	Salon.app/Contents/Frameworks/Helium.app  the engine
type install struct {
	Dir       string // where a portable "data" folder may sit
	Resources string // the bridge extension and other files
	Engine    string // the engine's executable
}

func locateInstall() install {
	exe, e := os.Executable()
	if e != nil {
		return install{}
	}
	if real, e := filepath.EvalSymlinks(exe); e == nil {
		exe = real
	}
	return installFor(runtime.GOOS, filepath.Dir(exe))
}

func installFor(goos, dir string) install {
	if goos == "darwin" && filepath.Base(dir) == "MacOS" && filepath.Base(filepath.Dir(dir)) == "Contents" {
		contents := filepath.Dir(dir)
		engine := filepath.Join(contents, "Frameworks", "Helium.app", "Contents", "MacOS", "Helium")
		return install{Dir: filepath.Dir(filepath.Dir(contents)), Resources: filepath.Join(contents, "Resources"), Engine: engine}
	}
	name := "chrome"
	if goos == "windows" {
		name = "chrome.exe"
	}
	return install{Dir: dir, Resources: dir, Engine: filepath.Join(dir, "engine", name)}
}
