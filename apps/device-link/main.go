// EMP Link is a foreground companion for the Windows build that has no phone
// endpoint. It speaks the existing EMP protocol. The daemon credential stays
// on the PC. Closing this window ends the foreground Tailscale Serve session.
package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const port = "8443"
const maxMessage = 64 << 20
const authCode = -32001

var localAddress = regexp.MustCompile(`^ws://127\.0\.0\.1:([1-9][0-9]{0,4})/ws$`)

type discovery struct {
	WSURL           string
	ProtocolVersion int
}

func local(dir string) (discovery, string, error) {
	var d discovery
	fail := errors.New("Open EMP on this PC first. Check that it uses the same Windows profile.")
	read := func(name string) ([]byte, error) {
		file := filepath.Join(dir, name)
		info, err := os.Lstat(file)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 16384 {
			return nil, fail
		}
		return os.ReadFile(file)
	}
	raw, e := read("daemon.json")
	if e != nil || json.Unmarshal(raw, &d) != nil || d.ProtocolVersion != 1 {
		return d, "", fail
	}
	match := localAddress.FindStringSubmatch(d.WSURL)
	if match == nil {
		return d, "", fail
	}
	if _, e := strconv.ParseUint(match[1], 10, 16); e != nil {
		return d, "", fail
	}
	// Ignore any supplied tokenPath. EMP's own launcher uses this fixed sibling.
	t, e := read("token")
	if e != nil || len(strings.TrimSpace(string(t))) < 16 {
		return d, "", fail
	}
	return d, strings.TrimSpace(string(t)), nil
}

type link struct {
	dir, login, code string
	phoneOrigin      string
	macs             []string
	mu               sync.Mutex
	failures         int
	until            time.Time
	active           *websocket.Conn
	closed           bool
}

// net/http does not close upgraded sockets when Serve exits.
func (l *link) stop() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.closed = true
	if l.active != nil {
		l.active.Close()
	}
}

func (l *link) claim(code string, conn *websocket.Conn) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed || l.active != nil || l.failures >= 8 || time.Now().After(l.until) {
		return false
	}
	if subtle.ConstantTimeCompare([]byte(code), []byte(l.code)) != 1 {
		l.failures++
		return false
	}
	l.active = conn
	return true
}

func (l *link) release() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.active = nil
	l.until = time.Now().Add(10 * time.Minute)
}

type frame struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

func permitted(method string) bool {
	switch method {
	case "threads.list", "threads.live", "threads.get", "threads.transcript", "threads.related", "threads.context",
		"threads.saved", "threads.setSaved", "threads.rename", "threads.goal", "threads.start", "threads.send",
		"threads.interrupt", "threads.answer", "threads.command", "threads.holders", "threads.watch",
		"projects.list", "agents.list", "settings.get", "groups.list", "groups.create", "groups.update", "groups.delete",
		"groups.add", "groups.remove", "models.list", "commands.list", "attachments.upload", "work.recent", "jobs.list":
		return true
	}
	return false
}
func notify(method string) bool {
	switch method {
	case "thread.event", "thread.renamed", "threads.savedChanged", "groups.changed", "settings.changed", "import.finished", "jobs.changed":
		return true
	}
	return false
}

