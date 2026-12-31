package main

import (
	"bytes"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strings"
)

//go:embed web
var embedded embed.FS

type node struct {
	DNSName    string
	UserID     uint64
	OS         string
	ShareeNode bool
	Expired    bool
	Tags       []string
}

type status struct {
	BackendState string
	Self         node
	User         map[string]struct{ LoginName string }
	Peer         map[string]node
}

var machine = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

func personalName(n node) (string, string) {
	dns := strings.ToLower(strings.TrimSuffix(n.DNSName, "."))
	name, suffix, ok := strings.Cut(dns, ".")
	tail, found := strings.CutSuffix(suffix, ".ts.net")
	if !ok || !found || !machine.MatchString(name) || !machine.MatchString(tail) ||
		n.UserID == 0 || n.Expired || n.ShareeNode || len(n.Tags) != 0 {
		return "", ""
	}
	return name, suffix
}

// Only personal Macs in this tailnet can host the iPhone client on port 443.
// The PC also serves its own copy for when the Mac is asleep.
func phoneOrigins(st status) (string, []string, error) {
	name, suffix := personalName(st.Self)
	if name == "" {
		return "", nil, errors.New("A personal Tailscale account and MagicDNS are required.")
	}
	var macs []string
	for _, peer := range st.Peer {
		host, network := personalName(peer)
		if peer.OS == "macOS" && peer.UserID == st.Self.UserID && network == suffix && host != name {
			macs = append(macs, host+"."+network)
		}
	}
	slices.Sort(macs)
	return "https://" + name + "." + suffix + ":" + port, macs, nil
}

type endpoints struct {
	desktop *link
	phone   *link
	origin  string
	files   fs.FS
}

func (e *endpoints) stop() {
	e.desktop.stop()
	e.phone.stop()
}

func (e *endpoints) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if e.desktop.login == "" || !strings.EqualFold(r.Header.Get("Tailscale-User-Login"), e.desktop.login) {
		http.Error(w, "EMP device unavailable", http.StatusForbidden)
		return
	}
	if r.URL.Path == "/emp-link" {
		if r.Header.Get("Origin") == "tauri://localhost" {
			e.desktop.ServeHTTP(w, r)
		} else {
			e.phone.ServeHTTP(w, r)
		}
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	// Never expose a file browser, the EMP profile, a pairing code or the list
	// of Macs. The latter travels only with an authenticated phone hello.
	file := strings.TrimPrefix(r.URL.Path, "/")
	if file == "" {
		file = "index.html"
	}
	mime := ""
	switch file {
	case "index.html":
		mime = "text/html; charset=utf-8"
	case "apple-touch-icon.png", "icon-192.png", "icon-512.png":
		mime = "image/png"
	case "manifest.webmanifest":
		mime = "application/manifest+json"
	default:
		if strings.HasPrefix(file, "assets/") && fs.ValidPath(file) && !strings.Contains(file, "\\") {
			switch path.Ext(file) {
			case ".js":
				mime = "text/javascript; charset=utf-8"
			case ".css":
				mime = "text/css; charset=utf-8"
			case ".woff2":
				mime = "font/woff2"
			}
		}
	}
	if mime == "" {
		http.NotFound(w, r)
		return
	}
	data, err := fs.ReadFile(e.files, file)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if file == "index.html" {
		data = bytes.Replace(data, []byte("<head>"), []byte(`<head><meta name="emp-windows" content="1">`), 1)
	}
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Type", mime)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; manifest-src 'self'; connect-src 'self' wss://"+strings.TrimPrefix(e.origin, "https://")+"; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	h.Set("Content-Length", fmt.Sprint(len(data)))
	if r.Method == http.MethodGet {
		_, _ = w.Write(data)
	}
}

func (l *link) allowedOrigin(r *http.Request) bool {
	if len(r.Header.Values("Origin")) != 1 {
		return false
	}
	origin := r.Header.Get("Origin")
	if l.phoneOrigin == "" {
		return origin == "tauri://localhost"
	}
	if origin == l.phoneOrigin {
		return true
	}
	mac, ok := strings.CutPrefix(origin, "https://")
	return ok && slices.Contains(l.macs, mac)
}
