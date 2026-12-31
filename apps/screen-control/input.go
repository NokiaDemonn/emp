package main

import (
	"encoding/binary"
	"errors"
)

const (
	enable = 1 + iota
	disable
	move
	press
	release
	keyDown
	keyUp
	wheel
	heartbeat
)

type event struct {
	kind, code byte
	x, y       uint16
	delta      int16
}
type inject func(event) bool
type inputState struct {
	active        bool
	keys, buttons map[byte]bool
	x, y          uint16
	send          inject
	status        func(mode)
}

func newInput(send inject, status func(mode)) *inputState {
	return &inputState{send: send, status: status, keys: make(map[byte]bool), buttons: make(map[byte]bool)}
}

func (s *inputState) release() {
	for key := range s.keys {
		s.send(event{kind: keyUp, code: key})
	}
	for button := range s.buttons {
		s.send(event{kind: release, code: button, x: s.x, y: s.y})
	}
	clear(s.keys)
	clear(s.buttons)
	s.active = false
}

func allowedKey(k byte) bool {
	switch k {
	case 8, 9, 13, 16, 17, 18, 20, 27, 32, 33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91, 186, 187, 188, 189, 190, 191, 192, 219, 220, 221, 222:
		return true
	}
	return k >= 48 && k <= 57 || k >= 65 && k <= 90 || k >= 112 && k <= 123
}

func (s *inputState) apply(packet []byte) error {
	if len(packet) != 8 {
		return errStopped
	}
	val := binary.BigEndian.Uint16
	e := event{packet[0], packet[1], val(packet[2:4]), val(packet[4:6]), int16(val(packet[6:]))}
	switch e.kind {
	case enable:
		if !s.active {
			s.active = true
			s.status(control)
		}
		return nil
	case disable:
		s.release()
		s.status(watch)
		return nil
	}
	if !s.active {
		return errStopped
	}
	switch e.kind {
	case heartbeat:
		return nil
	case move:
	case press, release:
		if e.code > 2 {
			return errStopped
		}
		if (e.kind == press) == s.buttons[e.code] {
			return nil
		}
	case wheel:
		if e.code > 1 || e.delta == 0 || e.delta < -1200 || e.delta > 1200 {
			return errStopped
		}
	case keyDown, keyUp:
		if !allowedKey(e.code) {
			return errStopped
		}
		if e.kind == keyUp && !s.keys[e.code] {
			return nil
		}
	default:
		return errStopped
	}
	if !s.send(e) {
		return errors.New("Windows blocked input. Return to a regular app on this PC and reconnect.")
	}
	if e.kind == keyDown {
		s.keys[e.code] = true
	}
	if e.kind == keyUp {
		delete(s.keys, e.code)
	}
	if e.kind == press {
		s.buttons[e.code] = true
	}
	if e.kind == release {
		delete(s.buttons, e.code)
	}
	if e.kind != keyDown && e.kind != keyUp {
		s.x = e.x
		s.y = e.y
	}
	return nil
}
