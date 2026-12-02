package main

import (
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Anivexa API (https://github.com/walterwhite-69/Anivexa-API), self-hosted — see anivexa-api/
// in the repo root. Episode lists and watch links only; catalog data comes from AniList
// GraphQL client-side (src/api.ts), not through this proxy.
var upstreamBase = envOr("ANIVEXA_API_BASE", "http://localhost:4000/")

func init() {
	if !strings.HasSuffix(upstreamBase, "/") {
		upstreamBase += "/"
	}
}

var upstreamClient = &http.Client{Timeout: 25 * time.Second}

func proxyAPI(rw http.ResponseWriter, r *http.Request, cache *apiCache) {
	if r.Method != http.MethodGet {
		http.Error(rw, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}
	upstreamPath := strings.TrimPrefix(r.URL.Path, "/api/")
	// Watch payloads can contain signed CDN links that expire much sooner than catalog data.
	cacheable := !strings.HasPrefix(upstreamPath, "watch/") && !strings.HasPrefix(upstreamPath, "stream/")
	target := upstreamBase + upstreamPath
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}

	if cacheable {
		if e, ok := cache.get(target); ok {
			writeAPI(rw, e.status, e.contentType, e.body)
			return
		}
	}

	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
	if err != nil {
		http.Error(rw, err.Error(), http.StatusBadRequest)
		return
	}
	req.Header.Set("Accept", "application/json")
	res, err := upstreamClient.Do(req)
	if err != nil {
		http.Error(rw, `{"error":"upstream unreachable"}`, http.StatusBadGateway)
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
		cache.put(target, apiEntry{status: res.StatusCode, contentType: contentType, body: data, at: time.Now()})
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

// apiCache keeps successful GET responses for a few minutes.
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
