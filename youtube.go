package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Item is a video or a playlist found on YouTube, reduced to what the panel shows.
type Item struct {
	Kind    string `json:"kind"`
	ID      string `json:"id"`
	Title   string `json:"title"`
	Channel string `json:"channel,omitempty"`
	Seconds int    `json:"seconds,omitempty"`
	Count   string `json:"count,omitempty"`
	Cover   string `json:"cover,omitempty"`
}

// Collection is a playlist or the answer to a pasted link.
type Collection struct {
	// Source tells the panel how to show it: "search", "video" (a pasted video link) or "playlist".
	Source string `json:"source"`
	Title  string `json:"title"`
	Items  []Item `json:"items"`
}

var (
	videoID    = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	playlistID = regexp.MustCompile(`^[A-Za-z0-9_-]{10,64}$`)
	thumbVideo = regexp.MustCompile(`^https://i\.ytimg\.com/vi/([A-Za-z0-9_-]{11})/`)
	ytHosts    = map[string]bool{"youtube.com": true, "www.youtube.com": true, "m.youtube.com": true, "music.youtube.com": true, "youtu.be": true}
	// YouTube search filters ("sp" parameter): videos only, videos over 20 minutes, playlists.
	searchFilters = map[string]string{"": "EgIQAQ==", "long": "EgQQARgC", "playlists": "EgIQAw=="}
)

var ytClient = &http.Client{Timeout: 12 * time.Second}

func ytFetch(raw string) (string, error) {
	req, e := http.NewRequest("GET", raw, nil)
	if e != nil {
		return "", e
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36")
	req.Header.Set("Accept-Language", acceptLanguage())
	// Decline optional cookies, so the consent page is skipped.
	req.Header.Set("Cookie", "SOCS=CAI")
	resp, e := ytClient.Do(req)
	if e != nil {
		return "", errors.New(tr("Brak połączenia z YouTube.", "No connection to YouTube."))
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf(tr("YouTube odpowiedział kodem %d.", "YouTube answered with code %d."), resp.StatusCode)
	}
	body, e := io.ReadAll(io.LimitReader(resp.Body, 12<<20))
	return string(body), e
}

// unexpected builds the error when used, so it follows the interface language.
func unexpected() error {
	return errors.New(tr("Nieoczekiwana odpowiedź YouTube.", "Unexpected answer from YouTube."))
}

// embedded decodes the JSON object assigned to a variable in a YouTube page.
func embedded(html, name string) (any, error) {
	at := strings.Index(html, "var "+name)
	if at < 0 {
		at = strings.Index(html, name+" = ")
	}
	if at < 0 {
		return nil, unexpected()
	}
	start := strings.IndexByte(html[at:], '{')
	if start < 0 {
		return nil, unexpected()
	}
	var v any
	if e := json.NewDecoder(strings.NewReader(html[at+start:])).Decode(&v); e != nil {
		return nil, unexpected()
	}
	return v, nil
}

func path(v any, keys ...any) any {
	for _, k := range keys {
		switch key := k.(type) {
		case string:
			m, ok := v.(map[string]any)
			if !ok {
				return nil
			}
			v = m[key]
		case int:
			a, ok := v.([]any)
			if !ok || key >= len(a) {
				return nil
			}
			v = a[key]
		}
	}
	return v
}
func text(v any, keys ...any) string {
	s, _ := path(v, keys...).(string)
	return strings.TrimSpace(s)
}

// walk visits every object in document order; YouTube nests results at varying depths.
func walk(v any, visit func(key string, value map[string]any)) {
	switch n := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(n))
		for k := range n {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if child, ok := n[k].(map[string]any); ok {
				visit(k, child)
			}
			walk(n[k], visit)
		}
	case []any:
		for _, child := range n {
			walk(child, visit)
		}
	}
}

func clock(s string) int {
	parts := strings.Split(strings.TrimSpace(s), ":")
	if len(parts) < 2 || len(parts) > 3 {
		return 0
	}
	total := 0
	for _, p := range parts {
		n, e := strconv.Atoi(p)
		if e != nil || n < 0 {
			return 0
		}
		total = total*60 + n
	}
	return total
}

