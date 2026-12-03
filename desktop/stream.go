package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	browserUA   = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
	maxPlaylist = 8 << 20
)

var flixImageXORKey = []byte{157, 42, 241, 71, 179, 142, 92, 112, 166, 25, 228, 59, 216, 98, 15, 197}

func unwrapFlixImageSegment(body []byte) ([]byte, bool) {
	offset := 0
	if len(body) > 12 && string(body[:4]) == "RIFF" && string(body[8:12]) == "WEBP" {
		offset = 12
	} else if len(body) > 8 && string(body[:8]) == "\x89PNG\r\n\x1a\n" {
		offset = 8
	}
	if offset == 0 {
		return body, false
	}
	media := append([]byte(nil), body[offset:]...)
	if len(media) > 0 && media[0] != 'G' {
		for i := range media {
			media[i] ^= flixImageXORKey[i%len(flixImageXORKey)]
		}
	}
	return media, true
}

var streamClient = &http.Client{Transport: &http.Transport{
	Proxy:                 http.ProxyFromEnvironment,
	DialContext:           (&net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
	TLSHandshakeTimeout:   10 * time.Second,
	MaxIdleConnsPerHost:   8,
	ResponseHeaderTimeout: 20 * time.Second,
	IdleConnTimeout:       90 * time.Second,
	ForceAttemptHTTP2:     true,
}}

func doWithRetry(req *http.Request) (*http.Response, error) {
	res, err := streamClient.Do(req)
	if err != nil && req.Context().Err() == nil {
		res, err = streamClient.Do(req.Clone(req.Context()))
	}
	return res, err
}

func fetchBytes(ctx context.Context, target string, headers map[string]string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := doWithRetry(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", res.StatusCode)
	}
	return io.ReadAll(io.LimitReader(res.Body, maxPlaylist))
}

type httpError struct {
	status  int
	message string
}

func (e *httpError) Error() string { return e.message }

func writeJSONError(rw http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	var he *httpError
	if errors.As(err, &he) {
		status = he.status
	}
	msg, _ := json.Marshal(map[string]string{"error": err.Error()})
	rw.Header().Set("Content-Type", "application/json")
	rw.WriteHeader(status)
	rw.Write(msg)
}

func badRequest(field string) error {
	return &httpError{http.StatusBadRequest, "invalid " + field}
}

// Keep these provider ranks in sync with src/api.ts. The server list returns the top three
// ranked providers that actually have the requested episode for each audio track.
var anivexaProviders = []string{"anihq", "reanime", "anikoto", "animegg", "animenosub", "anizone", "aniwaves", "pahenime", "kaa", "animedunya", "animeonsen", "anipm", "animeheaven", "mmani"}
var anivexaProvidersByAudio = map[string][]string{
	"sub": {"mmani", "anipm", "anikoto", "animeheaven", "anihq", "animegg", "reanime", "kaa", "animenosub", "aniwaves", "animeonsen", "pahenime", "anizone", "animedunya"},
	"dub": {"anipm", "anikoto", "animegg", "reanime", "kaa", "aniwaves", "animenosub", "anihq", "animeonsen", "pahenime", "anizone", "animedunya", "animeheaven", "mmani"},
}
var anivexaProviderLabels = map[string]string{
	"anihq": "AniHQ", "reanime": "Reanime", "anikoto": "AniKoto", "animegg": "AnimeGG", "animenosub": "AnimeNoSub",
	"anizone": "AniZone", "aniwaves": "AniWaves", "pahenime": "Pahenime", "kaa": "KickAssAnime",
	"animedunya": "AnimeDunya", "animeonsen": "AnimeOnsen", "anipm": "Ani.pm", "animeheaven": "AnimeHeaven", "mmani": "MMani",
}

type anivexaEpisode struct {
	ID     string `json:"id"` // ready-made relative watch path, e.g. "watch/anihq/21/sub/anihq-1"
	Number int    `json:"number"`
}

type anivexaProviderEpisodes struct {
	Error    string `json:"error"`
	Episodes struct {
		Sub []anivexaEpisode `json:"sub"`
		Dub []anivexaEpisode `json:"dub"`
	} `json:"episodes"`
}

func fetchAnivexaEpisodes(ctx context.Context, postID string) (map[string]anivexaProviderEpisodes, error) {
	if !idPattern.MatchString(postID) {
		return nil, badRequest("id")
	}
	target := upstreamBase + "episodes/" + strings.Join(anivexaProviders, "/") + "/" + url.PathEscape(postID) + "?map=false"
	data, err := fetchBytes(ctx, target, map[string]string{"Accept": "application/json"})
	if err != nil {
		return nil, fmt.Errorf("could not load episodes: %w", err)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, errors.New("invalid episodes response")
	}
	out := make(map[string]anivexaProviderEpisodes, len(raw))
	for key, v := range raw {
		if key == "page" || key == "type" || key == "mappings" {
			continue
		}
		var p anivexaProviderEpisodes
		if json.Unmarshal(v, &p) == nil && p.Error == "" {
			out[key] = p
		}
	}
	return out, nil
}

type streamService struct{}

func newStreamService() *streamService { return &streamService{} }

func (s *streamService) listServers(ctx context.Context, postID, episodeID string) ([]byte, error) {
	payload, err := fetchAnivexaEpisodes(ctx, postID)
	if err != nil {
		return nil, err
	}
	num, convErr := strconv.Atoi(episodeID)
	if convErr != nil {
		return nil, badRequest("episode")
	}
	type srv struct {
		ID   string `json:"id"`
		Lang string `json:"lang"`
		Name string `json:"name"`
	}
	list := struct {
		List []srv `json:"list"`
	}{}
	for _, lang := range []string{"sub", "dub"} {
		shown := 0
		for rank, provider := range anivexaProvidersByAudio[lang] {
			data, exists := payload[provider]
			if !exists {
				continue
			}
			label := anivexaProviderLabels[provider]
			if label == "" {
				label = provider
			}
			episodes := data.Episodes.Sub
			audio := "Sub"
			if lang == "dub" {
				episodes = data.Episodes.Dub
				audio = "Dub"
			}
			for _, ep := range episodes {
				if ep.Number == num && ep.ID != "" {
					list.List = append(list.List, srv{ID: ep.ID, Lang: lang, Name: fmt.Sprintf("#%d %s (%s)", rank+1, label, audio)})
					shown++
					break
				}
			}
			if shown == 3 {
				break
			}
		}
	}
	return json.Marshal(list)
}

// link resolves a server id (the Anivexa watch path from listServers) to a playable URL and the
// Referer it needs — Anivexa reports this per-stream since it varies by source site.
func (s *streamService) link(ctx context.Context, postID, serverID string) (string, string, string, error) {
	if !idPattern.MatchString(serverID) && !regexp.MustCompile(`^[A-Za-z0-9_./-]{1,256}$`).MatchString(serverID) {
		return "", "", "", badRequest("server")
	}
	target := upstreamBase + serverID
	data, err := fetchBytes(ctx, target, map[string]string{"Accept": "application/json"})
	if err != nil {
		return "", "", "", fmt.Errorf("could not load source: %w", err)
	}
	var watch struct {
		Streams []struct {
			URL         string            `json:"url"`
			Type        string            `json:"type"`
			Server      string            `json:"server"`
			Referer     string            `json:"referer"`
			Headers     map[string]string `json:"headers"`
			PlaylistKey string            `json:"playlist_key"`
			Key         string            `json:"key"`
			IsActive    bool              `json:"isActive"`
			Priority    int               `json:"priority"`
		} `json:"streams"`
	}
	if json.Unmarshal(data, &watch) != nil || len(watch.Streams) == 0 {
		return "", "", "", errors.New("no source for that server")
	}
	var pick *struct {
		URL         string            `json:"url"`
		Type        string            `json:"type"`
		Server      string            `json:"server"`
		Referer     string            `json:"referer"`
		Headers     map[string]string `json:"headers"`
		PlaylistKey string            `json:"playlist_key"`
		Key         string            `json:"key"`
		IsActive    bool              `json:"isActive"`
		Priority    int               `json:"priority"`
	}
	preferBeta := strings.HasPrefix(serverID, "watch/anipm/")
	for _, st := range watch.Streams {
		kind := strings.ToLower(st.Type)
		isHLS := strings.Contains(kind, "hls") || strings.Contains(kind, "m3u8") || strings.Contains(kind, "mpegurl") || strings.Contains(strings.ToLower(st.URL), ".m3u8")
		if !isHLS {
			continue
		}
		betaPreferred := preferBeta && st.Server == "Beta" && (pick == nil || pick.Server != "Beta")
		if pick == nil || betaPreferred || !preferBeta && (st.IsActive && !pick.IsActive || st.IsActive == pick.IsActive && st.Priority > pick.Priority) {
			pick = &st
		}
	}
	if pick == nil || pick.URL == "" {
		return "", "", "", errors.New("no playable HLS source for that server")
	}
	playlistKey := pick.PlaylistKey
	if playlistKey == "" {
		playlistKey = pick.Key
	}
	referer := pick.Referer
	if referer == "" {
		for name, value := range pick.Headers {
			if strings.EqualFold(name, "Referer") {
				referer = value
				break
			}
		}
	}
	if referer == "" && strings.HasPrefix(serverID, "watch/reanime/") {
		referer = "https://flixcloud.cc/"
	}
	return pick.URL, referer, playlistKey, nil
}

func (s *streamService) serve(rw http.ResponseWriter, r *http.Request) {
	http.NotFound(rw, r)
}

func relayPath(target, referer, playlistKey string) string {
	q := url.Values{"u": {target}}
	if referer != "" {
		q.Set("ref", referer)
	}
	if playlistKey != "" {
		q.Set("pk", playlistKey)
	}
	return "/hls?" + q.Encode()
}

func decodePlaylist(body []byte, encodedKey string) ([]byte, error) {
	if encodedKey == "" || strings.HasPrefix(strings.TrimSpace(string(body)), "#EXTM3U") {
		return body, nil
	}
	key, err := base64.StdEncoding.DecodeString(encodedKey)
	if err != nil || len(key) == 0 {
		return nil, errors.New("invalid playlist key")
	}
	payload, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(body)))
	if err != nil || len(payload) == 0 {
		return nil, errors.New("invalid encoded playlist")
	}
	for i := range payload {
		payload[i] ^= key[i%len(key)]
	}
	if !strings.HasPrefix(strings.TrimSpace(string(payload)), "#EXTM3U") {
		return nil, errors.New("playlist key did not decode an HLS manifest")
	}
	return payload, nil
}

