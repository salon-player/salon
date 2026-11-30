package main

// Internet radio. Stations come from the open radio-browser.info directory;
// their streams pass through Salon, so any station plays on the laptop's
// speakers (in the panel) and on the receiver (through the player window and
// the usual MP3 stream), whatever its address, protocol or format.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

type Station struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	URL      string   `json:"url"`
	Favicon  string   `json:"favicon,omitempty"`
	Homepage string   `json:"homepage,omitempty"`
	Country  string   `json:"country,omitempty"`
	Tags     []string `json:"tags,omitempty"`
	Codec    string   `json:"codec,omitempty"`
	Bitrate  int      `json:"bitrate,omitempty"`
}

const radioAgent = "Salon (+https://salon-player.github.io)"

var (
	radioAPI = "https://all.api.radio-browser.info"
	// The integration test serves the directory and a station on the local network.
	radioTest = false
)

func init() {
	if v := os.Getenv("SALON_RADIO_API"); v != "" {
		radioAPI, radioTest = strings.TrimRight(v, "/"), true
	}
}

// Formats the engine plays; HLS stations are left out.
var radioCodecs = map[string]bool{"MP3": true, "AAC": true, "AAC+": true, "OGG": true, "OPUS": true, "FLAC": true}

var apiClient = &http.Client{Timeout: 12 * time.Second}

type directoryEntry struct {
	ID         string `json:"stationuuid"`
	Name       string `json:"name"`
	URL        string `json:"url"`
	Resolved   string `json:"url_resolved"`
	Favicon    string `json:"favicon"`
	Homepage   string `json:"homepage"`
	Tags       string `json:"tags"`
	Country    string `json:"countrycode"`
	Codec      string `json:"codec"`
	Bitrate    int    `json:"bitrate"`
	HLS        int    `json:"hls"`
	CheckOK    int    `json:"lastcheckok"`
	ClickCount int    `json:"clickcount"`
}

func cutRunes(s string, n int) string {
	s = strings.TrimSpace(s)
	if r := []rune(s); len(r) > n {
		return strings.TrimSpace(string(r[:n]))
	}
	return s
}

func webAddress(raw string, https bool) string {
	u, e := url.Parse(strings.TrimSpace(raw))
	if e != nil || u.Host == "" || (u.Scheme != "https" && (https || u.Scheme != "http")) {
		return ""
	}
	return u.String()
}

var countryCode = regexp.MustCompile(`^[A-Z]{2}$`)

func (d directoryEntry) station() (Station, bool) {
	address := webAddress(d.Resolved, false)
	if address == "" {
		address = webAddress(d.URL, false)
	}
	codec := strings.ToUpper(strings.TrimSpace(d.Codec))
	if d.ID == "" || address == "" || d.HLS != 0 || d.CheckOK != 1 || !radioCodecs[codec] || strings.TrimSpace(d.Name) == "" {
		return Station{}, false
	}
	s := Station{ID: cutRunes(d.ID, 64), Name: cutRunes(d.Name, 120), URL: address, Favicon: webAddress(d.Favicon, true),
		Homepage: webAddress(d.Homepage, false), Codec: codec, Bitrate: d.Bitrate}
	if c := strings.ToUpper(d.Country); countryCode.MatchString(c) {
		s.Country = c
	}
	for _, tag := range strings.Split(d.Tags, ",") {
		if tag = cutRunes(tag, 30); tag != "" && len(s.Tags) < 4 {
			s.Tags = append(s.Tags, tag)
		}
	}
	return s, true
}

func askDirectory(params url.Values) ([]directoryEntry, error) {
	params.Set("hidebroken", "true")
	params.Set("order", "clickcount")
	params.Set("reverse", "true")
	params.Set("limit", "80")
	req, _ := http.NewRequest("GET", radioAPI+"/json/stations/search?"+params.Encode(), nil)
	req.Header.Set("User-Agent", radioAgent)
	resp, e := apiClient.Do(req)
	if e != nil {
		return nil, e
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("radio-browser.info: %s", resp.Status)
	}
	var list []directoryEntry
	if e := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&list); e != nil {
		return nil, e
	}
	return list, nil
}

