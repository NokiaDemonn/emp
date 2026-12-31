package main

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestPrivateMac(t *testing.T) {
	const good = `{"BackendState":"Running","MagicDNSSuffix":"test.ts.net","Self":{"ID":"pc","OS":"windows","DNSName":"pc.test.ts.net.","UserID":5},"Peer":{"a":{"ID":"a","OS":"macOS","UserID":5,"Online":true,"DNSName":"studio.test.ts.net.","TailscaleIPs":["100.100.10.15"]}}}`
	mac, err := personalMac([]byte(good))
	if err != nil || mac.host != "studio.test.ts.net" || mac.ip != "100.100.10.15" {
		t.Fatal(mac, err)
	}
	for from, to := range map[string]string{
		"Running": "Stopped", "macOS": "linux", "studio.test": "pc2.other", "studio.": "odd.name.",
		"100.100.10.15": "8.8.8.8", `"Online":true`: `"Online":false`,
		`"ID":"a"`: `"ID":"pc"`, `"UserID":5,"Online"`: `"UserID":6,"Online"`,
		`"OS":"macOS"`:      `"OS":"macOS","Tags":["dev"]`,
		`"TailscaleIPs"`:    `"Expired":true,"TailscaleIPs"`,
		`"DNSName":"studio`: `"ShareeNode":true,"DNSName":"studio`,
		`"a":{`:             `"b":{"OS":"macOS","Online":true,"UserID":5,"ID":"b","DNSName":"mb.test.ts.net.","TailscaleIPs":["100.100.10.16"]},"a":{`,
	} {
		if _, err := personalMac([]byte(strings.Replace(good, from, to, 1))); err == nil {
			t.Errorf("accepted invalid peer %s", to)
		}
	}
}
func TestInputBoundary(t *testing.T) {
	var events []event
	input := newInput(func(e event) bool { events = append(events, e); return true }, func(mode) {})
	act := func(kind, code byte) error { return input.apply([]byte{kind, code, 128, 0, 255, 255, 255, 136}) }
	if act(keyDown, 65) == nil || len(events) > 0 {
		t.Fatal("key while watching")
	}
	if act(enable, 0) != nil {
		t.Fatal("no control")
	}
	for _, p := range [][]byte{{}, {3}, {0, 0, 0, 0, 0, 0, 0, 0}, {keyDown, 255, 0, 0, 0, 0, 0, 0}, {press, 4, 0, 0, 0, 0, 0, 0}, {wheel, 1, 0, 0, 0, 0, 127, 0}} {
		if input.apply(p) == nil {
			t.Fatal("bad command", p)
		}
	}
	for _, p := range [][2]byte{{move, 0}, {wheel, 1}, {press, 1}, {keyDown, 17}, {heartbeat, 0}, {disable, 0}, {disable, 0}} {
		if err := act(p[0], p[1]); err != nil {
			t.Fatal(err)
		}
	}
	if len(events) != 6 || events[0].x != 32768 || events[0].y != 65535 || events[1].delta != -120 || events[1].code != 1 ||
		events[4].kind != keyUp || events[5].kind != release || input.active {
		t.Fatalf("unexpected events %+v", events)
	}
	if act(move, 0) == nil {
		t.Fatal("move after release")
	}
}

func pair(t *testing.T) (*websocket.Conn, *websocket.Conn) {
	t.Helper()
	remote := make(chan *websocket.Conn, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var up websocket.Upgrader
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		remote <- conn
	}))
	t.Cleanup(server.Close)
	local, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	other := <-remote
	t.Cleanup(func() { local.Close(); other.Close() })
	other.SetReadDeadline(time.Now().Add(8 * time.Second))
	return local, other
}

func TestSession(t *testing.T) {
	for _, response := range []string{"ready", "busy", "invalid", "unknown"} {
		t.Run(response, func(t *testing.T) {
			local, other := pair(t)
			var events []event
			var modes []mode
			var captures atomic.Int32
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := make(chan error, 1)
			go func() {
				done <- session(ctx, local, "456789", func() (*image.RGBA, error) {
					captures.Add(1)
					return image.NewRGBA(image.Rect(0, 0, 128, 80)), nil
				}, func(e event) bool { events = append(events, e); return true }, func(m mode) { modes = append(modes, m) })
			}()
			kind, code, err := other.ReadMessage()
			if err != nil || kind != websocket.TextMessage || string(code) != "456789" || captures.Load() != 0 {
				t.Fatal("premature capture")
			}
			other.WriteMessage(websocket.TextMessage, []byte(response))
			if response != "ready" {
				if <-done == nil || len(events) != 0 || captures.Load() != 0 || len(modes) != 0 {
					t.Fatal("unapproved session")
				}
				return
			}
			kind, pic, err := other.ReadMessage()
			if err != nil || kind != websocket.BinaryMessage || pic[0] != 'J' {
				t.Fatal("no frame", err)
			}
			config, err := jpeg.DecodeConfig(bytes.NewReader(pic[1:]))
			if err != nil || config.Width != 128 || config.Height != 80 {
				t.Fatal("invalid frame")
			}
			other.WriteMessage(websocket.TextMessage, []byte("ok"))
			for _, e := range [][2]byte{{enable, 0}, {press, 0}, {move, 0}, {keyDown, 65}, {disable, 0}, {enable, 0}, {keyDown, 17}, {press, 1}} {
				if err := other.WriteMessage(websocket.BinaryMessage, []byte{e[0], e[1], 0, 0, 0, 0, 0, 0}); err != nil {
					t.Fatal(err)
				}
			}
			other.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""))
			<-done
			if !reflect.DeepEqual(modes, []mode{watch, control, watch, control}) {
				t.Fatal("modes", modes)
			}
			var got []byte
			for _, e := range events {
				got = append(got, e.kind)
			}
			if !bytes.Equal(got, []byte{press, move, keyDown, keyUp, release, keyDown, press, keyUp, release}) {
				t.Fatal("incomplete release", got)
			}
		})
	}
}
