package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const fixtureToken = "synthetic-local-only-credential"

func fixture(t *testing.T, addr string) *link {
	t.Helper()
	d := t.TempDir()
	if err := os.WriteFile(filepath.Join(d, "daemon.json"), []byte(`{"wsUrl":"`+addr+`","protocolVersion":1,"tokenPath":"ignore"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(d, "token"), []byte(fixtureToken), 0600); err != nil {
		t.Fatal(err)
	}
	return &link{dir: d, login: "me@example.test", code: "ABCDEFGHIJKL", until: time.Now().Add(time.Minute)}
}

func TestRejectNonlocalAndExpired(t *testing.T) {
	for _, addr := range []string{"ws://localhost:4123/ws", "ws://127.0.0.1:0/ws", "ws://127.0.0.1:1@unknown/ws", "ws://127.0.0.1:3/ws?bad", "ws://100.81.20.1:32/ws"} {
		l := fixture(t, addr)
		if _, _, err := local(l.dir); err == nil {
			t.Fatalf("accepted %s", addr)
		}
	}
	l := fixture(t, "ws://127.0.0.1:1/ws")
	l.until = time.Now().Add(-time.Minute)
	if l.claim(l.code, nil) {
		t.Fatal("expired code")
	}
	l.until = time.Now().Add(time.Minute)
	for n := 0; n < 8; n++ {
		if l.claim("bad", nil) {
			t.Fatal("accepted wrong code")
		}
	}
	if l.claim(l.code, nil) {
		t.Fatal("too many attempts")
	}
}

func TestLiveChat(t *testing.T) {
	calls := make(chan string, 4)
	pc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var up websocket.Upgrader
		c, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		var msg frame
		if c.ReadJSON(&msg) != nil || msg.Method != "hello" || !strings.Contains(string(msg.Params), fixtureToken) {
			t.Error("missing local handshake")
			return
		}
		calls <- "hello"
		c.WriteJSON(map[string]any{"id": msg.ID, "result": map[string]any{"protocolVersion": 1, "daemonVersion": "test"}})
		for c.ReadJSON(&msg) == nil {
			calls <- msg.Method
			c.WriteJSON(map[string]any{"method": "terminal.output", "params": "private"})
			c.WriteJSON(map[string]any{"method": "thread.event", "params": map[string]string{"type": "partial", "text": "streamed"}})
			c.WriteJSON(map[string]any{"id": msg.ID, "result": "accepted"})
		}
	}))
	defer pc.Close()
	l := fixture(t, "ws"+strings.TrimPrefix(pc.URL, "http")+"/ws")
	s := httptest.NewServer(l)
	defer s.Close()
	dial := func(origin, login string) *websocket.Conn {
		c, _, _ := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(s.URL, "http")+"/emp-link", http.Header{"Origin": {origin}, "Tailscale-User-Login": {login}})
		if c != nil {
			c.SetReadDeadline(time.Now().Add(2 * time.Second))
			t.Cleanup(func() { c.Close() })
		}
		return c
	}
	const origin = "tauri://localhost"
	if dial(origin, "") != nil || dial(origin, "other@example.test") != nil || dial("https://foreign.test", l.login) != nil {
		t.Fatal("foreign connection")
	}
	receive := func(c *websocket.Conn, want string) {
		t.Helper()
		_, msg, e := c.ReadMessage()
		if e != nil || !json.Valid(msg) || !strings.Contains(string(msg), want) || strings.Contains(string(msg), fixtureToken) {
			t.Fatalf("expected %s, got %s, %v", want, msg, e)
		}
	}
	pair := func(code string) *websocket.Conn {
		c := dial(origin, l.login)
		if c == nil {
			t.Fatal("missing connection")
		}
		c.WriteJSON(map[string]any{"id": 1, "method": "hello", "params": map[string]any{"token": code, "protocolVersion": 1}})
		return c
	}
	receive(pair("bad"), "-32001")
	if len(calls) > 0 {
		t.Fatal("access before pairing")
	}
	c := pair(l.code)
	receive(c, "daemonVersion")
	receive(pair(l.code), "-32001")
	c.WriteJSON(map[string]any{"id": 2, "method": "terminals.open"})
	receive(c, "-32011")
	c.WriteJSON(map[string]any{"id": 3, "method": "threads.send", "params": map[string]string{"text": "hello"}})
	receive(c, "streamed")
	receive(c, "accepted")
	if <-calls != "hello" || <-calls != "threads.send" {
		t.Fatal("unexpected daemon action")
	}
	c.Close()
	for i := 0; i < 100; i++ {
		l.mu.Lock()
		active := l.active
		l.mu.Unlock()
		if active == nil {
			break
		}
		time.Sleep(time.Millisecond * 5)
	}
	again := pair(l.code)
	receive(again, "daemonVersion")
	l.stop()
	if _, _, err := again.ReadMessage(); err == nil {
		t.Fatal("session outlived Serve")
	}
	receive(pair(l.code), "-32001")
}

func TestPortAvailable(t *testing.T) {
	for input, want := range map[string]bool{
		"{}": true, "null": true, "invalid": false,
		`{"TCP":{"8443":{}}}`: false,
		`{"Foreground":{"other":{"Web":{"pc.test.ts.net:8443":{}}}}}`:      false,
		`{"AllowFunnel":{"pc.test.ts.net:8443":true}}`:                     false,
		`{"Web":{"pc.test.ts.net:443":{"Proxy":"http://127.0.0.1:8443"}}}`: true,
	} {
		if portAvailable([]byte(input)) != want {
			t.Fatal(input)
		}
	}
}

// Optional integration test. Always use a separate empty home, no login
// session, no automatic import and a random local port.
func TestEmpd(t *testing.T) {
	path := os.Getenv("EMP_LINK_TEST_BINARY")
	if !filepath.IsAbs(path) {
		t.Skip("specify an absolute EMP_LINK_TEST_BINARY")
	}
	home := t.TempDir()
	dir := filepath.Join(home, "test")
	daemon := exec.Command(path, "--data-dir", dir, "serve", "--no-initial-import", "--ws-port", "0")
	daemon.Dir = home
	daemon.Env = []string{"HOME=" + home, "EMP_DATA_DIR=" + dir, "PATH=/usr/bin:/bin"}
	if err := daemon.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { daemon.Process.Kill(); daemon.Wait() }()
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if _, _, err := local(dir); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no test discovery file")
		}
	}
	l := &link{dir: dir, login: "test@example.test", code: "ABCDEFGHIJKL", until: time.Now().Add(time.Minute)}
	phone := &link{dir: dir, login: l.login, code: "MNOPQRSTUVWX", until: l.until, phoneOrigin: "https://pc.tail1.ts.net:8443", macs: []string{"mac.tail1.ts.net"}}
	e := &endpoints{desktop: l, phone: phone, origin: phone.phoneOrigin}
	s := httptest.NewServer(e)
	defer s.Close()
	defer e.stop()
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(s.URL, "http")+"/emp-link", http.Header{"Origin": {"tauri://localhost"}, "Tailscale-User-Login": {l.login}})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	for i, method := range []string{"hello", "threads.list", "threads.live", "groups.list", "projects.list", "agents.list", "settings.get", "threads.saved"} {
		params := map[string]any{}
		if i == 0 {
			params = map[string]any{"token": l.code, "protocolVersion": 1}
		}
		if err := c.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": i + 1, "method": method, "params": params}); err != nil {
			t.Fatal(err)
		}
		var result struct {
			ID     int
			Result json.RawMessage
			Error  *struct{ Message string }
		}
		if err := c.ReadJSON(&result); err != nil {
			t.Fatal(err)
		}
		if result.Error != nil {
			t.Fatalf("%s failed %s", method, result.Error.Message)
		}
		if result.ID != i+1 || len(result.Result) == 0 {
			t.Fatalf("missing %s result", method)
		}
		if method == "threads.list" {
			var page struct{ Total int }
			if json.Unmarshal(result.Result, &page) != nil || page.Total != 0 {
				t.Fatal("unexpected test data")
			}
		}
	}
	// A Mac may stay connected while the phone pairs from either trusted page.
	tryPhone := func(origin, code string, want string) *websocket.Conn {
		t.Helper()
		viewer, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(s.URL, "http")+"/emp-link", http.Header{"Origin": {origin}, "Tailscale-User-Login": {l.login}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { viewer.Close() })
		viewer.SetReadDeadline(time.Now().Add(4 * time.Second))
		viewer.WriteJSON(map[string]any{"id": 1, "method": "hello", "params": map[string]any{"token": code, "protocolVersion": 1}})
		_, data, err := viewer.ReadMessage()
		if err != nil || !strings.Contains(string(data), want) {
			t.Fatalf("expected %s in phone hello", want)
		}
		return viewer
	}
	tryPhone(phone.phoneOrigin, l.code, "-32001")
	first := tryPhone(phone.phoneOrigin, phone.code, "mac.tail1.ts.net")
	tryPhone("https://mac.tail1.ts.net", phone.code, "-32001")
	first.Close()
	for i := 0; i < 100; i++ {
		phone.mu.Lock()
		active := phone.active
		phone.mu.Unlock()
		if active == nil {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	mobile := tryPhone("https://mac.tail1.ts.net", phone.code, "mac.tail1.ts.net")
	for _, conn := range []*websocket.Conn{mobile, c} {
		conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": 30, "method": "threads.list", "params": map[string]any{}})
		_, msg, err := conn.ReadMessage()
		if err != nil || !strings.Contains(string(msg), `"total":0`) {
			t.Fatal("concurrent chat request failed")
		}
	}
	e.stop()
	for _, conn := range []*websocket.Conn{mobile, c} {
		if _, _, err := conn.ReadMessage(); err == nil {
			t.Fatal("viewer outlived sharing")
		}
	}
}