// findStations looks stations up by name and by genre at once; without a
// query it lists the most popular ones, in the given country if there is one.
func findStations(query, country string) ([]Station, error) {
	query = cutRunes(query, 100)
	var searches []url.Values
	if query == "" {
		v := url.Values{}
		if country = strings.ToUpper(country); countryCode.MatchString(country) {
			v.Set("countrycode", country)
		}
		searches = append(searches, v)
	} else {
		searches = append(searches, url.Values{"name": {query}}, url.Values{"tag": {strings.ToLower(query)}})
	}
	results := make([][]directoryEntry, len(searches))
	errs := make([]error, len(searches))
	var wg sync.WaitGroup
	for i, v := range searches {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[i], errs[i] = askDirectory(v)
		}()
	}
	wg.Wait()
	var all []directoryEntry
	for i := range searches {
		if errs[i] == nil {
			all = append(all, results[i]...)
		}
	}
	if len(all) == 0 && errs[0] != nil {
		return nil, fmt.Errorf(tr("Katalog stacji radiowych nie odpowiada. %w", "The radio station directory does not answer. %w"), errs[0])
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].ClickCount > all[j].ClickCount })
	seen := map[string]bool{}
	stations := []Station{}
	for _, d := range all {
		s, ok := d.station()
		// The same station is often listed more than once.
		name := strings.ToLower(s.Name) + "\x00" + s.URL
		if !ok || seen[s.ID] || seen[name] {
			continue
		}
		seen[s.ID], seen[name] = true, true
		stations = append(stations, s)
		if len(stations) == 60 {
			break
		}
	}
	return stations, nil
}

/* ---------- streams ---------- */

// publicOnly keeps the stream fetcher away from the local network: a station
// address must not reach the router, the receiver or Salon itself.
func publicOnly(network, address string, _ syscall.RawConn) error {
	host, _, e := net.SplitHostPort(address)
	if e != nil {
		return e
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return errors.New("invalid address")
	}
	if radioTest {
		return nil
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() || ip.IsInterfaceLocalMulticast() {
		return fmt.Errorf(tr("Adres stacji %s wskazuje na sieć lokalną.", "The station address %s points to the local network."), host)
	}
	if v4 := ip.To4(); v4 != nil && v4[0] == 100 && v4[1]&0xc0 == 64 {
		return fmt.Errorf(tr("Adres stacji %s wskazuje na sieć lokalną.", "The station address %s points to the local network."), host)
	}
	return nil
}

// icyConn lets the HTTP client read old SHOUTcast servers, which answer
// "ICY 200 OK" instead of "HTTP/1.0 200 OK".
type icyConn struct {
	net.Conn
	started bool
	pending []byte
}

func (c *icyConn) Read(p []byte) (int, error) {
	if len(c.pending) > 0 {
		n := copy(p, c.pending)
		c.pending = c.pending[n:]
		return n, nil
	}
	if c.started {
		return c.Conn.Read(p)
	}
	c.started = true
	buf := make([]byte, max(len(p), 16))
	n, e := io.ReadAtLeast(c.Conn, buf, 4)
	data := buf[:n]
	if n >= 4 && string(data[:4]) == "ICY " {
		data = append([]byte("HTTP/1.0 "), data[4:]...)
	}
	k := copy(p, data)
	c.pending = data[k:]
	if k > 0 {
		e = nil
	}
	return k, e
}

var streamClient = &http.Client{
	Transport: &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			d := &net.Dialer{Timeout: 10 * time.Second, Control: publicOnly}
			conn, e := d.DialContext(ctx, network, address)
			if e != nil {
				return nil, e
			}
			return &icyConn{Conn: conn}, nil
		},
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
		ForceAttemptHTTP2:     true,
	},
}

var errHLS = errors.New("hls")

// playlistTarget finds the first stream in an M3U or PLS playlist.
func playlistTarget(p []byte) (string, error) {
	if bytes.Contains(p, []byte("#EXT-X-")) {
		return "", errHLS
	}
	lines := bufio.NewScanner(bytes.NewReader(p))
	for lines.Scan() {
		line := strings.TrimSpace(lines.Text())
		if strings.HasPrefix(strings.ToLower(line), "file") {
			if _, value, ok := strings.Cut(line, "="); ok {
				line = strings.TrimSpace(value)
			}
		}
		if address := webAddress(line, false); address != "" {
			return address, nil
		}
	}
	return "", errors.New("empty playlist")
}

func isPlaylist(resp *http.Response) bool {
	ctype := strings.ToLower(resp.Header.Get("Content-Type"))
	for _, kind := range []string{"mpegurl", "scpls", "pls+xml", "x-pls"} {
		if strings.Contains(ctype, kind) {
			return true
		}
	}
	path := strings.ToLower(resp.Request.URL.Path)
	return (strings.HasSuffix(path, ".m3u") || strings.HasSuffix(path, ".m3u8") || strings.HasSuffix(path, ".pls")) && !strings.HasPrefix(ctype, "audio/mpeg")
}

