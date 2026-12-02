package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// Live test (hits the real upstream AniLab API): GET /api/list?ids= must be converted to the upstream POST.
// Run with LIVE_API=1 go test -run TestListGetBecomesPost .
func TestListGetBecomesPost(t *testing.T) {
	if os.Getenv("LIVE_API") == "" {
		t.Skip("set LIVE_API=1 to run against the real API")
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/list?page=1&ids=1000001230,1000004979", nil)
	proxyAPI(rec, req, newAPICache())
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var res struct {
		Posts []struct {
			ID int `json:"id"`
		} `json:"posts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if len(res.Posts) != 2 {
		t.Fatalf("want 2 posts, got %d: %s", len(res.Posts), rec.Body.String())
	}
}

func TestWatchResponsesAreNotCached(t *testing.T) {
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		calls++
		rw.Header().Set("Content-Type", "application/json")
		rw.Write([]byte(`{"streams":[{"url":"https://cdn.example/master.m3u8"}]}`))
	}))
	defer upstream.Close()

	previous := upstreamBase
	upstreamBase = upstream.URL + "/"
	defer func() { upstreamBase = previous }()
	cache := newAPICache()
	path := "/playback-api/watch/anipm/16498/dub/anipm-1"
	for i := 0; i < 2; i++ {
		recorder := httptest.NewRecorder()
		proxyPlaybackAPI(recorder, httptest.NewRequest(http.MethodGet, path, nil), cache)
		if recorder.Code != http.StatusOK || recorder.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("watch response %d: status %d cache-control %q", i, recorder.Code, recorder.Header().Get("Cache-Control"))
		}
	}
	if calls != 2 {
		t.Fatalf("watch endpoint was served %d times upstream, want 2", calls)
	}
	if _, ok := cache.get("GET " + upstream.URL + strings.TrimPrefix(path, "/playback-api")); ok {
		t.Fatal("watch response was added to the desktop API cache")
	}
}