func (l *link) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Require the same login on the localhost proxy, plus a viewer-specific origin and code.
	if r.URL.Path != "/emp-link" || l.login == "" || !strings.EqualFold(r.Header.Get("Tailscale-User-Login"), l.login) {
		http.Error(w, "EMP device unavailable", http.StatusForbidden)
		return
	}
	upgrader := websocket.Upgrader{CheckOrigin: l.allowedOrigin}
	viewerConn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer viewerConn.Close()
	viewerConn.SetReadLimit(4096)
	viewerConn.SetReadDeadline(time.Now().Add(10 * time.Second))
	var first frame
	var p struct {
		Token           string
		ProtocolVersion int
	}
	if viewerConn.ReadJSON(&first) != nil || first.Method != "hello" || len(first.ID) == 0 || json.Unmarshal(first.Params, &p) != nil {
		return
	}
	var writer sync.Mutex
	send := func(data []byte) error {
		writer.Lock()
		defer writer.Unlock()
		viewerConn.SetWriteDeadline(time.Now().Add(20 * time.Second))
		return viewerConn.WriteMessage(websocket.TextMessage, data)
	}
	reject := func(id json.RawMessage, code int, msg string) error {
		v, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": msg}})
		return send(v)
	}
	if p.ProtocolVersion != 1 || !l.claim(p.Token, viewerConn) {
		reject(first.ID, authCode, "Check the code on the PC. Close any other session using this code. Reopen EMP Link if it expired.")
		return
	}
	defer l.release()
	d, token, err := local(l.dir)
	if err != nil {
		reject(first.ID, authCode, "Reopen EMP on the PC, then reconnect.")
		return
	}
	dial := websocket.Dialer{HandshakeTimeout: 4 * time.Second}
	pc, _, err := dial.Dial(d.WSURL, nil)
	if err != nil {
		reject(first.ID, authCode, "Start EMP on the PC, then reconnect.")
		return
	}
	defer pc.Close()
	pc.SetReadLimit(maxMessage)
	pc.SetReadDeadline(time.Now().Add(6 * time.Second))
	if pc.WriteJSON(map[string]any{"jsonrpc": "2.0", "method": "hello", "id": first.ID,
		"params": map[string]any{"protocolVersion": 1, "client": map[string]string{"kind": "desktop", "version": "0.1.0"}, "token": token}}) != nil {
		return
	}
	var hello struct {
		ID     json.RawMessage
		Result struct {
			ProtocolVersion int
			DaemonVersion   string
		}
	}
	if pc.ReadJSON(&hello) != nil || string(hello.ID) != string(first.ID) || hello.Result.ProtocolVersion != 1 {
		reject(first.ID, authCode, "EMP on the PC rejected this session. Reopen EMP Link.")
		return
	}
	result := map[string]any{"protocolVersion": 1, "daemonVersion": hello.Result.DaemonVersion}
	viewer := "Mac"
	if l.phoneOrigin != "" {
		viewer = "Phone"
		result["macs"] = l.macs
	}
	ack, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": first.ID, "result": result})
	if send(ack) != nil {
		return
	}
	fmt.Println(viewer, "connected. Close this window to stop all sharing.")
	defer fmt.Println(viewer, "disconnected. Its code can reconnect for 10 minutes.")
	viewerConn.SetReadLimit(maxMessage)
	pc.SetReadDeadline(time.Time{})
	extend := func() error { return viewerConn.SetReadDeadline(time.Now().Add(65 * time.Second)) }
	extend()
	viewerConn.SetPongHandler(func(string) error { return extend() })
	done := make(chan struct{})
	defer close(done)
	go func() {
		tick := time.NewTicker(20 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-done:
				return
			case <-tick.C:
				if viewerConn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
					viewerConn.Close()
					return
				}
			}
		}
	}()
	// Only chat replies and events can flow to the viewer. Never relay
	// terminal output or credentials, even if the desktop subscribes to them.
	go func() {
		defer viewerConn.Close()
		for {
			_, data, e := pc.ReadMessage()
			if e != nil {
				return
			}
			var f frame
			if json.Unmarshal(data, &f) != nil || (f.Method != "" && !notify(f.Method)) || (f.Method == "" && len(f.ID) == 0) {
				continue
			}
			if send(data) != nil {
				return
			}
		}
	}()
	for {
		var f frame
		if viewerConn.ReadJSON(&f) != nil {
			return
		}
		var n uint64
		if len(f.ID) == 0 || json.Unmarshal(f.ID, &n) != nil || n == 0 {
			return
		}
		if !permitted(f.Method) {
			if reject(f.ID, -32011, "This action is unavailable in a linked chat workspace.") != nil {
				return
			}
			continue
		}
		// Re-encode the checked envelope rather than passing ambiguous duplicate keys.
		pc.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if pc.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": n, "method": f.Method, "params": f.Params}) != nil {
			return
		}
	}
}

func command(ts string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, ts, args...).Output()
}