func openStation(ctx context.Context, address string, depth int) (*http.Response, error) {
	req, e := http.NewRequestWithContext(ctx, "GET", address, nil)
	if e != nil {
		return nil, e
	}
	req.Header.Set("User-Agent", radioAgent)
	req.Header.Set("Icy-MetaData", "1")
	resp, e := streamClient.Do(req)
	if e != nil {
		return nil, e
	}
	if resp.StatusCode != 200 {
		resp.Body.Close()
		return nil, fmt.Errorf(tr("Stacja odpowiedziała: %s", "The station answered: %s"), resp.Status)
	}
	if !isPlaylist(resp) {
		return resp, nil
	}
	p, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	resp.Body.Close()
	target, e := playlistTarget(p)
	if errors.Is(e, errHLS) {
		return nil, errors.New(tr("Ta stacja nadaje w formacie HLS, którego Salon nie obsługuje.", "This station broadcasts in HLS, which Salon does not support."))
	}
	if e != nil || depth >= 2 {
		return nil, errors.New(tr("Nie znaleziono strumienia stacji.", "The station's stream was not found."))
	}
	return openStation(ctx, target, depth+1)
}

// icyReader removes ICY metadata blocks from the audio and reports the title
// of the piece on air.
type icyReader struct {
	r     io.Reader
	every int
	left  int
	title func(string)
}

func (m *icyReader) Read(p []byte) (int, error) {
	if m.left == 0 {
		var size [1]byte
		if _, e := io.ReadFull(m.r, size[:]); e != nil {
			return 0, e
		}
		meta := make([]byte, int(size[0])*16)
		if _, e := io.ReadFull(m.r, meta); e != nil {
			return 0, e
		}
		if title, ok := streamTitle(meta); ok {
			m.title(title)
		}
		m.left = m.every
	}
	if len(p) > m.left {
		p = p[:m.left]
	}
	n, e := m.r.Read(p)
	m.left -= n
	return n, e
}

func streamTitle(meta []byte) (string, bool) {
	meta = bytes.TrimRight(meta, "\x00")
	_, rest, ok := bytes.Cut(meta, []byte("StreamTitle='"))
	if !ok {
		return "", false
	}
	title, _, ok := bytes.Cut(rest, []byte("';"))
	if !ok {
		title = bytes.TrimSuffix(rest, []byte("'"))
	}
	text := string(title)
	if !utf8.Valid(title) {
		// Older stations send Latin-1.
		runes := make([]rune, len(title))
		for i, b := range title {
			runes[i] = rune(b)
		}
		text = string(runes)
	}
	text = strings.Join(strings.Fields(text), " ")
	text = strings.Trim(text, " -")
	return cutRunes(text, 200), true
}

var streamID = regexp.MustCompile(`^[\w-]{1,64}$`)

// radioEvent tells the panel about the stream with the given id.
func radioEvent(id string, fields map[string]string) string {
	msg := map[string]string{"radio": id}
	for k, v := range fields {
		msg[k] = v
	}
	p, _ := json.Marshal(msg)
	return string(p)
}

func (a *app) radioStream(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if q.Get("key") != a.secret {
		http.Error(w, tr("Brak dostępu.", "Access denied."), 403)
		return
	}
	id := q.Get("id")
	address := webAddress(q.Get("url"), false)
	if address == "" || !streamID.MatchString(id) {
		http.Error(w, tr("Nieprawidłowy adres stacji.", "Invalid station address."), 400)
		return
	}
	resp, e := openStation(r.Context(), address, 0)
	if e != nil {
		if r.Context().Err() == nil {
			a.events.send(radioEvent(id, map[string]string{"error": e.Error()}))
		}
		http.Error(w, e.Error(), 502)
		return
	}
	defer resp.Body.Close()
	var body io.Reader = resp.Body
	if every, _ := strconv.Atoi(resp.Header.Get("icy-metaint")); every > 0 && every <= 1<<20 {
		last := "\x00"
		body = &icyReader{r: resp.Body, every: every, left: every, title: func(title string) {
			if title != last {
				last = title
				a.events.send(radioEvent(id, map[string]string{"title": title}))
			}
		}}
	}
	ctype := resp.Header.Get("Content-Type")
	if !strings.HasPrefix(ctype, "audio/") && !strings.HasPrefix(ctype, "application/ogg") {
		ctype = "audio/mpeg"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Cache-Control", "no-store")
	flush := http.NewResponseController(w)
	buf := make([]byte, 16<<10)
	for {
		n, e := body.Read(buf)
		if n > 0 {
			flush.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if _, err := w.Write(buf[:n]); err != nil || flush.Flush() != nil {
				return
			}
		}
		if e != nil {
			if r.Context().Err() == nil {
				a.events.send(radioEvent(id, map[string]string{"error": tr("Stacja przerwała nadawanie.", "The station stopped broadcasting.")}))
			}
			return
		}
	}
}

func (a *app) radioSearch(w http.ResponseWriter, r *http.Request) {
	query, country := r.URL.Query().Get("q"), r.URL.Query().Get("country")
	list, e := cachedJSON(a.store, "radio", query+"\x00"+strings.ToUpper(country), searchLife,
		func() ([]Station, error) { return findStations(query, country) },
		func(list []Station) bool { return len(list) > 0 })
	if e != nil {
		http.Error(w, e.Error(), 502)
		return
	}
	jsonReply(w, list)
}
