package main

import (
	"bytes"
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed web/*
var assets embed.FS

func token() string {
	var b [24]byte
	if _, e := rand.Read(b[:]); e != nil {
		panic(e)
	}
	return hex.EncodeToString(b[:])
}
func checkYamaha(resp *http.Response) error {
	var result struct {
		Code *int `json:"response_code"`
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&result) != nil || result.Code == nil || *result.Code != 0 {
		return errors.New(tr("Amplituner odrzucił polecenie wybudzenia. Sprawdź Network Standby.", "The receiver refused to wake up. Check Network Standby."))
	}
	return nil
}

type liveAudio struct {
	mu      sync.Mutex
	history [][]byte
	size    int
	subs    map[chan []byte]bool
	closed  bool
}

func (b *liveAudio) push(p []byte) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	b.history = append(b.history, p)
	b.size += len(p)
	for b.size > 64000 && len(b.history) > 1 {
		b.size -= len(b.history[0])
		b.history = b.history[1:]
	}
	for ch := range b.subs {
		select {
		case ch <- p:
		default:
			close(ch)
			delete(b.subs, ch)
		}
	}
}
func (b *liveAudio) close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed = true
	for ch := range b.subs {
		close(ch)
		delete(b.subs, ch)
	}
}
func (b *liveAudio) serve(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		http.Error(w, tr("Zakończono", "Finished"), 410)
		return
	}
	history := append([][]byte(nil), b.history...)
	ch := make(chan []byte, 50)
	b.subs[ch] = true
	b.mu.Unlock()
	defer func() { b.mu.Lock(); delete(b.subs, ch); b.mu.Unlock() }()
	flush := http.NewResponseController(w)
	flush.Flush()
	write := func(p []byte) bool {
		flush.SetWriteDeadline(time.Now().Add(5 * time.Second))
		_, err := w.Write(p)
		return err == nil && flush.Flush() == nil
	}
	for _, p := range history {
		if !write(p) {
			return
		}
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case p, ok := <-ch:
			if !ok || !write(p) {
				return
			}
		}
	}
}

type session struct {
	id, endpoint string
	media        *http.Server
	live         *liveAudio
	mu           sync.Mutex
	status       string
	read, failed bool
}

func (s *session) setStatus(v string) { s.mu.Lock(); s.status = v; s.mu.Unlock() }
func (s *session) fail(v string)      { s.mu.Lock(); s.status, s.failed = v, true; s.mu.Unlock() }
func (s *session) close() {
	if s.live != nil {
		s.live.close()
	}
	s.media.Close()
}

type app struct {
	mu             sync.Mutex
	active         *session
	settings       Settings
	store          *store
	origin, secret string
	playMu         sync.Mutex
	events         hub
}

func (a *app) stop() error {
	s := a.active
	a.active = nil
	if s != nil {
		s.close()
		a.playMu.Lock()
		defer a.playMu.Unlock()
		return soap(s.endpoint, "Stop", "")
	}
	return nil
}
func (a *app) start(r Receiver, file []byte) (string, error) {
	if _, e := sameDevice(r.Location, r.IP); e != nil {
		return "", e
	}
	if e := a.stop(); e != nil {
		log.Print(e)
	}
	// An awake renderer can accept DLNA even if network wake is disabled.
	var endpoint string
	var e error
	if wakeErr := wake(r.IP); wakeErr != nil {
		log.Printf("wake: %v", wakeErr)
	}
	for i := 0; i < 5; i++ {
		r, endpoint, e = readDescription(r)
		if e == nil {
			break
		}
		if i < 4 {
			time.Sleep(time.Second)
		}
	}
	if e != nil {
		return "", fmt.Errorf(tr("Brak połączenia z amplitunerem. Sprawdź Wi-Fi, Network Standby i DMC Control. %w", "No connection to the receiver. Check Wi-Fi, Network Standby and DMC Control. %w"), e)
	}
	route, e := net.Dial("udp4", net.JoinHostPort(r.IP, "1900"))
	if e != nil {
		return "", e
	}
	local := route.LocalAddr().(*net.UDPAddr).IP.String()
	route.Close()
	l, e := net.Listen("tcp4", net.JoinHostPort(local, "0"))
	if e != nil {
		return "", e
	}
	s := &session{id: token(), endpoint: endpoint, status: tr("Łączenie z amplitunerem…", "Connecting to the receiver…")}
	if file == nil {
		s.live = &liveAudio{subs: make(map[chan []byte]bool)}
	}
	path := "/" + token() + ".mp3"
	mediaURL := "http://" + l.Addr().String() + path
	s.media = &http.Server{ReadHeaderTimeout: 4 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		peer, _, _ := net.SplitHostPort(req.RemoteAddr)
		if peer != r.IP || req.URL.Path != path || (req.Method != "GET" && req.Method != "HEAD") {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Header().Set("transferMode.dlna.org", "Streaming")
		if req.Method == "GET" {
			s.mu.Lock()
			s.read = true
			s.mu.Unlock()
		}
		if s.live == nil {
			w.Header().Set("contentFeatures.dlna.org", "DLNA.ORG_PN=MP3;DLNA.ORG_OP=01;DLNA.ORG_CI=0")
			http.ServeContent(w, req, "utwor.mp3", time.Time{}, bytes.NewReader(file))
			return
		}
		w.Header().Set("contentFeatures.dlna.org", "DLNA.ORG_PN=MP3;DLNA.ORG_OP=00;DLNA.ORG_CI=1")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Transfer-Encoding", "identity")
		w.Header().Set("Connection", "close")
		if req.Method == "GET" {
			s.live.serve(w, req)
		}
	})}
	go s.media.Serve(l)
	a.active = s
	if a.settings.Receiver == nil || *a.settings.Receiver != r {
		a.settings.Receiver = &r
		if e := a.store.saveSettings(a.settings); e != nil {
			log.Print(e)
		}
	}
	a.playMu.Lock()
	go func() {
		defer a.playMu.Unlock()
		if e := play(endpoint, mediaURL, s.live != nil); e != nil {
			s.fail(e.Error())
			s.close()
		} else {
			s.setStatus(tr("Polecenie odtwarzania przyjęte", "Playback command accepted"))
		}
	}()
	return s.id, nil
}
func jsonReply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}
func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	sub, _ := fs.Sub(assets, "web")
	mux.Handle("/", http.FileServer(http.FS(sub)))
	// Loaded before the panel script, so the first paint is already in the right language.
	mux.HandleFunc("GET /lang.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		fmt.Fprintf(w, "const LANG = %q;\n", lang())
	})
	mux.HandleFunc("GET /config", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		reply := map[string]any{"key": a.secret, "settings": a.settings, "state": nil, "history": nil, "places": nil, "cache": a.store.cacheSize()}
		a.mu.Unlock()
		if a.store != nil {
			reply["state"] = readJSON(a.store.stateFile())
			reply["history"] = readJSON(a.store.historyFile())
			reply["places"] = a.store.places
		}
		jsonReply(w, reply)
	})
	mux.HandleFunc("POST /settings", func(w http.ResponseWriter, r *http.Request) {
		next := defaultSettings()
		if e := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&next); e != nil {
			http.Error(w, tr("Nieprawidłowe ustawienia.", "Invalid settings."), 400)
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		// The receiver is saved when playback starts and removed with /forget.
		next.Receiver = a.settings.Receiver
		next.clean()
		if e := a.store.saveSettings(next); e != nil {
			http.Error(w, e.Error(), 500)
			return
		}
		a.settings = next
		useLanguage(next.Language)
		jsonReply(w, map[string]any{"settings": next, "lang": lang()})
	})
	// The panel keeps the queue and history; the backend stores them between runs.
	for name, limit := range map[string]int64{"state": 1 << 20, "history": 4 << 20} {
		mux.HandleFunc("POST /"+name, func(w http.ResponseWriter, r *http.Request) {
			p, e := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
			if e != nil || !json.Valid(p) {
				http.Error(w, tr("Nieprawidłowe dane.", "Invalid data."), 400)
				return
			}
			if a.store != nil {
				path := a.store.stateFile()
				if name == "history" {
					path = a.store.historyFile()
				}
				if e := a.store.save(path, p); e != nil {
					http.Error(w, e.Error(), 500)
					return
				}
			}
			w.WriteHeader(204)
		})
	}
	mux.HandleFunc("POST /forget", func(w http.ResponseWriter, r *http.Request) {
		var e error
		switch r.URL.Query().Get("what") {
		case "history":
			if a.store != nil {
				if e = os.Remove(a.store.historyFile()); errors.Is(e, fs.ErrNotExist) {
					e = nil
				}
			}
		case "cache":
			e = a.store.clearCache()
		case "receiver":
			a.mu.Lock()
			a.settings.Receiver = nil
			e = a.store.saveSettings(a.settings)
			a.mu.Unlock()
		default:
			http.Error(w, tr("Nieznane polecenie.", "Unknown command."), 400)
			return
		}
		if e != nil {
			http.Error(w, e.Error(), 500)
			return
		}
		jsonReply(w, map[string]any{"cache": a.store.cacheSize()})
	})
	mux.HandleFunc("POST /notify", a.notifyHandler)
	// Actions from Salon's notifications reach the panel through this stream.
	mux.HandleFunc("GET /events", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("key") != a.secret {
			http.Error(w, tr("Brak dostępu.", "Access denied."), 403)
			return
		}
		a.events.serve(w, r)
	})
	mux.HandleFunc("POST /lookup", func(w http.ResponseWriter, r *http.Request) {
		query, filter := r.URL.Query().Get("q"), r.URL.Query().Get("filter")
		c, e := a.store.cached("lookup", query+"\x00"+filter, searchLife, func() (Collection, error) { return lookup(query, filter) })
		if e != nil {
			http.Error(w, e.Error(), 502)
			return
		}
		jsonReply(w, c)
	})
	mux.HandleFunc("POST /playlist", func(w http.ResponseWriter, r *http.Request) {
		id := r.URL.Query().Get("id")
		c, e := a.store.cached("playlist", id, playlistLife, func() (Collection, error) { return playlistYouTube(id) })
		if e != nil {
			http.Error(w, e.Error(), 502)
			return
		}
		jsonReply(w, c)
	})
	mux.HandleFunc("POST /radio/search", a.radioSearch)
	// The panel's audio element and the player window read stations through
	// this address; the key comes in the query, as an audio element sends no headers.
	mux.HandleFunc("GET /radio/stream", a.radioStream)
	mux.HandleFunc("POST /devices", func(w http.ResponseWriter, r *http.Request) { jsonReply(w, discover()) })
	mux.HandleFunc("POST /start", func(w http.ResponseWriter, r *http.Request) {
		var target Receiver
		if e := json.Unmarshal([]byte(r.Header.Get("X-Receiver")), &target); e != nil {
			http.Error(w, tr("Wybierz amplituner.", "Choose a receiver."), 400)
			return
		}
		var file []byte
		if r.URL.Query().Get("mode") == "file" {
			var e error
			file, e = io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<20))
			if e != nil || len(file) == 0 {
				http.Error(w, tr("Wybierz plik MP3 do 64 MB.", "Choose an MP3 file up to 64 MB."), 400)
				return
			}
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		id, e := a.start(target, file)
		if e != nil {
			http.Error(w, e.Error(), 502)
			return
		}
		jsonReply(w, id)
	})
	mux.HandleFunc("POST /audio/{id}", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		s := a.active
		a.mu.Unlock()
		if s == nil || s.id != r.PathValue("id") || s.live == nil {
			http.Error(w, "Sesja wygasła.", 409)
			return
		}
		p, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 256<<10))
		if e != nil {
			http.Error(w, tr("Za duża paczka audio.", "Audio packet too large."), 400)
			return
		}
		s.live.push(p)
		w.WriteHeader(204)
	})
	mux.HandleFunc("POST /status/{id}", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		defer a.mu.Unlock()
		s := a.active
		if s == nil || s.id != r.PathValue("id") {
			http.Error(w, "Sesja wygasła.", 409)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		jsonReply(w, map[string]any{"status": s.status, "read": s.read, "failed": s.failed})
	})
	mux.HandleFunc("POST /stop/{id}", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.active != nil && a.active.id == r.PathValue("id") {
			if e := a.stop(); e != nil {
				http.Error(w, e.Error(), 502)
				return
			}
		}
		w.WriteHeader(204)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if "http://"+r.Host != a.origin {
			http.Error(w, tr("Niedozwolony adres.", "Address not allowed."), 403)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" && (r.Header.Get("X-Player-Key") != a.secret || (r.Header.Get("Origin") != a.origin && r.Header.Get("Origin") != "chrome-extension://"+bridgeID)) {
			http.Error(w, tr("Brak dostępu.", "Access denied."), 403)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		mux.ServeHTTP(w, r)
	})
}
func runEngine(address string, p places) (*exec.Cmd, error) {
	in := locateInstall()
	if in.Engine == "" {
		return nil, errors.New("cannot find the program folder")
	}
	// --test-type hides the engine's warning bar about the allowlist flag,
	// which tab capture needs to work without a click on the extension.
	args := []string{"--app=" + address, "--user-data-dir=" + p.profile(), "--disk-cache-dir=" + p.engineCache(), "--load-extension=" + filepath.Join(in.Resources, "bridge"), "--allowlisted-extension-id=" + bridgeID, "--test-type", "--lang=" + tr("pl", "en-US"), "--no-first-run", "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required", "--disable-background-mode", "--window-size=1080,780"}
	cmd := exec.Command(in.Engine, args...)
	return cmd, cmd.Start()
}
func main() {
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		log.Fatal(e)
	}
	a := &app{origin: "http://" + l.Addr().String(), secret: token(), settings: defaultSettings()}
	if p, e := locate(); e != nil {
		log.Print(e)
	} else {
		if e := p.create(); e != nil {
			log.Print(e)
		} else {
			a.store = &store{places: p}
			var found bool
			a.settings, found = loadSettings(p.settingsFile())
			// Bring over the receiver, queue, history and engine profile of Salon 0.3.
			if config, e := os.UserConfigDir(); e == nil && !found && !p.Portable {
				if old := legacy(config); old != "" {
					a.store.migrate(old, &a.settings)
				}
			}
			useLanguage(a.settings.Language)
			go a.store.prune()
		}
	}
	fmt.Println("Salon •", a.origin)
	srv := &http.Server{Handler: a.handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if e := srv.Serve(l); e != nil && e != http.ErrServerClosed {
			log.Fatal(e)
		}
	}()
	done := make(chan struct{})
	if !strings.EqualFold(os.Getenv("SALON_NO_BROWSER"), "1") {
		if a.store == nil {
			log.Fatal(tr("Brak dostępu do katalogu profilu.", "Cannot access the profile folder."))
		}
		engine, e := runEngine(a.origin, a.store.places)
		if e != nil {
			log.Fatal(e)
		}
		go func() { engine.Wait(); close(done) }()
	}
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, os.Interrupt)
	select {
	case <-quit:
	case <-done:
	}
	srv.Close()
	a.mu.Lock()
	a.stop()
	a.mu.Unlock()
}
