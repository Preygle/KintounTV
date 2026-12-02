package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestDecodePlaylist(t *testing.T) {
	plain := []byte("#EXTM3U\n#EXTINF:5,\nsegment.ts\n")
	if got, err := decodePlaylist(plain, ""); err != nil || string(got) != string(plain) {
		t.Fatalf("plain playlist = %q, %v", got, err)
	}

	key := []byte("test-key")
	payload := append([]byte(nil), plain...)
	for i := range payload {
		payload[i] ^= key[i%len(key)]
	}
	encodedKey := base64.StdEncoding.EncodeToString(key)
	encodedBody := base64.StdEncoding.EncodeToString(payload)
	got, err := decodePlaylist([]byte(encodedBody), encodedKey)
	if err != nil || string(got) != string(plain) {
		t.Fatalf("decoded playlist = %q, %v", got, err)
	}
	if _, err := decodePlaylist([]byte(encodedBody), base64.StdEncoding.EncodeToString([]byte("wrong"))); err == nil {
		t.Fatal("expected an invalid playlist key to fail")
	}
}

func TestUnwrapFlixImageSegment(t *testing.T) {
	media := make([]byte, 188)
	for i := range media {
		media[i] = 0x47
	}
	wrapped := append([]byte("RIFF0000WEBP"), media...)
	for i := 12; i < len(wrapped); i++ {
		wrapped[i] ^= flixImageXORKey[(i-12)%len(flixImageXORKey)]
	}
	got, ok := unwrapFlixImageSegment(wrapped)
	if !ok || len(got) != len(media) || got[0] != 0x47 {
		t.Fatalf("unwrapped segment = %d bytes, %v", len(got), ok)
	}
}

func TestRelayPathPreservesPlaylistKey(t *testing.T) {
	path := relayPath("https://cdn.example/level.m3u8", "https://embed.example/", "encoded-key")
	u, err := url.Parse(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := u.Query().Get("pk"); got != "encoded-key" {
		t.Fatalf("playlist key was not preserved: %q", got)
	}
	if !strings.Contains(path, "/hls?") {
		t.Fatalf("unexpected relay path: %q", path)
	}
}

func TestServeHLSDecryptsAndPassesKeyToChildPlaylist(t *testing.T) {
	key := []byte("test-key")
	plain := []byte("#EXTM3U\n#EXTINF:5,\nsegment.ts\n")
	encoded := append([]byte(nil), plain...)
	for i := range encoded {
		encoded[i] ^= key[i%len(key)]
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		rw.Write([]byte(base64.StdEncoding.EncodeToString(encoded)))
	}))
	defer upstream.Close()

	query := url.Values{
		"u":  {upstream.URL + "/master.m3u8"},
		"pk": {base64.StdEncoding.EncodeToString(key)},
	}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/hls?"+query.Encode(), nil)
	serveHLS(recorder, request)
	if recorder.Code != http.StatusOK || !strings.HasPrefix(recorder.Body.String(), "#EXTM3U") {
		t.Fatalf("relay response = %d %q", recorder.Code, recorder.Body.String())
	}
	line := strings.TrimSpace(strings.Split(recorder.Body.String(), "\n")[2])
	relayed, err := url.Parse(line)
	if err != nil {
		t.Fatal(err)
	}
	if got := relayed.Query().Get("pk"); got != base64.StdEncoding.EncodeToString(key) {
		t.Fatalf("child playlist key = %q", got)
	}
	if got := relayed.Query().Get("u"); got != fmt.Sprintf("%s/segment.ts", upstream.URL) {
		t.Fatalf("child URL = %q", got)
	}
}

func TestServeHLSUnwrapsImageSegment(t *testing.T) {
	media := make([]byte, 188)
	for i := range media {
		media[i] = 0x47
	}
	wrapped := append([]byte("RIFF0000WEBP"), media...)
	for i := 12; i < len(wrapped); i++ {
		wrapped[i] ^= flixImageXORKey[(i-12)%len(flixImageXORKey)]
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "image/webp")
		rw.WriteHeader(http.StatusPartialContent)
		rw.Write(wrapped)
	}))
	defer upstream.Close()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/hls?u="+url.QueryEscape(upstream.URL+"/segment.webp"), nil)
	serveHLS(recorder, request)
	if recorder.Code != http.StatusOK || recorder.Header().Get("Content-Type") != "video/mp2t" || len(recorder.Body.Bytes()) != len(media) || recorder.Body.Bytes()[0] != 0x47 {
		t.Fatalf("relay response = %d %s %d bytes", recorder.Code, recorder.Header().Get("Content-Type"), recorder.Body.Len())
	}
}

