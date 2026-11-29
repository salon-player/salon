package main

import (
	"bufio"
	"encoding/xml"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestToastXML(t *testing.T) {
	doc := toastXML(notice{Title: "Bach & Busoni <Chaconne>", Channel: "DG", Next: "Pärt", Picture: "C:/Users/Ewa/AppData/Local/salon-player/Cache/youtube/abc.jpg"})
	if e := xml.Unmarshal([]byte(doc), new(struct{})); e != nil {
		t.Fatalf("the toast must be valid XML: %v\n%s", e, doc)
	}
	for _, want := range []string{"Bach &amp; Busoni &lt;Chaconne&gt;", `placement="attribution"`, "Pärt", "file:///C:/Users/Ewa/AppData/Local/salon-player/Cache/youtube/abc.jpg", `<audio silent="true"/>`} {
		if !strings.Contains(doc, want) {
			t.Errorf("missing %q in %s", want, doc)
		}
	}
	if doc := toastXML(notice{Title: "A"}); strings.Contains(doc, "attribution") || strings.Contains(doc, "<image") {
		t.Errorf("empty parts must be left out: %s", doc)
	}
	if got := fileURL("/home/ewa/.cache/salon-player/youtube/a b.jpg"); got != "file:///home/ewa/.cache/salon-player/youtube/a%20b.jpg" {
		t.Errorf("fileURL: %s", got)
	}
}

func TestNotificationEvents(t *testing.T) {
	a := &app{origin: "http://127.0.0.1:1234", secret: "key", settings: defaultSettings()}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Host = "127.0.0.1:1234"
		a.handler().ServeHTTP(w, r)
	}))
	defer server.Close()
	if resp, _ := http.Get(server.URL + "/events?key=wrong"); resp.StatusCode != 403 {
		t.Fatalf("a wrong key must be refused: %d", resp.StatusCode)
	}
	resp, e := http.Get(server.URL + "/events?key=key")
	if e != nil || resp.StatusCode != 200 {
		t.Fatal(e)
	}
	defer resp.Body.Close()
	lines := bufio.NewScanner(resp.Body)
	lines.Scan() // the opening comment
	go func() {
		time.Sleep(100 * time.Millisecond)
		a.events.send("next")
	}()
	for lines.Scan() {
		if line := lines.Text(); strings.HasPrefix(line, "data:") {
			if line != "data: next" {
				t.Fatalf("event: %q", line)
			}
			break
		}
	}

	r := httptest.NewRequest("POST", "/notify", strings.NewReader(`{"title":""}`))
	r.Host = "127.0.0.1:1234"
	r.Header.Set("Origin", a.origin)
	r.Header.Set("X-Player-Key", "key")
	w := httptest.NewRecorder()
	a.handler().ServeHTTP(w, r)
	if w.Code != 400 {
		t.Fatalf("a notification without a title must be refused: %d", w.Code)
	}
}
