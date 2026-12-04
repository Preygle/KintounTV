package main

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// Set before the local HTTP server starts; proxyPlaybackAPI uses this to report the startup cause.
var localPlaybackStartupError string

func startLocalPlaybackAPI() func() {
	base, err := url.Parse(upstreamBase)
	if err != nil || base.Scheme == "" || base.Host == "" {
		localPlaybackStartupError = "invalid ANIVEXA_API_BASE"
		return func() {}
	}
	port := base.Port()
	if port == "" && base.Scheme == "http" {
		port = "80"
	}
	if !((strings.EqualFold(base.Hostname(), "localhost") || base.Hostname() == "127.0.0.1" || base.Hostname() == "::1") && port == "4000") {
		return func() {} // external self-hosted service configured by the user
	}

	healthURL := strings.TrimRight(upstreamBase, "/") + "/_mobile/health"
	if playbackAPIHealthy(healthURL) {
		return func() {} // developer or user already started the service
	}

	exe, err := os.Executable()
	if err != nil {
		localPlaybackStartupError = "could not locate the desktop installation: " + err.Error()
		return func() {}
	}
	apiDir := filepath.Join(filepath.Dir(exe), "anivexa-api")
	if override := os.Getenv("KINTOUN_ANIVEXA_DIR"); override != "" {
		apiDir = override
	}
	if info, statErr := os.Stat(filepath.Join(apiDir, "server.js")); statErr != nil || info.IsDir() {
		localPlaybackStartupError = fmt.Sprintf("Anivexa backend files are missing at %s; reinstall KintounTV", apiDir)
		return func() {}
	}

	node, err := findNode()
	if err != nil {
		localPlaybackStartupError = "Node.js is required to start the Anivexa playback backend. Install Node.js 22 or newer, then restart KintounTV."
		return func() {}
	}
	logDir := filepath.Join(localAppData(), appName, "Logs")
	if err := os.MkdirAll(logDir, 0700); err != nil {
		localPlaybackStartupError = "could not create the backend log directory: " + err.Error()
		return func() {}
	}
	log, err := os.OpenFile(filepath.Join(logDir, "anivexa.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		localPlaybackStartupError = "could not open the backend log: " + err.Error()
		return func() {}
	}
	cmd := exec.Command(node, "server.js")
	cmd.Dir = apiDir
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Env = setEnv(os.Environ(), map[string]string{
		"PORT": "4000", "ANIVEXA_HOST": "127.0.0.1", "CACHE_ENABLED": "true", "NODE_ENV": "production",
	})
	cmd.Stdout, cmd.Stderr = log, log
	if err := cmd.Start(); err != nil {
		log.Close()
		localPlaybackStartupError = fmt.Sprintf("could not start Node.js (%s): %v", node, err)
		return func() {}
	}
	processDone := make(chan struct{})
	var processExitErr error
	go func() {
		processExitErr = cmd.Wait()
		_ = log.Close()
		close(processDone)
	}()

	ready := make(chan struct{})
	go func() {
		defer close(ready)
		for i := 0; i < 100; i++ {
			if playbackAPIHealthy(healthURL) {
				localPlaybackStartupError = ""
				return
			}
			select {
			case <-processDone:
				localPlaybackStartupError = fmt.Sprintf("Anivexa exited before becoming ready (%v); see %s", processExitErr, filepath.Join(logDir, "anivexa.log"))
				break
			default:
			}
			if localPlaybackStartupError != "" {
				return
			}
			time.Sleep(200 * time.Millisecond)
		}
		if localPlaybackStartupError == "" {
			localPlaybackStartupError = fmt.Sprintf("Anivexa did not become ready at %s; see %s", healthURL, filepath.Join(logDir, "anivexa.log"))
		}
	}()
	<-ready
	if localPlaybackStartupError != "" {
		_ = cmd.Process.Kill()
		<-processDone
		return func() {}
	}
	return func() {
		_ = cmd.Process.Kill()
		<-processDone
	}
}

func playbackAPIHealthy(endpoint string) bool {
	client := http.Client{Timeout: 800 * time.Millisecond}
	res, err := client.Get(endpoint)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
	return res.StatusCode == http.StatusOK
}

func findNode() (string, error) {
	if node, err := exec.LookPath("node"); err == nil {
		return node, nil
	}
	for _, path := range []string{
		`C:\Program Files\nodejs\node.exe`,
		`C:\Program Files (x86)\nodejs\node.exe`,
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "nodejs", "node.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "nodejs", "node.exe"),
	} {
		if path == "" {
			continue
		}
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			return path, nil
		}
	}
	return "", fmt.Errorf("Node.js executable not found")
}

func setEnv(environ []string, values map[string]string) []string {
	result := make([]string, 0, len(environ)+len(values))
	for _, entry := range environ {
		key, _, ok := strings.Cut(entry, "=")
		if _, replace := values[strings.ToUpper(key)]; !ok || !replace {
			result = append(result, entry)
		}
	}
	for key, value := range values {
		result = append(result, key+"="+value)
	}
	return result
}
