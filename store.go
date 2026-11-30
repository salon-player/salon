package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"
)

// folder is the name of Salon's folders. "Salon" alone is a common word that
// another program could use as well; this one matches the project's address.
const folder = "salon-player"

// Where Salon keeps its files.
//
//	Settings: settings.json, the choices made in the settings dialog and the saved receiver.
//	State:    state.json (queue, recent searches, the interrupted piece),
//	          history.json (what was played) and the engine profile.
//	Cache:    saved search results and the engine's cache; safe to delete.
//
// Linux follows the XDG directories (~/.config, ~/.local/state, ~/.cache).
// On Windows the settings roam with the user (%APPDATA%) and the rest stays
// on this computer (%LOCALAPPDATA%). A "data" folder next to the program, or
// SALON_HOME, keeps everything in one place for a portable copy.
type places struct {
	Settings string `json:"settings"`
	State    string `json:"state"`
	Cache    string `json:"cache"`
	Portable bool   `json:"portable"`
}

func locate() (places, error) {
	home := os.Getenv("SALON_HOME")
	if home == "" {
		if in := locateInstall(); in.Dir != "" {
			if dir := filepath.Join(in.Dir, "data"); isDir(dir) {
				home = dir
			}
		}
	}
	if home != "" {
		home, e := filepath.Abs(home)
		return places{Settings: home, State: home, Cache: filepath.Join(home, "cache"), Portable: true}, e
	}
	config, e := os.UserConfigDir()
	if e != nil {
		return places{}, e
	}
	cache, e := os.UserCacheDir()
	if e != nil {
		return places{}, e
	}
	p := places{Settings: filepath.Join(config, folder), Cache: filepath.Join(cache, folder)}
	switch runtime.GOOS {
	case "windows":
		// UserCacheDir is %LOCALAPPDATA%.
		p.State = filepath.Join(cache, folder)
		p.Cache = filepath.Join(cache, folder, "Cache")
	case "darwin":
		p.State = p.Settings
	default:
		state := os.Getenv("XDG_STATE_HOME")
		if !filepath.IsAbs(state) {
			user, e := os.UserHomeDir()
			if e != nil {
				return places{}, e
			}
			state = filepath.Join(user, ".local", "state")
		}
		p.State = filepath.Join(state, folder)
	}
	return p, nil
}

func (p places) create() error {
	for _, dir := range []string{p.Settings, p.State, p.Cache} {
		if e := os.MkdirAll(dir, 0700); e != nil {
			return e
		}
	}
	return nil
}
func (p places) settingsFile() string { return filepath.Join(p.Settings, "settings.json") }
func (p places) stateFile() string    { return filepath.Join(p.State, "state.json") }
func (p places) historyFile() string  { return filepath.Join(p.State, "history.json") }
func (p places) profile() string      { return filepath.Join(p.State, "engine") }
func (p places) engineCache() string  { return filepath.Join(p.Cache, "engine") }
func (p places) results() string      { return filepath.Join(p.Cache, "youtube") }

func isDir(path string) bool {
	info, e := os.Stat(path)
	return e == nil && info.IsDir()
}
func exists(path string) bool {
	_, e := os.Stat(path)
	return !errors.Is(e, fs.ErrNotExist)
}

// writeFile replaces the file in one step, so a crash never leaves half a file.
func writeFile(path string, data []byte) error {
	tmp, e := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if e != nil {
		return e
	}
	_, e = tmp.Write(data)
	if e == nil {
		e = tmp.Sync()
	}
	if e2 := tmp.Close(); e == nil {
		e = e2
	}
	if e == nil {
		e = os.Rename(tmp.Name(), path)
	}
	if e != nil {
		os.Remove(tmp.Name())
	}
	return e
}

// readJSON returns the file's JSON, or null when it is missing or damaged.
func readJSON(path string) json.RawMessage {
	if p, e := os.ReadFile(path); e == nil && json.Valid(p) {
		return p
	}
	return json.RawMessage("null")
}

// Settings are the user's choices. Missing keys keep their defaults.
type Settings struct {
	Language     string    `json:"language"`
	Theme        string    `json:"theme"`
	RestoreQueue bool      `json:"restoreQueue"`
	Resume       bool      `json:"resume"`
	KeepHistory  bool      `json:"keepHistory"`
	Notify       bool      `json:"notify"`
	Receiver     *Receiver `json:"receiver"`
}

func defaultSettings() Settings {
	return Settings{Language: "auto", Theme: "auto", RestoreQueue: true, Resume: true, KeepHistory: true, Notify: true}
}

func (s *Settings) clean() {
	if s.Language != "pl" && s.Language != "en" {
		s.Language = "auto"
	}
	if s.Theme != "dark" && s.Theme != "light" {
		s.Theme = "auto"
	}
	if s.Receiver != nil && s.Receiver.IP == "" {
		s.Receiver = nil
	}
}

