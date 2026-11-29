package main

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

const searchPage = `<script>var ytInitialData = {"contents":{"sectionListRenderer":{"contents":[{"itemSectionRenderer":{"contents":[
{"videoRenderer":{"videoId":"9E6b3swbnWg","title":{"runs":[{"text":"Chopin - Nokturn op.9 nr 2"}]},"ownerText":{"runs":[{"text":"andrea romano"}]},"lengthText":{"simpleText":"4:30"}}},
{"videoRenderer":{"videoId":"IVpuTD-2SEo","title":{"runs":[{"text":"Complete Nocturnes"}]},"shortBylineText":{"runs":[{"text":"HALIDONMUSIC"}]},"lengthText":{"simpleText":"1:54:27"}}},
{"videoRenderer":{"videoId":"9E6b3swbnWg","title":{"runs":[{"text":"Duplicate"}]}}},
{"videoRenderer":{"videoId":"notvalid","title":{"runs":[{"text":"Broken"}]}}},
{"lockupViewModel":{"contentType":"LOCKUP_CONTENT_TYPE_PLAYLIST","contentId":"PLa1rC97wRkZhHT9sEkOmsjfGmqQWQHZni",
 "contentImage":{"collectionThumbnailViewModel":{"primaryThumbnail":{"thumbnailViewModel":{"image":{"sources":[{"url":"https://i.ytimg.com/vi/0iAD_p2Sl48/hq720.jpg?x=1"}]},
 "overlays":[{"thumbnailOverlayBadgeViewModel":{"thumbnailBadges":[{"thumbnailBadgeViewModel":{"text":"21 filmów"}}]}}]}}}},
 "metadata":{"lockupMetadataViewModel":{"title":{"content":"Chopin: Complete Nocturnes"},"metadata":{"contentMetadataViewModel":{"metadataRows":[{"metadataParts":[{"text":{"content":"Rafael"}}]}]}}}}}},
{"lockupViewModel":{"contentType":"LOCKUP_CONTENT_TYPE_VIDEO","contentId":"VoeRkBZ52Lw",
 "contentImage":{"thumbnailViewModel":{"overlays":[{"thumbnailBottomOverlayViewModel":{"badges":[{"thumbnailBadgeViewModel":{"text":"5:06"}}]}}]}},
 "metadata":{"lockupMetadataViewModel":{"title":{"content":"Op. 9 No. 2"},"metadata":{"contentMetadataViewModel":{"metadataRows":[{"metadataParts":[{"text":{"content":"Jan Lisiecki"}}]}]}}}}}}
]}}]}}};</script>`

func TestExtractKeepsPageOrder(t *testing.T) {
	data, e := embedded(searchPage, "ytInitialData")
	if e != nil {
		t.Fatal(e)
	}
	want := []Item{
		{Kind: "video", ID: "9E6b3swbnWg", Title: "Chopin - Nokturn op.9 nr 2", Channel: "andrea romano", Seconds: 270},
		{Kind: "video", ID: "IVpuTD-2SEo", Title: "Complete Nocturnes", Channel: "HALIDONMUSIC", Seconds: 6867},
		{Kind: "playlist", ID: "PLa1rC97wRkZhHT9sEkOmsjfGmqQWQHZni", Title: "Chopin: Complete Nocturnes", Channel: "Rafael", Count: "21 filmów", Cover: "0iAD_p2Sl48"},
		{Kind: "video", ID: "VoeRkBZ52Lw", Title: "Op. 9 No. 2", Channel: "Jan Lisiecki", Seconds: 306},
	}
	if got := extract(data); !reflect.DeepEqual(got, want) {
		t.Fatalf("extract:\n got %+v\nwant %+v", got, want)
	}
}

func TestEmbeddedPlayerResponse(t *testing.T) {
	page := `<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"9E6b3swbnWg","title":"Nocturne \"op. 9\"","lengthSeconds":"269","author":"andrea romano"}};var x = {};</script>`
	data, e := embedded(page, "ytInitialPlayerResponse")
	if e != nil {
		t.Fatal(e)
	}
	if text(data, "videoDetails", "title") != `Nocturne "op. 9"` || text(data, "videoDetails", "lengthSeconds") != "269" {
		t.Fatalf("unexpected details %v", data)
	}
	if _, e := embedded("<html></html>", "ytInitialData"); e == nil {
		t.Fatal("expected an error for a page without data")
	}
}

