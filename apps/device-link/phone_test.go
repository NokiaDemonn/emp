package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestPhoneAccess(t *testing.T) {
	st := status{Self: node{DNSName: "pc.tail1.ts.net.", UserID: 12}, Peer: map[string]node{
		"good":    {OS: "macOS", DNSName: "mac.tail1.ts.net.", UserID: 12},
		"other":   {OS: "macOS", DNSName: "other.tail1.ts.net.", UserID: 13},
		"shared":  {OS: "macOS", DNSName: "shared.tail1.ts.net.", UserID: 12, ShareeNode: true},
		"old":     {OS: "macOS", DNSName: "old.tail1.ts.net.", UserID: 12, Expired: true},
		"tagged":  {OS: "macOS", DNSName: "tag.tail1.ts.net.", UserID: 12, Tags: []string{"tag:server"}},
		"outside": {OS: "macOS", DNSName: "mac.tail2.ts.net.", UserID: 12},
		"bad":     {OS: "macOS", DNSName: "@mac.tail1.ts.net.", UserID: 12},
		"mobile":  {OS: "iOS", DNSName: "iphone.tail1.ts.net.", UserID: 12},
	}}
	origin, macs, err := phoneOrigins(st)
	if err != nil || origin != "https://pc.tail1.ts.net:8443" || len(macs) != 1 || macs[0] != "mac.tail1.ts.net" {
		t.Fatal("unexpected origin list")
	}
	l := &link{login: "test@example.test", phoneOrigin: origin, macs: macs}
	for input, want := range map[string]bool{
		origin: true, "https://mac.tail1.ts.net": true, "https://pc.tail1.ts.net": false,
		"tauri://localhost": false, "null": false, "": false, "https://mac.tail1.ts.net.evil.test": false,
		"http://mac.tail1.ts.net": false, "https://mac.tail1.ts.net:444": false, "https://user@mac.tail1.ts.net": false,
	} {
		r := httptest.NewRequest("GET", "/emp-link", nil)
		r.Header.Set("Origin", input)
		if l.allowedOrigin(r) != want {
			t.Error(input)
		}
	}
	e := endpoints{desktop: &link{login: l.login}, phone: l, origin: origin, files: fstest.MapFS{
		"index.html":     {Data: []byte("<html><head></head></html>")},
		"assets/site.js": {Data: []byte("true")},
		"token":          {Data: []byte("do not serve")},
	}}
	for _, test := range []struct {
		url, login string
		code       int
	}{
		{"/", l.login, 200}, {"/", "", 403}, {"/", "stranger", 403}, {"/assets/site.js", l.login, 200},
		{"/assets/site.js", "stranger", 403}, {"/token", l.login, 404}, {"/api/pair", l.login, 404}, {"/assets/../token", l.login, 404},
	} {
		req := httptest.NewRequest(http.MethodGet, test.url, nil)
		req.Header.Set("Tailscale-User-Login", test.login)
		w := httptest.NewRecorder()
		e.ServeHTTP(w, req)
		if w.Code != test.code {
			t.Fatal(test, w.Code)
		}
		if test.code == 200 && test.url == "/" {
			if !strings.Contains(w.Body.String(), "emp-windows") || strings.Contains(w.Body.String(), macs[0]) ||
				!strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
				t.Fatal("unsafe app shell")
			}
		}
	}
}