func loadSettings(path string) (Settings, bool) {
	s := defaultSettings()
	p, e := os.ReadFile(path)
	if e != nil {
		return s, false
	}
	if json.Unmarshal(p, &s) != nil {
		log.Print(tr("Uszkodzony plik ustawień, używam domyślnych: ", "Damaged settings file, using defaults: "), path)
		s = defaultSettings()
	}
	s.clean()
	return s, true
}

// store reads and writes the files in places. A nil store keeps nothing.
type store struct {
	places
	mu sync.Mutex
}

func (s *store) save(path string, data []byte) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return writeFile(path, data)
}
func (s *store) saveSettings(v Settings) error {
	if s == nil {
		return nil
	}
	p, _ := json.MarshalIndent(v, "", "  ")
	return s.save(s.settingsFile(), p)
}

// Salon 0.3 kept everything in one settings folder named "Salon", and the
// earlier "Yamaha Player" in "Yamaha-LAN-Player": receiver.json, library.json
// and the engine profile "profil". legacy returns the first such folder.
func legacy(config string) string {
	for _, name := range []string{"Salon", "Yamaha-LAN-Player"} {
		dir := filepath.Join(config, name)
		for _, file := range []string{"receiver.json", "library.json", "profil"} {
			if exists(filepath.Join(dir, file)) {
				return dir
			}
		}
	}
	return ""
}

// migrate moves those files to their new places. Only Salon's own files are
// touched, and the old folder is removed only when nothing else is left in it.
func (s *store) migrate(old string, settings *Settings) {
	if p, e := os.ReadFile(filepath.Join(old, "receiver.json")); e == nil {
		var r Receiver
		if json.Unmarshal(p, &r) == nil && r.IP != "" {
			settings.Receiver = &r
		}
	}
	if p, e := os.ReadFile(filepath.Join(old, "library.json")); e == nil {
		var lib struct {
			Queue    json.RawMessage `json:"queue"`
			History  json.RawMessage `json:"history"`
			Searches json.RawMessage `json:"searches"`
			Repeat   bool            `json:"repeat"`
			Theme    string          `json:"theme"`
		}
		if json.Unmarshal(p, &lib) == nil {
			settings.Theme = lib.Theme
			if !exists(s.stateFile()) {
				state, _ := json.Marshal(map[string]any{"queue": lib.Queue, "searches": lib.Searches, "repeat": lib.Repeat})
				s.save(s.stateFile(), state)
			}
			if !exists(s.historyFile()) && len(lib.History) > 0 {
				s.save(s.historyFile(), lib.History)
			}
		}
	}
	settings.clean()
	if s.saveSettings(*settings) == nil {
		os.Remove(filepath.Join(old, "receiver.json"))
		os.Remove(filepath.Join(old, "library.json"))
	}
	if profile := filepath.Join(old, "profil"); isDir(profile) && !exists(s.profile()) {
		if e := os.Rename(profile, s.profile()); e != nil {
			log.Print(e)
		}
	}
	os.Remove(old)
}

// Search results and albums are kept for a while (thumbnails for
// notifications sit next to them), so going back, opening the
// same album again or repeating a search does not wait for YouTube.
const (
	searchLife   = 6 * time.Hour
	playlistLife = 24 * time.Hour
	cacheLimit   = 7 * 24 * time.Hour
)

func (s *store) cached(kind, key string, life time.Duration, fetch func() (Collection, error)) (Collection, error) {
	// Links to single videos are cheap and may be placeholders when offline.
	return cachedJSON(s, kind, key, life, fetch, func(c Collection) bool { return len(c.Items) > 0 && c.Source != "video" })
}

// cachedJSON keeps successful results that keep() accepts for life.
func cachedJSON[T any](s *store, kind, key string, life time.Duration, fetch func() (T, error), keep func(T) bool) (T, error) {
	if s == nil {
		return fetch()
	}
	sum := sha256.Sum256([]byte(kind + "\x00" + lang() + "\x00" + key))
	path := filepath.Join(s.results(), hex.EncodeToString(sum[:12])+".json")
	if info, e := os.Stat(path); e == nil && time.Since(info.ModTime()) < life {
		var c T
		if p, e := os.ReadFile(path); e == nil && json.Unmarshal(p, &c) == nil {
			return c, nil
		}
	}
	c, e := fetch()
	if e == nil && keep(c) {
		if os.MkdirAll(s.results(), 0700) == nil {
			p, _ := json.Marshal(c)
			s.save(path, p)
		}
	}
	return c, e
}

// prune removes saved results older than a week.
func (s *store) prune() {
	entries, _ := os.ReadDir(s.results())
	for _, entry := range entries {
		if info, e := entry.Info(); e == nil && time.Since(info.ModTime()) > cacheLimit {
			os.Remove(filepath.Join(s.results(), entry.Name()))
		}
	}
}

func (s *store) cacheSize() int64 {
	if s == nil {
		return 0
	}
	var total int64
	entries, _ := os.ReadDir(s.results())
	for _, entry := range entries {
		if info, e := entry.Info(); e == nil && !entry.IsDir() {
			total += info.Size()
		}
	}
	return total
}

func (s *store) clearCache() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return os.RemoveAll(s.results())
}
