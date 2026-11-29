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
	"runtime"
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
	mu                   sync.Mutex
	active               *session
	saved                Receiver
	conf, origin, secret string
	playMu               sync.Mutex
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
	a.saved = r
	if a.conf != "" {
		p, _ := json.Marshal(r)
		if e := os.WriteFile(a.conf, p, 0600); e != nil {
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
		fmt.Fprintf(w, "const LANG = %q;\n", lang)
	})
	mux.HandleFunc("GET /config", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		defer a.mu.Unlock()
		library := json.RawMessage("null")
		if a.conf != "" {
			if p, e := os.ReadFile(filepath.Join(filepath.Dir(a.conf), "library.json")); e == nil && json.Valid(p) {
				library = p
			}
		}
		jsonReply(w, map[string]any{"key": a.secret, "receiver": a.saved, "library": library})
	})
	// The panel keeps the queue and history; the backend only stores them between runs.
	mux.HandleFunc("POST /library", func(w http.ResponseWriter, r *http.Request) {
		p, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if e != nil || !json.Valid(p) {
			http.Error(w, tr("Nieprawidłowa kolejka.", "Invalid queue."), 400)
			return
		}
		if a.conf != "" {
			if e := os.WriteFile(filepath.Join(filepath.Dir(a.conf), "library.json"), p, 0600); e != nil {
				http.Error(w, e.Error(), 500)
				return
			}
		}
		w.WriteHeader(204)
	})
	mux.HandleFunc("POST /lookup", func(w http.ResponseWriter, r *http.Request) {
		c, e := lookup(r.URL.Query().Get("q"), r.URL.Query().Get("filter"))
		if e != nil {
			http.Error(w, e.Error(), 502)
			return
		}
		jsonReply(w, c)
	})
	mux.HandleFunc("POST /playlist", func(w http.ResponseWriter, r *http.Request) {
		c, e := playlistYouTube(r.URL.Query().Get("id"))
		if e != nil {
			http.Error(w, e.Error(), 502)
			return
		}
		jsonReply(w, c)
	})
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
func runEngine(address, profile string) (*exec.Cmd, error) {
	exe, e := os.Executable()
	if e != nil {
		return nil, e
	}
	root := filepath.Dir(exe)
	name := "chrome"
	if runtime.GOOS == "windows" {
		name = "chrome.exe"
	}
	// --test-type hides the engine's warning bar about the allowlist flag,
	// which tab capture needs to work without a click on the extension.
	args := []string{"--app=" + address, "--user-data-dir=" + profile, "--load-extension=" + filepath.Join(root, "bridge"), "--allowlisted-extension-id=" + bridgeID, "--test-type", "--lang=" + tr("pl", "en-US"), "--no-first-run", "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required", "--disable-background-mode", "--window-size=1080,780"}
	cmd := exec.Command(filepath.Join(root, "engine", name), args...)
	return cmd, cmd.Start()
}
func main() {
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		log.Fatal(e)
	}
	a := &app{origin: "http://" + l.Addr().String(), secret: token()}
	if root, e := os.UserConfigDir(); e == nil {
		dir := filepath.Join(root, "Salon")
		// Keep the receiver, queue and engine profile of the earlier "Yamaha Player".
		if _, e := os.Stat(dir); errors.Is(e, fs.ErrNotExist) {
			os.Rename(filepath.Join(root, "Yamaha-LAN-Player"), dir)
		}
		if os.MkdirAll(dir, 0700) == nil {
			a.conf = filepath.Join(dir, "receiver.json")
			p, _ := os.ReadFile(a.conf)
			json.Unmarshal(p, &a.saved)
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
		if a.conf == "" {
			log.Fatal(tr("Brak dostępu do katalogu profilu.", "Cannot access the profile folder."))
		}
		engine, e := runEngine(a.origin, filepath.Join(filepath.Dir(a.conf), "profil"))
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
