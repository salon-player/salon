package main

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestLocate(t *testing.T) {
	home := t.TempDir()
	t.Setenv("SALON_HOME", home)
	p, e := locate()
	if e != nil || !p.Portable || p.Settings != home || p.State != home || p.Cache != filepath.Join(home, "cache") {
		t.Fatalf("SALON_HOME must keep everything together: %+v %v", p, e)
	}
	if runtime.GOOS != "linux" {
		return
	}
	t.Setenv("SALON_HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "/x/config")
	t.Setenv("XDG_STATE_HOME", "/x/state")
	t.Setenv("XDG_CACHE_HOME", "/x/cache")
	p, e = locate()
	if e != nil || p.Portable || p.Settings != "/x/config/salon-player" || p.State != "/x/state/salon-player" || p.Cache != "/x/cache/salon-player" {
		t.Fatalf("XDG directories: %+v %v", p, e)
	}
	t.Setenv("HOME", "/home/someone")
	t.Setenv("XDG_STATE_HOME", "relative")
	if p, _ = locate(); p.State != "/home/someone/.local/state/salon-player" {
		t.Fatalf("a relative XDG_STATE_HOME must be ignored: %s", p.State)
	}
}

func TestSettingsDefaultsAndCleaning(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	s, found := loadSettings(path)
	if found || s != defaultSettings() {
		t.Fatalf("missing file must give defaults: %+v", s)
	}
	os.WriteFile(path, []byte(`{"theme":"neon","language":"pl","keepHistory":false,"receiver":{"ip":""}}`), 0600)
	s, found = loadSettings(path)
	if !found || s.Theme != "auto" || s.Language != "pl" || s.KeepHistory || !s.RestoreQueue || !s.Resume || s.Receiver != nil {
		t.Fatalf("settings were not cleaned: %+v", s)
	}
	os.WriteFile(path, []byte(`{broken`), 0600)
	if s, _ = loadSettings(path); s != defaultSettings() {
		t.Fatalf("a damaged file must give defaults: %+v", s)
	}
}

func TestWriteFileReplaces(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	for _, v := range []string{`{"a":1}`, `{"b":2}`} {
		if e := writeFile(path, []byte(v)); e != nil {
			t.Fatal(e)
		}
	}
	if p, _ := os.ReadFile(path); string(p) != `{"b":2}` {
		t.Fatalf("got %s", p)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("temporary files left behind: %v", entries)
	}
	if string(readJSON(filepath.Join(dir, "missing.json"))) != "null" {
		t.Fatal("a missing file must read as null")
	}
}

func TestMigrate(t *testing.T) {
	root := t.TempDir()
	config := filepath.Join(root, "config")
	if legacy(config) != "" {
		t.Fatal("no old folder must be found in an empty profile")
	}
	// Another program's "Salon" folder is not Salon's.
	os.MkdirAll(filepath.Join(config, "Salon"), 0700)
	os.WriteFile(filepath.Join(config, "Salon", "other.db"), nil, 0600)
	if legacy(config) != "" {
		t.Fatal("a folder without Salon's files must be left alone")
	}
	old := filepath.Join(config, "Salon")
	s := &store{places: places{Settings: filepath.Join(config, folder), State: filepath.Join(root, "state", folder), Cache: filepath.Join(root, "cache", folder)}}
	os.MkdirAll(filepath.Join(old, "profil", "Default"), 0700)
	if legacy(config) != old {
		t.Fatal("the Salon 0.3 folder must be found")
	}
	s.create()
	os.WriteFile(filepath.Join(old, "receiver.json"), []byte(`{"ip":"192.168.1.20","name":"RX-V481","location":"http://192.168.1.20:8080/desc.xml"}`), 0600)
	os.WriteFile(filepath.Join(old, "library.json"), []byte(`{"queue":[{"id":"AAAAAAAAAAA","title":"A"}],"history":[{"id":"BBBBBBBBBBB","title":"B"}],"searches":["Bach"],"repeat":true,"theme":"light"}`), 0600)

	settings := defaultSettings()
	s.migrate(old, &settings)
	if settings.Theme != "light" || settings.Receiver == nil || settings.Receiver.Name != "RX-V481" {
		t.Fatalf("settings: %+v", settings)
	}
	saved, found := loadSettings(s.settingsFile())
	if !found || saved.Receiver == nil || saved.Theme != "light" {
		t.Fatalf("saved settings: %+v", saved)
	}
	var state struct {
		Queue    []Item   `json:"queue"`
		Searches []string `json:"searches"`
		Repeat   bool     `json:"repeat"`
	}
	if e := json.Unmarshal(readJSON(s.stateFile()), &state); e != nil || len(state.Queue) != 1 || state.Searches[0] != "Bach" || !state.Repeat {
		t.Fatalf("state: %+v %v", state, e)
	}
	if !strings.Contains(string(readJSON(s.historyFile())), "BBBBBBBBBBB") {
		t.Fatal("history was not moved")
	}
	if exists(filepath.Join(old, "library.json")) || exists(filepath.Join(old, "receiver.json")) {
		t.Fatal("old files must be removed after the move")
	}
	if !isDir(filepath.Join(s.profile(), "Default")) || exists(filepath.Join(old, "profil")) {
		t.Fatal("the engine profile was not moved")
	}
	if !exists(filepath.Join(old, "other.db")) {
		t.Fatal("files of other programs must stay")
	}
	os.Remove(filepath.Join(old, "other.db"))
	s.migrate(old, &settings)
	if exists(old) {
		t.Fatal("the emptied old folder must be removed")
	}
}

func TestCache(t *testing.T) {
	s := &store{places: places{Cache: t.TempDir()}}
	calls := 0
	fetch := func() (Collection, error) {
		calls++
		return Collection{Source: "search", Items: []Item{{Kind: "video", ID: "AAAAAAAAAAA", Title: "A"}}}, nil
	}
	for range 2 {
		if c, e := s.cached("lookup", "bach", time.Hour, fetch); e != nil || len(c.Items) != 1 {
			t.Fatal(c, e)
		}
	}
	if calls != 1 {
		t.Fatalf("the second lookup must come from the cache, fetched %d times", calls)
	}
	if s.cacheSize() == 0 {
		t.Fatal("the cache size must count saved results")
	}
	failing := func() (Collection, error) { calls++; return Collection{}, errors.New("offline") }
	s.cached("lookup", "chopin", time.Hour, failing)
	s.cached("lookup", "chopin", time.Hour, failing)
	if calls != 3 {
		t.Fatal("errors must not be cached")
	}
	video := func() (Collection, error) {
		calls++
		return Collection{Source: "video", Items: []Item{{ID: "BBBBBBBBBBB"}}}, nil
	}
	s.cached("lookup", "link", time.Hour, video)
	s.cached("lookup", "link", time.Hour, video)
	if calls != 5 {
		t.Fatal("single videos must not be cached")
	}
	entries, _ := os.ReadDir(s.results())
	stale := time.Now().Add(-cacheLimit - time.Hour)
	for _, entry := range entries {
		os.Chtimes(filepath.Join(s.results(), entry.Name()), stale, stale)
	}
	s.prune()
	if s.cacheSize() != 0 {
		t.Fatal("results older than a week must be pruned")
	}
	s.cached("lookup", "bach", time.Hour, fetch)
	if s.clearCache() != nil || s.cacheSize() != 0 {
		t.Fatal("clearing the cache")
	}
	var none *store
	if _, e := none.cached("lookup", "x", time.Hour, fetch); e != nil || none.cacheSize() != 0 || none.clearCache() != nil {
		t.Fatal("a missing store must still fetch")
	}
}

func TestStorageEndpoints(t *testing.T) {
	home := t.TempDir()
	a := &app{origin: "http://127.0.0.1:1234", secret: "key", settings: defaultSettings()}
	a.store = &store{places: places{Settings: home, State: home, Cache: filepath.Join(home, "cache")}}
	a.store.create()
	a.settings.Receiver = &Receiver{IP: "192.168.1.20", Name: "RX"}
	h := a.handler()
	post := func(path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", path, strings.NewReader(body))
		r.Host = "127.0.0.1:1234"
		r.Header.Set("Origin", a.origin)
		r.Header.Set("X-Player-Key", "key")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	defer useLanguage("auto")
	if w := post("/settings", `{"language":"en","theme":"dark","keepHistory":false,"receiver":null}`); w.Code != 200 {
		t.Fatalf("settings: %d %s", w.Code, w.Body)
	}
	saved, _ := loadSettings(a.store.settingsFile())
	if saved.Theme != "dark" || saved.KeepHistory || saved.Receiver == nil || lang() != "en" {
		t.Fatalf("the receiver must survive a settings change: %+v", saved)
	}
	if w := post("/state", `{"queue":[]}`); w.Code != 204 {
		t.Fatalf("state: %d", w.Code)
	}
	if w := post("/history", `not json`); w.Code != 400 {
		t.Fatalf("invalid history must be refused: %d", w.Code)
	}
	if w := post("/history", `[{"id":"AAAAAAAAAAA","title":"A","plays":2}]`); w.Code != 204 {
		t.Fatalf("history: %d", w.Code)
	}
	r := httptest.NewRequest("GET", "/config", nil)
	r.Host = "127.0.0.1:1234"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	var config struct {
		Settings Settings        `json:"settings"`
		State    json.RawMessage `json:"state"`
		History  []map[string]any
		Places   places `json:"places"`
	}
	if e := json.Unmarshal(w.Body.Bytes(), &config); e != nil || string(config.State) != `{"queue":[]}` || len(config.History) != 1 || config.Places.State != home {
		t.Fatalf("config: %s %v", w.Body, e)
	}
	if w := post("/forget?what=history", ""); w.Code != 200 || exists(a.store.historyFile()) {
		t.Fatalf("forget history: %d", w.Code)
	}
	if w := post("/forget?what=receiver", ""); w.Code != 200 {
		t.Fatalf("forget receiver: %d", w.Code)
	}
	if saved, _ = loadSettings(a.store.settingsFile()); saved.Receiver != nil {
		t.Fatal("the receiver must be forgotten")
	}
	if w := post("/forget?what=everything", ""); w.Code != 400 {
		t.Fatalf("unknown forget: %d", w.Code)
	}
}

func TestChooseLanguage(t *testing.T) {
	system := func() string { return "pl" }
	if chooseLanguage("", "en", system) != "en" || chooseLanguage("", "auto", system) != "pl" || chooseLanguage("pl", "en", system) != "pl" {
		t.Fatal("settings choose the language unless SALON_LANG overrides it")
	}
}

func TestInstallLayout(t *testing.T) {
	p := filepath.FromSlash
	mac := installFor("darwin", p("/Applications/Salon.app/Contents/MacOS"))
	if mac.Dir != p("/Applications") || mac.Resources != p("/Applications/Salon.app/Contents/Resources") || mac.Engine != p("/Applications/Salon.app/Contents/Frameworks/Helium.app/Contents/MacOS/Helium") {
		t.Errorf("macOS app: %+v", mac)
	}
	if plain := installFor("darwin", p("/tmp/Salon")); plain.Engine != p("/tmp/Salon/engine/chrome") {
		t.Errorf("macOS folder: %+v", plain)
	}
	if linux := installFor("linux", p("/opt/Salon")); linux.Dir != p("/opt/Salon") || linux.Resources != p("/opt/Salon") || linux.Engine != p("/opt/Salon/engine/chrome") {
		t.Errorf("Linux: %+v", linux)
	}
	if win := installFor("windows", p("/Salon")); win.Engine != p("/Salon/engine/chrome.exe") {
		t.Errorf("Windows: %+v", win)
	}
}