func TestClock(t *testing.T) {
	for in, want := range map[string]int{"4:30": 270, "1:54:27": 6867, "0:07": 7, "LIVE": 0, "": 0, "1:2:3:4": 0, "-1:00": 0} {
		if got := clock(in); got != want {
			t.Errorf("clock(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestParseLink(t *testing.T) {
	cases := []struct {
		in, video, list string
		ok              bool
	}{
		{"9E6b3swbnWg", "", "", false},
		{"Rachmaninov", "", "", false},
		{"https://www.youtube.com/watch?v=9E6b3swbnWg&t=30", "9E6b3swbnWg", "", true},
		{"youtube.com/watch?v=9E6b3swbnWg", "9E6b3swbnWg", "", true},
		{"https://youtu.be/9E6b3swbnWg?si=abc", "9E6b3swbnWg", "", true},
		{"https://music.youtube.com/watch?v=9E6b3swbnWg&list=PLa1rC97wRkZhHT9sEkOmsjfGmqQWQHZni", "9E6b3swbnWg", "PLa1rC97wRkZhHT9sEkOmsjfGmqQWQHZni", true},
		{"https://www.youtube.com/playlist?list=PLa1rC97wRkZhHT9sEkOmsjfGmqQWQHZni", "", "PLa1rC97wRkZhHT9sEkOmsjfGmqQWQHZni", true},
		{"https://m.youtube.com/shorts/9E6b3swbnWg", "9E6b3swbnWg", "", true},
		{"https://example.com/watch?v=9E6b3swbnWg", "", "", false},
		{"javascript:alert(1)", "", "", false},
		{"Chopin nokturny", "", "", false},
	}
	for _, c := range cases {
		video, list, ok := parseLink(c.in)
		if video != c.video || list != c.list || ok != c.ok {
			t.Errorf("parseLink(%q) = %q, %q, %v", c.in, video, list, ok)
		}
	}
}

func TestLookupRejectsForeignLinks(t *testing.T) {
	if _, e := lookup("https://example.com/song.mp3", ""); e == nil {
		t.Fatal("a foreign link must not be searched")
	}
	if _, e := lookup("   ", ""); e == nil {
		t.Fatal("an empty query must be rejected")
	}
	if _, e := lookup("Chopin", "unknown"); e == nil {
		t.Fatalf("unknown filter: %v", e)
	}
}

func TestPanelRequiresKeyAndOrigin(t *testing.T) {
	a := &app{origin: "http://127.0.0.1:1234", secret: "s3cret"}
	h := a.handler()
	request := func(method, target string, headers map[string]string) int {
		r := httptest.NewRequest(method, target, strings.NewReader("{}"))
		r.Host = "127.0.0.1:1234"
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if code := request("POST", "/library", nil); code != http.StatusForbidden {
		t.Fatalf("no key: %d", code)
	}
	if code := request("POST", "/library", map[string]string{"X-Player-Key": "s3cret", "Origin": "http://evil.example"}); code != http.StatusForbidden {
		t.Fatalf("foreign origin: %d", code)
	}
	if code := request("POST", "/library", map[string]string{"X-Player-Key": "s3cret", "Origin": a.origin}); code != http.StatusNoContent {
		t.Fatalf("panel request: %d", code)
	}
	r := httptest.NewRequest("GET", "/", nil)
	r.Host = "localhost:1234"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusForbidden {
		t.Fatalf("DNS rebinding host: %d", w.Code)
	}
}

func TestLanguage(t *testing.T) {
	never := func() string { t.Fatal("the system language must not be read"); return "" }
	if pickLanguage("PL", never) != "pl" || pickLanguage("en", never) != "en" {
		t.Fatal("SALON_LANG must override the system language")
	}
	if pickLanguage("de", func() string { return "pl" }) != "pl" {
		t.Fatal("an unknown override must fall back to the system language")
	}
	cases := map[string][]string{
		"pl": {"pl_PL.UTF-8"},
		"en": {"en_GB.UTF-8"},
	}
	for want, values := range cases {
		if got := localeLanguage(values...); got != want {
			t.Errorf("localeLanguage(%v) = %s", values, got)
		}
	}
	if got := localeLanguage("", "C.UTF-8", "pl_PL.UTF-8"); got != "pl" {
		t.Errorf("C locale must be skipped, got %s", got)
	}
	if got := localeLanguage("pl:en", "en_US.UTF-8"); got != "pl" {
		t.Errorf("LANGUAGE must win, got %s", got)
	}
	if got := localeLanguage(); got != "en" {
		t.Errorf("no locale must mean English, got %s", got)
	}
}
