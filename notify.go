package main

import (
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Notifications about a new piece are shown by Salon itself, under its own
// name and icon: through the desktop's notification service on Linux and as
// a Windows toast. The panel falls back to the engine's notifications when
// this fails, for example without a notification service.
type notice struct {
	Title, Channel, Next string
	Picture              string // a local image file, or ""
	Icon                 string // Salon's icon, or ""
}

var errNoNotifications = errors.New("notifications are not available")

// icon is Salon's icon, shipped next to the program in the bridge folder.
func icon() string {
	exe, e := os.Executable()
	if e != nil {
		return ""
	}
	path := filepath.Join(filepath.Dir(exe), "bridge", "icon-128.png")
	if !exists(path) {
		return ""
	}
	return path
}

// picture keeps the piece's thumbnail in the cache, so the notification can show it.
func (s *store) picture(id string) string {
	if s == nil || !videoID.MatchString(id) {
		return ""
	}
	path := filepath.Join(s.results(), id+".jpg")
	if exists(path) {
		return path
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, e := client.Get("https://i.ytimg.com/vi/" + id + "/mqdefault.jpg")
	if e != nil {
		return ""
	}
	defer resp.Body.Close()
	p, e := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if e != nil || resp.StatusCode != 200 || len(p) == 0 || os.MkdirAll(s.results(), 0700) != nil || s.save(path, p) != nil {
		return ""
	}
	return path
}

// hub passes actions from notifications ("next", "show") to the open panels.
type hub struct {
	mu   sync.Mutex
	subs map[chan string]struct{}
}

func (h *hub) send(event string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.subs {
		select {
		case c <- event:
		default:
		}
	}
}

func (h *hub) serve(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", 500)
		return
	}
	c := make(chan string, 8)
	h.mu.Lock()
	if h.subs == nil {
		h.subs = map[chan string]struct{}{}
	}
	h.subs[c] = struct{}{}
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.subs, c)
		h.mu.Unlock()
	}()
	w.Header().Set("Content-Type", "text/event-stream")
	fmt.Fprint(w, ": salon\n\n")
	flusher.Flush()
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case event := <-c:
			fmt.Fprintf(w, "data: %s\n\n", event)
		case <-tick.C:
			fmt.Fprint(w, ": still here\n\n")
		}
		flusher.Flush()
	}
}

func (a *app) notifyHandler(w http.ResponseWriter, r *http.Request) {
	var n struct {
		ID, Title, Channel, Next string
	}
	if e := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&n); e != nil || n.Title == "" {
		http.Error(w, tr("Nieprawidłowe powiadomienie.", "Invalid notification."), 400)
		return
	}
	cut := func(s string) string {
		if r := []rune(s); len(r) > 200 {
			return string(r[:200])
		}
		return s
	}
	e := showNotice(notice{Title: cut(n.Title), Channel: cut(n.Channel), Next: cut(n.Next), Picture: a.store.picture(n.ID), Icon: icon()}, a.events.send)
	if e != nil {
		http.Error(w, e.Error(), http.StatusNotImplemented)
		return
	}
	w.WriteHeader(204)
}

func escapeXML(s string) string {
	var b strings.Builder
	xml.EscapeText(&b, []byte(s))
	return b.String()
}

// fileURL turns a local path into a file:// address, on Windows too.
func fileURL(path string) string {
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return (&url.URL{Scheme: "file", Path: path}).String()
}

// toastXML is the Windows toast for the notice.
func toastXML(n notice) string {
	var b strings.Builder
	b.WriteString(`<toast duration="short"><visual><binding template="ToastGeneric">`)
	b.WriteString("<text>" + escapeXML(n.Title) + "</text>")
	if n.Channel != "" {
		b.WriteString("<text>" + escapeXML(n.Channel) + "</text>")
	}
	if n.Next != "" {
		b.WriteString(`<text placement="attribution">` + escapeXML(tr("Następnie: ", "Up next: ")+n.Next) + "</text>")
	}
	if n.Picture != "" {
		b.WriteString(`<image placement="appLogoOverride" src="` + escapeXML(fileURL(n.Picture)) + `"/>`)
	}
	b.WriteString(`</binding></visual><audio silent="true"/></toast>`)
	return b.String()
}
