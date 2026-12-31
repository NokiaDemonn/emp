// EMP Control is a foreground, single-session Windows publisher. It only
// connects out to a personal Mac selected through Tailscale.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"net"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

type node struct {
	ID, DNSName, OS             string
	UserID                      uint64
	Online, Expired, ShareeNode bool
	Tags, TailscaleIPs          []string
}
type target struct{ host, ip string }

var label = regexp.MustCompile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
var errOffline = errors.New("Open Tailscale on this PC and the Mac, then open EMP Screen on the Mac.")
var errStopped = errors.New("Sharing ended. Open EMP Control again to start a new session.")
var errBusy = errors.New("Stop the current share in the browser or other EMP Control window first.")
var errCode = errors.New("Check the current six-digit code in EMP Screen on the Mac.")
var errScreen = errors.New("The display changed or is unavailable. Unlock this PC and open EMP Control again.")

func personalMac(data []byte) (target, error) {
	var st struct {
		BackendState, MagicDNSSuffix string
		Self                         node
		Peer                         map[string]node
	}
	if json.Unmarshal(data, &st) != nil || st.BackendState != "Running" {
		return target{}, errOffline
	}
	suffix := strings.TrimSuffix(st.MagicDNSSuffix, ".")
	if !strings.HasSuffix(suffix, ".ts.net") || !label.MatchString(strings.TrimSuffix(suffix, ".ts.net")) {
		return target{}, errOffline
	}
	personal := func(n node) bool {
		dns := strings.TrimSuffix(n.DNSName, ".")
		return n.ID != "" && n.UserID != 0 && n.UserID == st.Self.UserID && !n.Expired && !n.ShareeNode && len(n.Tags) == 0 &&
			strings.HasSuffix(dns, "."+suffix) && label.MatchString(strings.TrimSuffix(dns, "."+suffix))
	}
	if !personal(st.Self) || st.Self.OS != "windows" {
		return target{}, errOffline
	}
	var mac target
	for _, n := range st.Peer {
		if n.ID == st.Self.ID || !personal(n) || !n.Online || n.OS != "macOS" {
			continue
		}
		if mac.host != "" {
			return target{}, errors.New("More than one Mac is online. Disconnect the other Macs from Tailscale before pairing.")
		}
		mac.host = strings.TrimSuffix(n.DNSName, ".")
		for _, raw := range n.TailscaleIPs {
			ip := net.ParseIP(raw).To4()
			if ip != nil && ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127 {
				mac.ip = ip.String()
				break
			}
		}
	}
	if mac.ip == "" {
		return target{}, errOffline
	}
	return mac, nil
}

func connect(ctx context.Context, mac target) (*websocket.Conn, error) {
	// Dial the current peer IP directly. The hostname is still the TLS
	// server name, so both the route and the certificate must match.
	d := websocket.Dialer{
		HandshakeTimeout: 8 * time.Second,
		NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var dial net.Dialer
			return dial.DialContext(ctx, "tcp4", net.JoinHostPort(mac.ip, "8444"))
		},
	}
	ws, resp, err := d.DialContext(ctx, "wss://"+mac.host+":8444/control", http.Header{"X-Emp-Control": {"1"}})
	if err != nil {
		if resp != nil {
			resp.Body.Close()
		}
		return nil, errOffline
	}
	return ws, nil
}

type mode int

const (
	watch mode = iota
	control
)

type captureFunc func() (*image.RGBA, error)

// Run capture and input independently. One picture can be outstanding.
// Nothing is captured before the user has granted access and paired.
func session(ctx context.Context, ws *websocket.Conn, code string, capture captureFunc, send inject, status func(mode)) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { ws.Close() })
	defer stop()
	defer ws.Close()
	ws.SetReadLimit(64)
	ws.SetReadDeadline(time.Now().Add(8 * time.Second))
	ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if ws.WriteMessage(websocket.TextMessage, []byte(code)) != nil {
		return errOffline
	}
	kind, msg, err := ws.ReadMessage()
	if err != nil || kind != websocket.TextMessage {
		return errOffline
	}
	switch string(msg) {
	case "busy":
		return errBusy
	case "invalid":
		return errCode
	case "ready":
	default:
		return errOffline
	}
	if ctx.Err() != nil {
		return errStopped
	}
	status(watch)
	input := newInput(send, status)
	defer input.release()
	ack := make(chan struct{}, 1)
	failed := make(chan error, 1)
	go func() {
		err := pictures(ctx, ws, capture, ack)
		failed <- err
		ws.Close()
	}()
	var lastPicture, lastInput time.Time
	for {
		deadline := time.Now().Add(6 * time.Second)
		if !lastPicture.IsZero() {
			deadline = lastPicture.Add(5 * time.Second)
		}
		if input.active {
			deadline = lastInput.Add(3 * time.Second)
			if earlier := lastPicture.Add(3 * time.Second); earlier.Before(deadline) {
				deadline = earlier
			}
		}
		ws.SetReadDeadline(deadline)
		kind, msg, err = ws.ReadMessage()
		if err != nil || ctx.Err() != nil {
			select {
			case cause := <-failed:
				return cause
			default:
				return errStopped
			}
		}
		switch {
		case kind == websocket.TextMessage && string(msg) == "ok":
			lastPicture = time.Now()
			select {
			case ack <- struct{}{}:
			default:
				return errStopped
			}
		case kind == websocket.BinaryMessage && !lastPicture.IsZero():
			if time.Since(lastPicture) > 3*time.Second {
				return errStopped
			}
			if err := input.apply(msg); err != nil {
				return err
			}
			lastInput = time.Now()
		default:
			return errStopped
		}
	}
}

func pictures(ctx context.Context, ws *websocket.Conn, capture captureFunc, ack <-chan struct{}) error {
	tick := time.NewTicker(time.Second / 12)
	defer tick.Stop()
	var sent time.Time
	var last []byte
	var encoded bytes.Buffer
	for {
		if ctx.Err() != nil {
			return errStopped
		}
		img, err := capture()
		if err != nil || img == nil {
			return errScreen
		}
		changed := !bytes.Equal(last, img.Pix)
		if changed {
			last = append(last[:0], img.Pix...)
			encoded.Reset()
			encoded.WriteByte('J')
			if jpeg.Encode(&encoded, img, &jpeg.Options{Quality: 82}) != nil || encoded.Len() >= 4*1024*1024 {
				return errScreen
			}
		}
		if changed || time.Since(sent) >= time.Second {
			if ctx.Err() != nil {
				return errStopped
			}
			ws.SetWriteDeadline(time.Now().Add(4 * time.Second))
			if ws.WriteMessage(websocket.BinaryMessage, encoded.Bytes()) != nil {
				return errStopped
			}
			sent = time.Now()
			select {
			case <-ctx.Done():
				return errStopped
			case <-ack:
			case <-time.After(5 * time.Second):
				return errStopped
			}
		}
		select {
		case <-ctx.Done():
			return errStopped
		case <-tick.C:
		}
	}
}
