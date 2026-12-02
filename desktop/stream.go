package main

import (
	"bufio"
	"context"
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

// Anivexa episode entries, mirroring src/api.ts's watchApi — kept in sync with its curated
// provider list, since downloads use the same source data but are resolved server-side (the
// client's own watchApi.servers()/source() aren't reachable from this Go process).
var anivexaProviders = []string{"reanime", "aniwaves", "kaa", "anipm", "anikoto", "animegg"}
var anivexaProviderLabels = map[string]string{
	"reanime": "ReAnime", "aniwaves": "AniWaves", "kaa": "KickAssAnime",
	"anipm": "Ani.pm", "anikoto": "AniKoto", "animegg": "AnimeGG",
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
	for provider, data := range payload {
		label := anivexaProviderLabels[provider]
		if label == "" {
			label = provider
		}
		for _, pair := range []struct {
			eps  []anivexaEpisode
			lang string
		}{{data.Episodes.Sub, "sub"}, {data.Episodes.Dub, "dub"}} {
			for _, ep := range pair.eps {
				if ep.Number != num || ep.ID == "" {
					continue
				}
				audio := "Sub"
				if pair.lang == "dub" {
					audio = "Dub"
				}
				list.List = append(list.List, srv{ID: ep.ID, Lang: pair.lang, Name: label + " (" + audio + ")"})
			}
		}
	}
	return json.Marshal(list)
}

// link resolves a server id (the Anivexa watch path from listServers) to a playable URL and the
// Referer it needs — Anivexa reports this per-stream since it varies by source site.
func (s *streamService) link(ctx context.Context, postID, serverID string) (string, string, error) {
	if !idPattern.MatchString(serverID) && !regexp.MustCompile(`^[A-Za-z0-9_./-]{1,256}$`).MatchString(serverID) {
		return "", "", badRequest("server")
	}
	target := upstreamBase + serverID
	data, err := fetchBytes(ctx, target, map[string]string{"Accept": "application/json"})
	if err != nil {
		return "", "", fmt.Errorf("could not load source: %w", err)
	}
	var watch struct {
		Streams []struct {
			URL      string `json:"url"`
			Referer  string `json:"referer"`
			IsActive bool   `json:"isActive"`
		} `json:"streams"`
	}
	if json.Unmarshal(data, &watch) != nil || len(watch.Streams) == 0 {
		return "", "", errors.New("no source for that server")
	}
	pick := watch.Streams[0]
	for _, st := range watch.Streams {
		if st.IsActive {
			pick = st
			break
		}
	}
	if pick.URL == "" {
		return "", "", errors.New("no source for that server")
	}
	return pick.URL, pick.Referer, nil
}

func (s *streamService) serve(rw http.ResponseWriter, r *http.Request) {
	http.NotFound(rw, r)
}

func relayPath(target, referer string) string {
	q := url.Values{"u": {target}}
	if referer != "" {
		q.Set("ref", referer)
	}
	return "/hls?" + q.Encode()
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

func serveHLS(rw http.ResponseWriter, r *http.Request) {
	target, err := url.Parse(r.URL.Query().Get("u"))
	if err != nil || (target.Scheme != "https" && target.Scheme != "http") || target.Host == "" {
		http.Error(rw, "bad url", http.StatusBadRequest)
		return
	}
	// Anivexa reports each stream's real required Referer (e.g. the embed site, not the CDN
	// host itself); fall back to the target's own origin when none was given.
	referer := r.URL.Query().Get("ref")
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
	var out strings.Builder
	scanner := bufio.NewScanner(io.LimitReader(res.Body, maxPlaylist))
	scanner.Buffer(make([]byte, 64<<10), 1<<20)
	resolve := func(ref string) string {
		u, err := target.Parse(strings.TrimSpace(ref))
		if err != nil {
			return ref
		}
		return relayPath(u.String(), referer)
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