func TestLinkSelectsPlayableAndCarriesProviderMetadata(t *testing.T) {
	cases := []struct {
		name, path, payload, wantURL, wantReferer, wantKey string
	}{
		{
			name:    "ReAnime HLS key and referer fallback",
			path:    "watch/reanime/16498/sub/reanime-1",
			payload: `{"streams":[{"url":"https://hd2.example/master.m3u8","type":"hls","server":"HD-2","playlist_key":"flix-key"}]}`,
			wantURL: "https://hd2.example/master.m3u8", wantReferer: "https://flixcloud.cc/", wantKey: "flix-key",
		},
		{
			name:    "Ani.pm Beta mirror",
			path:    "watch/anipm/16498/dub/anipm-1",
			payload: `{"streams":[{"url":"https://primary.example/master.m3u8","type":"hls","server":"Ani.pm","isActive":true,"priority":5},{"url":"https://beta.example/master.m3u8","type":"hls","server":"Beta","headers":{"Referer":"https://beta.example/"},"priority":4}]}`,
			wantURL: "https://beta.example/master.m3u8", wantReferer: "https://beta.example/",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) { rw.Write([]byte(tc.payload)) }))
			defer server.Close()
			previous := upstreamBase
			upstreamBase = server.URL + "/"
			defer func() { upstreamBase = previous }()
			gotURL, gotReferer, gotKey, err := newStreamService().link(t.Context(), "16498", tc.path)
			if err != nil {
				t.Fatal(err)
			}
			if gotURL != tc.wantURL || gotReferer != tc.wantReferer || gotKey != tc.wantKey {
				t.Fatalf("link = (%q, %q, %q), want (%q, %q, %q)", gotURL, gotReferer, gotKey, tc.wantURL, tc.wantReferer, tc.wantKey)
			}
		})
	}
}

func TestListServersKeepsThreeProvidersPerAudio(t *testing.T) {
	providers := map[string]any{}
	for _, name := range anivexaProviders {
		subEpisodes := []map[string]any{{"id": "watch/" + name + "/1/sub/" + name + "-1", "number": 1}}
		dubEpisodes := []map[string]any{{"id": "watch/" + name + "/1/dub/" + name + "-1", "number": 1}}
		// Leave a higher ranked provider without this episode so the selector must fill the slot
		// from the next available rank while preserving the displayed global rank.
		if name == "anipm" {
			subEpisodes = nil
		}
		if name == "anikoto" {
			dubEpisodes = nil
		}
		providers[name] = map[string]any{"episodes": map[string]any{
			"sub": subEpisodes,
			"dub": dubEpisodes,
		}}
	}
	server := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		json.NewEncoder(rw).Encode(providers)
	}))
	defer server.Close()
	previous := upstreamBase
	upstreamBase = server.URL + "/"
	defer func() { upstreamBase = previous }()

	data, err := newStreamService().listServers(t.Context(), "1", "1")
	if err != nil {
		t.Fatal(err)
	}
	var response struct {
		List []struct {
			ID   string `json:"id"`
			Lang string `json:"lang"`
			Name string `json:"name"`
		} `json:"list"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatal(err)
	}
	want := []struct{ id, lang, name string }{
		{"mmani", "sub", "#1 MMani (Sub)"},
		{"anikoto", "sub", "#3 AniKoto (Sub)"},
		{"animeheaven", "sub", "#4 AnimeHeaven (Sub)"},
		{"anipm", "dub", "#1 Ani.pm (Dub)"},
		{"animegg", "dub", "#3 AnimeGG (Dub)"},
		{"reanime", "dub", "#4 Reanime (Dub)"},
	}
	if len(response.List) != len(want) {
		t.Fatalf("got %d server entries, want %d: %s", len(response.List), len(want), data)
	}
	for i, item := range response.List {
		parts := strings.Split(item.ID, "/")
		if parts[1] != want[i].id || item.Lang != want[i].lang || item.Name != want[i].name {
			t.Fatalf("server %d = (%q, %q, %q), want (%q, %q, %q)", i, parts[1], item.Lang, item.Name, want[i].id, want[i].lang, want[i].name)
		}
	}
}