func fromRenderer(v map[string]any) (Item, bool) {
	id := text(v, "videoId")
	if !videoID.MatchString(id) {
		return Item{}, false
	}
	if playable, ok := v["isPlayable"].(bool); ok && !playable {
		return Item{}, false
	}
	title := text(v, "title", "runs", 0, "text")
	if title == "" {
		title = text(v, "title", "simpleText")
	}
	if title == "" {
		return Item{}, false
	}
	channel := text(v, "ownerText", "runs", 0, "text")
	if channel == "" {
		channel = text(v, "shortBylineText", "runs", 0, "text")
	}
	return Item{Kind: "video", ID: id, Title: title, Channel: channel, Seconds: clock(text(v, "lengthText", "simpleText"))}, true
}

func fromLockup(v map[string]any) (Item, bool) {
	kind := map[string]string{"LOCKUP_CONTENT_TYPE_VIDEO": "video", "LOCKUP_CONTENT_TYPE_PLAYLIST": "playlist"}[text(v, "contentType")]
	id := text(v, "contentId")
	meta := path(v, "metadata", "lockupMetadataViewModel")
	title := text(meta, "title", "content")
	if kind == "" || title == "" || (kind == "video" && !videoID.MatchString(id)) || (kind == "playlist" && !playlistID.MatchString(id)) {
		return Item{}, false
	}
	item := Item{Kind: kind, ID: id, Title: title, Channel: text(meta, "metadata", "contentMetadataViewModel", "metadataRows", 0, "metadataParts", 0, "text", "content")}
	walk(v["contentImage"], func(key string, o map[string]any) {
		switch key {
		case "thumbnailBadgeViewModel":
			badge := text(o, "text")
			if kind == "video" && item.Seconds == 0 {
				item.Seconds = clock(badge)
			} else if kind == "playlist" && item.Count == "" {
				item.Count = badge
			}
		case "image":
			if m := thumbVideo.FindStringSubmatch(text(o, "sources", 0, "url")); m != nil && item.Cover == "" {
				item.Cover = m[1]
			}
		}
	})
	if kind == "video" {
		item.Cover = ""
	}
	return item, true
}