var uriAttr = regexp.MustCompile(`URI="([^"]+)"`)
var idPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

func serveIntroDB(rw http.ResponseWriter, r *http.Request) {
	q := url.Values{}
	for _, k := range []string{"imdb_id", "season", "episode"} {
		q.Set(k, r.URL.Query().Get(k))
	}
	data, err := fetchBytes(r.Context(), "https://api.introdb.app/segments?"+q.Encode(), map[string]string{"Accept": "application/json"})
	if err != nil {
		writeJSONError(rw, &httpError{http.StatusNotFound, "no skip times"})
		return
	}
	rw.Header().Set("Content-Type", "application/json")
	rw.Header().Set("Cache-Control", "private, max-age=3600")
	rw.Write(data)
}

// Skip time providers are proxied through the desktop origin so WebView2 CORS rules do not
// silently turn every lookup into an empty result.
func serveAniSkip(rw http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(rw, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/skips/aniskip/"), "/")
	if len(parts) != 2 || !idPattern.MatchString(parts[0]) || !idPattern.MatchString(parts[1]) {
		http.Error(rw, "bad skip lookup", http.StatusBadRequest)
		return
	}
	target := "https://api.aniskip.com/v2/skip-times/" + parts[0] + "/" + parts[1]
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	serveSkipJSON(rw, r, target)
}

func serveTheIntroDB(rw http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(rw, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	q := url.Values{}
	for _, k := range []string{"tvdb_id", "season", "episode", "mapping", "duration_ms"} {
		for _, value := range r.URL.Query()[k] {
			q.Add(k, value)
		}
	}
	serveSkipJSON(rw, r, "https://api.theintrodb.org/v4/media?"+q.Encode())
}

func serveSkipJSON(rw http.ResponseWriter, r *http.Request, target string) {
	data, err := fetchBytes(r.Context(), target, map[string]string{"Accept": "application/json"})
	if err != nil {
		writeJSONError(rw, &httpError{http.StatusBadGateway, "skip timing service unavailable"})
		return
	}
	rw.Header().Set("Content-Type", "application/json")
	rw.Header().Set("Cache-Control", "private, max-age=3600")
	_, _ = rw.Write(data)
}

func serveHLS(rw http.ResponseWriter, r *http.Request) {
	target, err := url.Parse(r.URL.Query().Get("u"))
	if err != nil || (target.Scheme != "https" && target.Scheme != "http") || target.Host == "" {
		http.Error(rw, "bad url", http.StatusBadRequest)
		return
	}
	// Anivexa reports each stream's real required Referer (e.g. the embed site, not the CDN
	// host itself); fall back to the target's own origin when none was given.
	referer := r.URL.Query().Get("ref")
	playlistKey := r.URL.Query().Get("pk")
	if referer == "" {
		referer = target.Scheme + "://" + target.Host + "/"
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target.String(), nil)
	if err != nil {
		http.Error(rw, "bad url", http.StatusBadRequest)
		return
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Referer", referer)
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}
	res, err := doWithRetry(req)
	if err != nil {
		http.Error(rw, "upstream unreachable", http.StatusBadGateway)
		return
	}
	defer res.Body.Close()
	contentType := res.Header.Get("Content-Type")
	isPlaylist := strings.Contains(strings.ToLower(target.Path), ".m3u8") || strings.Contains(strings.ToLower(contentType), "mpegurl")
	if !isPlaylist {
		if strings.HasPrefix(strings.ToLower(contentType), "image/webp") || strings.HasPrefix(strings.ToLower(contentType), "image/png") || strings.HasSuffix(strings.ToLower(target.Path), ".webp") || strings.HasSuffix(strings.ToLower(target.Path), ".png") {
			body, readErr := io.ReadAll(io.LimitReader(res.Body, 32<<20))
			if readErr != nil {
				http.Error(rw, "segment read failed", http.StatusBadGateway)
				return
			}
			if media, ok := unwrapFlixImageSegment(body); ok {
				rw.Header().Set("Content-Type", "video/mp2t")
				rw.Header().Set("Content-Length", strconv.Itoa(len(media)))
				rw.Header().Set("Cache-Control", "private, max-age=3600")
				rw.WriteHeader(http.StatusOK)
				rw.Write(media)
				return
			}
			rw.Header().Set("Content-Type", "video/mp2t")
			rw.Header().Set("Content-Length", strconv.Itoa(len(body)))
			rw.WriteHeader(res.StatusCode)
			rw.Write(body)
			return
		}
		if !strings.HasPrefix(contentType, "video/") && !strings.Contains(contentType, "mpegurl") {
			contentType = "video/mp2t"
		}
		rw.Header().Set("Content-Type", contentType)
		for _, h := range []string{"Content-Length", "Content-Range", "Accept-Ranges"} {
			if v := res.Header.Get(h); v != "" {
				rw.Header().Set(h, v)
			}
		}
		rw.Header().Set("Cache-Control", "private, max-age=3600")
		rw.WriteHeader(res.StatusCode)
		io.Copy(rw, res.Body)
		return
	}
	if res.StatusCode != http.StatusOK {
		http.Error(rw, "playlist unavailable", http.StatusBadGateway)
		return
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxPlaylist))
	if err != nil {
		http.Error(rw, "playlist read failed", http.StatusBadGateway)
		return
	}
	body, err = decodePlaylist(body, playlistKey)
	if err != nil {
		http.Error(rw, "playlist decode failed", http.StatusBadGateway)
		return
	}
	var out strings.Builder
	scanner := bufio.NewScanner(strings.NewReader(string(body)))
	scanner.Buffer(make([]byte, 64<<10), 1<<20)
	resolve := func(ref string) string {
		u, err := target.Parse(strings.TrimSpace(ref))
		if err != nil {
			return ref
		}
		return relayPath(u.String(), referer, playlistKey)
	}
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case line == "":
		case strings.HasPrefix(line, "#"):
			line = uriAttr.ReplaceAllStringFunc(line, func(m string) string {
				sub := uriAttr.FindStringSubmatch(m)
				if len(sub) < 2 {
					return m
				}
				return `URI="` + resolve(sub[1]) + `"`
			})
		default:
			line = resolve(line)
		}
		out.WriteString(line)
		out.WriteByte('\n')
	}
	rw.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	rw.Header().Set("Cache-Control", "no-store")
	io.WriteString(rw, out.String())
}
