package main

import (
	"image"
	"runtime"
	"strings"
	"unsafe"

	"github.com/lxn/win"
	"golang.org/x/sys/windows"
)

var user32 = windows.NewLazySystemDLL("user32.dll")
var openInputDesktop = user32.NewProc("OpenInputDesktop")
var closeDesktop = user32.NewProc("CloseDesktop")
var desktopInfo = user32.NewProc("GetUserObjectInformationW")

func normalDesktop() bool {
	// Stop on a desktop switch (lock, secure prompts, or sign-out).
	desktop, _, _ := openInputDesktop.Call(0, 0, 1) // DESKTOP_READOBJECTS
	if desktop == 0 {
		return false
	}
	defer closeDesktop.Call(desktop)
	var name [64]uint16
	var needed uint32
	ok, _, _ := desktopInfo.Call(desktop, 2, uintptr(unsafe.Pointer(&name[0])), unsafe.Sizeof(name), uintptr(unsafe.Pointer(&needed)))
	return ok != 0 && strings.EqualFold(windows.UTF16ToString(name[:]), "Default")
}

func primary() (int32, int32) {
	return win.GetSystemMetrics(win.SM_CXSCREEN), win.GetSystemMetrics(win.SM_CYSCREEN)
}

func capturePrimary(width, height int32) captureFunc {
	scale := min(1.0, 1920/float64(width), 1080/float64(height))
	w, h := int32(float64(width)*scale), int32(float64(height)*scale)
	img := image.NewRGBA(image.Rect(0, 0, int(w), int(h)))
	return func() (*image.RGBA, error) {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if x, y := primary(); x != width || y != height || !normalDesktop() || w <= 0 || h <= 0 {
			return nil, errScreen
		}
		screen := win.GetDC(0)
		if screen == 0 {
			return nil, errScreen
		}
		defer win.ReleaseDC(0, screen)
		dc := win.CreateCompatibleDC(screen)
		if dc == 0 {
			return nil, errScreen
		}
		defer win.DeleteDC(dc)
		bmp := win.CreateCompatibleBitmap(screen, w, h)
		if bmp == 0 {
			return nil, errScreen
		}
		defer win.DeleteObject(win.HGDIOBJ(bmp))
		prev := win.SelectObject(dc, win.HGDIOBJ(bmp))
		if prev == 0 {
			return nil, errScreen
		}
		var copied bool
		if width == w && height == h {
			copied = win.BitBlt(dc, 0, 0, w, h, screen, 0, 0, win.SRCCOPY|win.CAPTUREBLT)
		} else {
			win.SetStretchBltMode(dc, win.HALFTONE)
			win.SetBrushOrgEx(dc, 0, 0, nil)
			copied = win.StretchBlt(dc, 0, 0, w, h, screen, 0, 0, width, height, win.SRCCOPY|win.CAPTUREBLT)
		}
		win.SelectObject(dc, prev)
		var info win.BITMAPINFO
		info.BmiHeader = win.BITMAPINFOHEADER{BiSize: uint32(unsafe.Sizeof(info.BmiHeader)), BiWidth: w, BiHeight: -h, BiPlanes: 1, BiBitCount: 32}
		if !copied || win.GetDIBits(dc, bmp, 0, uint32(h), &img.Pix[0], &info, win.DIB_RGB_COLORS) != h {
			return nil, errScreen
		}
		p := img.Pix
		for i := 0; i+3 < len(p); i += 4 {
			p[i], p[i+2], p[i+3] = p[i+2], p[i], 255
		}
		return img, nil
	}
}

func windowsInput(e event) bool {
	if e.kind == keyDown || e.kind == keyUp {
		k := win.KEYBD_INPUT{Type: win.INPUT_KEYBOARD}
		k.Ki.WVk = uint16(e.code)
		if e.kind == keyUp {
			k.Ki.DwFlags |= win.KEYEVENTF_KEYUP
		}
		if (e.code >= 33 && e.code <= 40) || e.code == 45 || e.code == 46 || e.code == 91 {
			k.Ki.DwFlags |= win.KEYEVENTF_EXTENDEDKEY
		}
		return win.SendInput(1, unsafe.Pointer(&k), int32(unsafe.Sizeof(k))) == 1
	}
	// Absolute coordinates without VIRTUALDESK intentionally map the primary monitor.
	var m [2]win.MOUSE_INPUT
	m[0].Mi = win.MOUSEINPUT{Dx: int32(e.x), Dy: int32(e.y), DwFlags: win.MOUSEEVENTF_MOVE | win.MOUSEEVENTF_ABSOLUTE}
	count := uint32(2)
	switch e.kind {
	case move:
		count = 1
	case press:
		m[1].Mi.DwFlags = []uint32{win.MOUSEEVENTF_LEFTDOWN, win.MOUSEEVENTF_RIGHTDOWN, win.MOUSEEVENTF_MIDDLEDOWN}[e.code]
	case release:
		m[1].Mi.DwFlags = []uint32{win.MOUSEEVENTF_LEFTUP, win.MOUSEEVENTF_RIGHTUP, win.MOUSEEVENTF_MIDDLEUP}[e.code]
	case wheel:
		m[1].Mi.DwFlags = win.MOUSEEVENTF_WHEEL
		if e.code == 1 {
			m[1].Mi.DwFlags = win.MOUSEEVENTF_HWHEEL
		}
		m[1].Mi.MouseData = uint32(int32(e.delta))
	default:
		return false
	}
	return win.SendInput(count, unsafe.Pointer(&m[0]), int32(unsafe.Sizeof(m[0]))) == count
}