// extract lists videos and playlists in page order without duplicates.
func extract(data any) []Item {
	out := []Item{}
	seen := map[string]bool{}
	var visit func(v any)
	visit = func(v any) {
		switch n := v.(type) {
		case []any:
			for _, child := range n {
				visit(child)
			}
		case map[string]any:
			// Results sit in arrays, which keep page order; sorted keys keep the rest stable.
			keys := make([]string, 0, len(n))
			for k := range n {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, key := range keys {
				child := n[key]
				o, ok := child.(map[string]any)
				var item Item
				var found bool
				switch {
				case !ok:
				case key == "videoRenderer" || key == "playlistVideoRenderer":
					item, found = fromRenderer(o)
				case key == "lockupViewModel":
					item, found = fromLockup(o)
				}
				if found {
					if !seen[item.Kind+item.ID] {
						seen[item.Kind+item.ID] = true
						out = append(out, item)
					}
					continue
				}
				visit(child)
			}
		}
	}
	visit(data)
	return out
}

func searchYouTube(query, filter string) ([]Item, error) {
	sp, ok := searchFilters[filter]
	if !ok {
		return nil, errors.New(tr("Nieznany filtr wyszukiwania.", "Unknown search filter."))
	}
	html, e := ytFetch("https://www.youtube.com/results?search_query=" + url.QueryEscape(query) + "&sp=" + url.QueryEscape(sp))
	if e != nil {
		return nil, e
	}
	data, e := embedded(html, "ytInitialData")
	if e != nil {
		return nil, e
	}
	items := extract(data)
	if len(items) > 30 {
		items = items[:30]
	}
	return items, nil
}

func playlistYouTube(id string) (Collection, error) {
	if !playlistID.MatchString(id) {
		return Collection{}, errors.New(tr("To nie jest playlista YouTube.", "This is not a YouTube playlist."))
	}
	html, e := ytFetch("https://www.youtube.com/playlist?list=" + id)
	if e != nil {
		return Collection{}, e
	}
	data, e := embedded(html, "ytInitialData")
	if e != nil {
		return Collection{}, e
	}
	c := Collection{Source: "playlist", Items: []Item{}}
	for _, item := range extract(data) {
		if item.Kind == "video" {
			c.Items = append(c.Items, item)
		}
	}
	walk(data, func(key string, o map[string]any) {
		if key == "playlistMetadataRenderer" && c.Title == "" {
			c.Title = text(o, "title")
		}
	})
	if len(c.Items) == 0 {
		return c, errors.New(tr("Playlista jest pusta, prywatna albo niedostępna.", "The playlist is empty, private or unavailable."))
	}
	if c.Title == "" {
		c.Title = tr("Playlista", "Playlist")
	}
	return c, nil
}

// videoYouTube reads the title and length of one video. Without a connection the
// video can still be played, so the caller gets a placeholder instead of an error.
func videoYouTube(id string) Item {
	item := Item{Kind: "video", ID: id, Title: tr("Film z YouTube", "YouTube video")}
	html, e := ytFetch("https://www.youtube.com/watch?v=" + id)
	if e != nil {
		return item
	}
	data, e := embedded(html, "ytInitialPlayerResponse")
	if e != nil || text(data, "videoDetails", "videoId") != id {
		return item
	}
	if title := text(data, "videoDetails", "title"); title != "" {
		item.Title = title
	}
	item.Channel = text(data, "videoDetails", "author")
	item.Seconds, _ = strconv.Atoi(text(data, "videoDetails", "lengthSeconds"))
	return item
}

// parseLink recognises a YouTube video or playlist link. A bare id is not
// accepted: an eleven-letter word such as "Rachmaninov" would look like one.
func parseLink(raw string) (video, list string, ok bool) {
	raw = strings.TrimSpace(raw)
	if strings.ContainsAny(raw, " \t") {
		return "", "", false
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, e := url.Parse(raw)
	if e != nil || (u.Scheme != "https" && u.Scheme != "http") || !ytHosts[strings.ToLower(u.Hostname())] {
		return "", "", false
	}
	q := u.Query()
	list = q.Get("list")
	if !playlistID.MatchString(list) {
		list = ""
	}
	segments := strings.Split(strings.Trim(u.Path, "/"), "/")
	switch {
	case strings.EqualFold(u.Hostname(), "youtu.be"):
		video = segments[0]
	case segments[0] == "watch":
		video = q.Get("v")
	case len(segments) == 2 && (segments[0] == "shorts" || segments[0] == "embed" || segments[0] == "live"):
		video = segments[1]
	}
	if !videoID.MatchString(video) {
		video = ""
	}
	// A link copied from a playlist page opens the playlist, a watch link the video.
	if segments[0] == "playlist" {
		video = ""
	}
	return video, list, video != "" || list != ""
}

// lookup answers the search field: a link becomes its video or playlist, anything else is searched.
func lookup(query, filter string) (Collection, error) {
	query = strings.TrimSpace(query)
	if query == "" || len(query) > 300 {
		return Collection{}, errors.New(tr("Wpisz, czego chcesz posłuchać.", "Type what you would like to hear."))
	}
	if video, list, ok := parseLink(query); ok {
		if video != "" {
			return Collection{Source: "video", Title: query, Items: []Item{videoYouTube(video)}}, nil
		}
		return playlistYouTube(list)
	}
	if strings.Contains(query, "://") {
		return Collection{}, errors.New(tr("Wklej link do YouTube albo wpisz tytuł.", "Paste a YouTube link or type a title."))
	}
	items, e := searchYouTube(query, filter)
	return Collection{Source: "search", Title: query, Items: items}, e
}