// Check the keys in TCP, Web, AllowFunnel, and foreground configurations.
// An unrelated proxy may incidentally use the same digits in its target URL.
func portAvailable(raw []byte) bool {
	var config map[string]any
	if json.Unmarshal(raw, &config) != nil {
		return false
	}
	var used func(map[string]any) bool
	used = func(node map[string]any) bool {
		for key, entry := range node {
			if key == port || strings.HasSuffix(key, ":"+port) {
				return true
			}
			if child, ok := entry.(map[string]any); ok && used(child) {
				return true
			}
		}
		return false
	}
	return !used(config)
}

func run(input *bufio.Reader) error {
	dir := os.Getenv("EMP_DATA_DIR")
	if dir == "" {
		dir = filepath.Join(os.Getenv("LOCALAPPDATA"), "EMP")
	}
	if !filepath.IsAbs(dir) {
		return errors.New("EMP needs an absolute profile folder.")
	}
	if _, _, err := local(dir); err != nil {
		return err
	}
	ts := filepath.Join(os.Getenv("ProgramFiles"), "Tailscale", "tailscale.exe")
	if !filepath.IsAbs(ts) {
		return errors.New("Install Tailscale for Windows.")
	}
	raw, e := command(ts, "status", "--json")
	var st status
	if e != nil || json.Unmarshal(raw, &st) != nil || st.BackendState != "Running" || st.Self.UserID == 0 {
		return errors.New("Open Tailscale and sign in on this PC.")
	}
	login := st.User[strconv.FormatUint(st.Self.UserID, 10)].LoginName
	origin, macs, err := phoneOrigins(st)
	if err != nil || login == "" {
		return errors.New("A personal Tailscale account and MagicDNS are required.")
	}
	files, err := fs.Sub(embedded, "web/dist")
	if err != nil {
		return err
	}
	if _, err := fs.Stat(files, "index.html"); err != nil {
		return errors.New("This build is missing the phone interface. Use the EMP Link build script.")
	}
	raw, e = command(ts, "serve", "status", "--json")
	if e != nil || !portAvailable(raw) {
		return errors.New("Cannot reserve Tailscale Serve port 8443. Existing services were left alone.")
	}
	listener, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		return errors.New("Could not start the local EMP Link service.")
	}
	defer listener.Close()
	fmt.Println("EMP Link  /  Windows")
	fmt.Println("Share this PC's EMP chats with your Mac and phone over Tailscale?")
	fmt.Println("Paired devices can read chats and direct agents with your PC's permissions.")
	fmt.Println("Use only your own devices. Close this window to stop sharing.")
	fmt.Println("Use Tailscale Serve only. Leave public Funnel off.")
	fmt.Println("HTTPS can publish this PC's Tailscale DNS name in certificate logs.")
	fmt.Println("Press Enter to start, or close this window to cancel.")
	if _, err := input.ReadString('\n'); err != nil {
		return err
	}
	desktop := &link{dir: dir, login: login, code: rand.Text()[:12], until: time.Now().Add(10 * time.Minute)}
	phone := &link{dir: dir, login: login, code: rand.Text()[:12], until: desktop.until, phoneOrigin: origin, macs: macs}
	share := &endpoints{desktop: desktop, phone: phone, origin: origin, files: files}
	server := http.Server{Handler: share, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second}
	defer share.stop()
	defer server.Close()
	go server.Serve(listener)
	fmt.Printf("\nIn EMP > Devices, choose or enter %s\n", strings.Split(st.Self.DNSName, ".")[0])
	fmt.Printf("Direct phone link    %s/\n\n", origin)
	for _, row := range []struct{ label, code string }{{"Mac", desktop.code}, {"Phone", phone.code}} {
		fmt.Printf("%-6s code    %s-%s-%s\n", row.label, row.code[:4], row.code[4:8], row.code[8:])
	}
	fmt.Println("Keep codes private. Pair within 10 minutes. Close this window for new codes.")
	serve := exec.Command(ts, "serve", "--https="+port, "http://"+listener.Addr().String())
	serve.Stdin = os.Stdin
	serve.Stdout = os.Stdout
	serve.Stderr = os.Stderr
	if err := serve.Run(); err != nil {
		return errors.New("Tailscale Serve stopped. Check Tailscale and try again.")
	}
	return nil
}

func main() {
	input := bufio.NewReader(os.Stdin)
	if err := run(input); err != nil {
		fmt.Println(err)
		fmt.Println("Press Enter to close.")
		input.ReadString('\n')
	}
}
