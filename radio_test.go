package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestStreamTitle(t *testing.T) {
	for meta, want := range map[string]string{
		"StreamTitle='Chopin - Nocturne Op. 9';StreamUrl='';\x00\x00": "Chopin - Nocturne Op. 9",
		"StreamTitle='Caf\xe9 del Mar';":                              "Café del Mar",
		"StreamTitle='  - ';":                                         "",
	} {
		if got, ok := streamTitle([]byte(meta)); !ok || got != want {
			t.Errorf("%q: %q %v", meta, got, ok)
		}
	}
	if _, ok := streamTitle([]byte("StreamUrl='x';")); ok {
		t.Error("no title expected")
	}
}

func TestPlaylistTarget(t *testing.T) {
	for list, want := range map[string]string{
		"#EXTM3U\n#EXTINF:-1,Radio\nhttp://example.org/stream\n":                     "http://example.org/stream",
		"[playlist]\nNumberOfEntries=1\nFile1=https://example.org/a.mp3\nTitle1=A\n": "https://example.org/a.mp3",
	} {
		if got, e := playlistTarget([]byte(list)); e != nil || got != want {
			t.Errorf("%q: %q %v", list, got, e)
		}
	}
	if _, e := playlistTarget([]byte("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n")); e != errHLS {
		t.Errorf("HLS must be recognised: %v", e)
	}
}

func TestDirectoryEntries(t *testing.T) {
	good := directoryEntry{ID: "a", Name: " Jazz FM ", URL: "http://x/list.m3u", Resolved: "http://x/stream", Favicon: "http://x/i.png", Tags: "jazz, smooth jazz,,lounge,easy,more", Country: "gb", Codec: "mp3", Bitrate: 128, CheckOK: 1}
	s, ok := good.station()
	if !ok || s.Name != "Jazz FM" || s.URL != "http://x/stream" || s.Favicon != "" || s.Country != "GB" || s.Codec != "MP3" || strings.Join(s.Tags, "|") != "jazz|smooth jazz|lounge|easy" {
		t.Errorf("%+v %v", s, ok)
	}
	for _, bad := range []func(*directoryEntry){
		func(d *directoryEntry) { d.HLS = 1 },
		func(d *directoryEntry) { d.CheckOK = 0 },
		func(d *directoryEntry) { d.Codec = "WMA" },
		func(d *directoryEntry) { d.URL, d.Resolved = "ftp://x", "" },
	} {
		d := good
		bad(&d)
		if _, ok := d.station(); ok {
			t.Errorf("accepted %+v", d)
		}
	}
}

func TestFindStations(t *testing.T) {
	var asked []url.Values
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Query())
		entry := func(id, name string, clicks int) directoryEntry {
			return directoryEntry{ID: id, Name: name, Resolved: "http://radio/" + id, Codec: "MP3", CheckOK: 1, ClickCount: clicks}
		}
		list := []directoryEntry{entry("a", "Jazz A", 5), entry("b", "Jazz B", 50)}
		if r.URL.Query().Get("tag") != "" {
			list = []directoryEntry{entry("b", "Jazz B", 50), entry("c", "Smooth", 20)}
		}
		json.NewEncoder(w).Encode(list)
	}))
	defer api.Close()
	before := radioAPI
	radioAPI = api.URL
	defer func() { radioAPI = before }()
	list, e := findStations("Jazz", "")
	if e != nil {
		t.Fatal(e)
	}
	var names []string
	for _, s := range list {
		names = append(names, s.Name)
	}
	if strings.Join(names, "|") != "Jazz B|Smooth|Jazz A" {
		t.Errorf("merged by popularity without repeats: %v", names)
	}
	asked = nil
	if _, e := findStations("", "pl"); e != nil || len(asked) != 1 || asked[0].Get("countrycode") != "PL" || asked[0].Get("hidebroken") != "true" {
		t.Errorf("popular stations: %v %v", asked, e)
	}
}

func TestPublicOnly(t *testing.T) {
	for _, address := range []string{"127.0.0.1:80", "192.168.1.10:8000", "10.0.0.1:80", "[::1]:80", "169.254.1.1:80", "100.64.0.1:80"} {
		if publicOnly("tcp", address, nil) == nil {
			t.Errorf("%s must be refused", address)
		}
	}
	if e := publicOnly("tcp", "93.184.216.34:80", nil); e != nil {
		t.Error(e)
	}
}

