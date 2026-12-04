package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const maxCatalogBody = 64 << 10

// The catalog stays on the original AniLab API. Anivexa is used only for playback lookups.
var catalogAPIBase = envOr("ANILAB_API_BASE", "https://anilab2.amdapi.click/api/")
var upstreamBase = envOr("ANIVEXA_API_BASE", "http://localhost:4000/")

var catalogHeaders = map[string]string{
	"Accept":       "application/json",
	"Content-Type": "application/json",
	"os-version":   "34",
	"app-id":       "com.xo.anilab",
	"app-version":  "105",
	"os-id":        "",
}

var catalogEndpoints = map[string]bool{
	"home": true, "config": true, "categories": true, "category": true,
	"latest": true, "post": true, "search": true, "list": true,
}

func init() {
	if !strings.HasSuffix(catalogAPIBase, "/") {
		catalogAPIBase += "/"
	}
	if !strings.HasSuffix(upstreamBase, "/") {
		upstreamBase += "/"
	}
}

var upstreamClient = &http.Client{Timeout: 25 * time.Second}
// Anivexa may need to probe fourteen providers on a cold title lookup. Keep catalog calls snappy,
// but allow the initial all-provider playback lookup to finish instead of returning a false 502.
var playbackUpstreamClient = &http.Client{Timeout: 90 * time.Second}

// proxyAPI serves non-streaming catalog operations from the original catalog backend.
func proxyAPI(rw http.ResponseWriter, r *http.Request, cache *apiCache) {
	endpoint := strings.TrimPrefix(r.URL.Path, "/api/")
	if !catalogEndpoints[endpoint] || (r.Method != http.MethodGet && r.Method != http.MethodPost) {
		http.Error(rw, `{"error":"not found"}`, http.StatusNotFound)
		return
	}

	method := r.Method
	target := catalogAPIBase + endpoint
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	var body []byte
	if endpoint == "list" && method == http.MethodGet {
		ids := []int{}
		for _, value := range strings.Split(r.URL.Query().Get("ids"), ",") {
			if id, err := strconv.Atoi(strings.TrimSpace(value)); err == nil && id > 0 {
				ids = append(ids, id)
			}
		}
		body, _ = json.Marshal(map[string][]int{"ids": ids})
		page := r.URL.Query().Get("page")
		if page == "" {
			page = "1"
		}
		target = catalogAPIBase + "list?page=" + url.QueryEscape(page)
		method = http.MethodPost
	} else if method == http.MethodPost {
		var err error
		body, err = io.ReadAll(io.LimitReader(r.Body, maxCatalogBody+1))
		if err != nil || len(body) > maxCatalogBody {
			http.Error(rw, "request too large", http.StatusRequestEntityTooLarge)
			return
		}
	}
	forwardAPI(rw, r, target, method, body, catalogHeaders, method == http.MethodGet, cache)
}

// proxyPlaybackAPI is kept on a distinct local path so no catalog operation can reach Anivexa.
func proxyPlaybackAPI(rw http.ResponseWriter, r *http.Request, cache *apiCache) {
	if r.Method != http.MethodGet {
		http.Error(rw, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}
	if localPlaybackStartupError != "" {
		writeJSONError(rw, &httpError{http.StatusBadGateway, "playback backend unavailable: " + localPlaybackStartupError})
		return
	}
	upstreamPath := strings.TrimPrefix(r.URL.Path, "/playback-api/")
	allowed := false
	for _, root := range []string{"episodes", "watch", "stream"} {
		if upstreamPath == root || strings.HasPrefix(upstreamPath, root+"/") {
			allowed = true
			break
		}
	}
	if !allowed {
		http.Error(rw, `{"error":"not found"}`, http.StatusNotFound)
		return
	}
	target := upstreamBase + upstreamPath
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	cacheable := !strings.HasPrefix(upstreamPath, "watch/") && !strings.HasPrefix(upstreamPath, "stream/")
	forwardAPI(rw, r, target, http.MethodGet, nil, map[string]string{"Accept": "application/json"}, cacheable, cache)
}

func forwardAPI(rw http.ResponseWriter, r *http.Request, target, method string, body []byte, headers map[string]string, cacheable bool, cache *apiCache) {
	cacheKey := method + " " + target
	if cacheable {
		if e, ok := cache.get(cacheKey); ok {
			writeAPI(rw, e.status, e.contentType, e.body)
			return
		}
	}

	var bodyReader io.Reader
	if body != nil {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(r.Context(), method, target, bodyReader)
	if err != nil {
		http.Error(rw, err.Error(), http.StatusBadRequest)
		return
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	client := upstreamClient
	if strings.HasPrefix(r.URL.Path, "/playback-api/") {
		client = playbackUpstreamClient
	}
	res, err := client.Do(req)
	if err != nil {
		body, _ := json.Marshal(map[string]string{"error": "upstream unreachable: " + err.Error()})
		writeAPI(rw, http.StatusBadGateway, "application/json", body)
		return
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		http.Error(rw, `{"error":"upstream read failed"}`, http.StatusBadGateway)
		return
	}
	contentType := res.Header.Get("Content-Type")
	if cacheable && res.StatusCode == http.StatusOK {
		cache.put(cacheKey, apiEntry{status: res.StatusCode, contentType: contentType, body: data, at: time.Now()})
	}
	writeAPI(rw, res.StatusCode, contentType, data)
}

func writeAPI(rw http.ResponseWriter, status int, contentType string, body []byte) {
	if contentType == "" {
		contentType = "application/json"
	}
	rw.Header().Set("Content-Type", contentType)
	rw.Header().Set("Cache-Control", "no-store")
	rw.WriteHeader(status)
	rw.Write(body)
}

type apiEntry struct {
	status      int
	contentType string
	body        []byte
	at          time.Time
}

// apiCache keeps successful GET responses briefly; signed stream lookups bypass it.
type apiCache struct {
	mu      sync.Mutex
	entries map[string]apiEntry
}

func newAPICache() *apiCache { return &apiCache{entries: map[string]apiEntry{}} }

func (c *apiCache) get(key string) (apiEntry, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[key]
	if !ok || time.Since(e.at) > 3*time.Minute {
		delete(c.entries, key)
		return apiEntry{}, false
	}
	return e, true
}

func (c *apiCache) put(key string, e apiEntry) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.entries) >= 256 {
		for k, v := range c.entries {
			if time.Since(v.at) > 3*time.Minute || len(c.entries) >= 256 {
				delete(c.entries, k)
			}
		}
	}
	c.entries[key] = e
}