// An old SHOUTcast server: "ICY 200 OK", metadata every 4 bytes, then it ends.
func icyServer(t *testing.T) string {
	l, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, e := l.Accept()
			if e != nil {
				return
			}
			go func() {
				defer c.Close()
				buf := make([]byte, 4096)
				c.Read(buf)
				meta := "StreamTitle='Bach - Air';"
				block := string(rune((len(meta)+15)/16)) + meta + strings.Repeat("\x00", (len(meta)+15)/16*16-len(meta))
				fmt.Fprint(c, "ICY 200 OK\r\ncontent-type: audio/mpeg\r\nicy-metaint: 4\r\n\r\n")
				fmt.Fprint(c, "abcd"+block+"efgh\x00ijkl")
			}()
		}
	}()
	return "http://" + l.Addr().String() + "/stream"
}

func radioApp(t *testing.T) (*app, *httptest.Server, chan string) {
	radioTest = true
	t.Cleanup(func() { radioTest = false })
	a := &app{origin: "http://127.0.0.1:1234", secret: "key", settings: defaultSettings()}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Host = "127.0.0.1:1234"
		a.handler().ServeHTTP(w, r)
	}))
	t.Cleanup(server.Close)
	events := make(chan string, 8)
	a.events.subs = map[chan string]struct{}{events: {}}
	return a, server, events
}

func get(t *testing.T, address string) (*http.Response, string) {
	resp, e := http.Get(address)
	if e != nil {
		t.Fatal(e)
	}
	defer resp.Body.Close()
	p, _ := io.ReadAll(resp.Body)
	return resp, string(p)
}

func next(t *testing.T, events chan string) map[string]string {
	select {
	case e := <-events:
		var m map[string]string
		json.Unmarshal([]byte(e), &m)
		return m
	case <-time.After(3 * time.Second):
		t.Fatal("no event")
		return nil
	}
}

func TestRadioStream(t *testing.T) {
	_, server, events := radioApp(t)
	station := icyServer(t)
	stream := func(key, address string) string {
		return server.URL + "/radio/stream?" + url.Values{"key": {key}, "url": {address}, "id": {"s1"}}.Encode()
	}
	if resp, _ := get(t, stream("wrong", station)); resp.StatusCode != 403 {
		t.Fatalf("a wrong key must be refused: %d", resp.StatusCode)
	}
	resp, body := get(t, stream("key", station))
	if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "audio/mpeg" || body != "abcdefghijkl" {
		t.Fatalf("%d %q %q", resp.StatusCode, resp.Header.Get("Content-Type"), body)
	}
	if e := next(t, events); e["radio"] != "s1" || e["title"] != "Bach - Air" {
		t.Errorf("title event: %v", e)
	}
	// The empty metadata block repeats no title; the end of the stream is reported.
	if e := next(t, events); e["radio"] != "s1" || e["error"] == "" {
		t.Errorf("end event: %v", e)
	}

	// A playlist leads to the stream, whose format is kept.
	var origin string
	files := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/list.pls":
			w.Header().Set("Content-Type", "audio/x-scpls")
			fmt.Fprintf(w, "[playlist]\nFile1=%s/aac\n", origin)
		case "/hls.m3u8":
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			fmt.Fprint(w, "#EXTM3U\n#EXT-X-TARGETDURATION:6\nseg.aac\n")
		case "/aac":
			w.Header().Set("Content-Type", "audio/aac")
			fmt.Fprint(w, "AAC")
		}
	}))
	defer files.Close()
	origin = files.URL
	resp, body = get(t, stream("key", files.URL+"/list.pls"))
	if resp.Header.Get("Content-Type") != "audio/aac" || body != "AAC" {
		t.Errorf("playlist: %q %q", resp.Header.Get("Content-Type"), body)
	}
	next(t, events) // the end of that stream
	if resp, body := get(t, stream("key", files.URL+"/hls.m3u8")); resp.StatusCode != 502 || !strings.Contains(body, "HLS") {
		t.Errorf("HLS: %d %q", resp.StatusCode, body)
	}

	// Outside the test, the local network is out of reach.
	radioTest = false
	if resp, body := get(t, stream("key", station)); resp.StatusCode != 502 || !strings.Contains(body, "127.0.0.1") {
		t.Errorf("local address: %d %q", resp.StatusCode, body)
	}
}
