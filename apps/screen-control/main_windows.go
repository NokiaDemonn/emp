package main

import (
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"github.com/lxn/win"
	"golang.org/x/sys/windows"
)

func text(s string) *uint16 { p, _ := windows.UTF16PtrFromString(s); return p }
func setText(h win.HWND, s string) {
	ptr := text(s)
	win.SendMessage(h, win.WM_SETTEXT, 0, uintptr(unsafe.Pointer(ptr)))
	runtime.KeepAlive(ptr)
}
func alert(s string) { win.MessageBox(0, text(s), text("EMP Control"), win.MB_OK|win.MB_ICONWARNING) }

func discover() (target, error) {
	path, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil {
		return target{}, errOffline
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(path, "Tailscale", "tailscale.exe"), "status", "--json")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	data, err := cmd.Output()
	if err != nil {
		return target{}, errOffline
	}
	return personalMac(data)
}

const (
	allowID  = 101
	cancelID = 102
	update   = win.WM_APP + 10
	finished = win.WM_APP + 11
)

type window struct {
	handle, heading, info, code, allow, stop, help win.HWND
	mac                                            target
	cancel                                         context.CancelFunc
	closing                                        bool
	done                                           chan error
}

func (ui *window) start() {
	if ui.cancel != nil || ui.closing {
		return
	}
	var buf [8]uint16
	win.SendMessage(ui.code, win.WM_GETTEXT, uintptr(len(buf)), uintptr(unsafe.Pointer(&buf[0])))
	code := windows.UTF16ToString(buf[:])
	if len(code) != 6 || strings.Trim(code, "0123456789") != "" {
		setText(ui.help, "Enter the six digits shown in EMP Screen on the Mac.")
		win.SetFocus(ui.code)
		return
	}
	w, h := primary()
	if w <= 0 || h <= 0 || !normalDesktop() {
		alert(errScreen.Error())
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	ui.cancel = cancel
	win.EnableWindow(ui.allow, false)
	setText(ui.code, "")
	win.EnableWindow(ui.code, false)
	setText(ui.help, "Connecting to the Mac…")
	win.SetFocus(ui.stop)
	go func() {
		ws, err := connect(ctx, ui.mac)
		if err == nil {
			err = session(ctx, ws, code, capturePrimary(w, h), windowsInput, func(m mode) {
				win.PostMessage(ui.handle, update, uintptr(m), 0)
			})
		}
		ui.done <- err
		win.PostMessage(ui.handle, finished, 0, 0)
	}()
}

func (ui *window) close(h win.HWND) {
	ui.closing = true
	if ui.cancel != nil {
		ui.cancel()
		setText(ui.help, "Stopping sharing…")
		return
	}
	win.DestroyWindow(h)
}

func (ui *window) proc(h win.HWND, msg uint32, w, l uintptr) uintptr {
	switch msg {
	case win.WM_COMMAND:
		if w>>16 == win.BN_CLICKED {
			switch uint16(w) {
			case allowID:
				ui.start()
			case cancelID, win.IDCANCEL:
				ui.close(h)
			}
		}
	case update:
		if ui.closing || ui.cancel == nil {
			return 0
		}
		win.ShowWindow(ui.code, win.SW_HIDE)
		win.ShowWindow(ui.allow, win.SW_HIDE)
		setText(ui.stop, "Stop sharing")
		setText(ui.heading, "Sharing your main display")
		setText(ui.info, "Connected to "+ui.mac.host+".\r\nClose this window or press Ctrl + Alt + F10 on this PC to stop sharing and control.")
		if mode(w) == control {
			setText(h, "Controlling this PC  ·  EMP Control")
			setText(ui.help, "Control is on. Your Mac can click and type on this PC.")
		} else {
			setText(h, "Watching this PC  ·  EMP Control")
			setText(ui.help, "Watch is on. Select Control on the Mac to click and type.")
		}
	case finished:
		err := <-ui.done
		ui.cancel()
		ui.cancel = nil
		if ui.closing {
			win.DestroyWindow(h)
			return 0
		}
		if errors.Is(err, errBusy) || errors.Is(err, errCode) || errors.Is(err, errOffline) {
			win.EnableWindow(ui.code, true)
			win.EnableWindow(ui.allow, true)
			setText(ui.help, err.Error())
			win.SetFocus(ui.code)
		} else {
			setText(h, "EMP Control")
			setText(ui.heading, "Screen sharing is off")
			setText(ui.info, err.Error())
			setText(ui.help, "The Mac can no longer see or control this PC.")
			win.ShowWindow(ui.code, win.SW_HIDE)
			win.ShowWindow(ui.allow, win.SW_HIDE)
			setText(ui.stop, "Close")
		}
	case win.WM_DISPLAYCHANGE:
		if ui.cancel != nil {
			ui.close(h)
		}
	case win.WM_HOTKEY, win.WM_CLOSE:
		ui.close(h)
	case win.WM_DESTROY:
		win.PostQuitMessage(0)
	default:
		return win.DefWindowProc(h, msg, w, l)
	}
	return 0
}

func (ui *window) show() error {
	inst := win.GetModuleHandle(nil)
	cls := win.WNDCLASSEX{
		HInstance: inst, LpszClassName: text("EMPControlWindow"),
		HCursor:       win.LoadCursor(0, win.MAKEINTRESOURCE(win.IDC_ARROW)),
		HbrBackground: win.COLOR_BTNFACE + 1, LpfnWndProc: windows.NewCallback(ui.proc),
	}
	problem := errors.New("EMP Control could not open a window on this desktop.")
	cls.CbSize = uint32(unsafe.Sizeof(cls))
	if win.RegisterClassEx(&cls) == 0 {
		return problem
	}
	dc := win.GetDC(0)
	dpi := win.GetDeviceCaps(dc, win.LOGPIXELSY)
	win.ReleaseDC(0, dc)
	px := func(x int32) int32 { return x * dpi / 96 }
	const style = win.WS_CAPTION | win.WS_SYSMENU | win.WS_MINIMIZEBOX
	rect := win.RECT{Right: px(510), Bottom: px(298)}
	win.AdjustWindowRect(&rect, style, false)
	sw, sh := primary()
	width, height := rect.Right-rect.Left, rect.Bottom-rect.Top
	ui.handle = win.CreateWindowEx(win.WS_EX_CONTROLPARENT, cls.LpszClassName, text("EMP Control"), style, (sw-width)/2, (sh-height)/2, width, height, 0, 0, inst, nil)
	if ui.handle == 0 {
		return problem
	}
	registered, _, _ := user32.NewProc("RegisterHotKey").Call(uintptr(ui.handle), 1, 0x4003, win.VK_F10)
	if registered == 0 {
		return errors.New("Ctrl + Alt + F10 is in use. Close other copies of EMP Control and free this shortcut to start sharing.")
	}
	defer user32.NewProc("UnregisterHotKey").Call(uintptr(ui.handle), 1)
	font := func(height, weight int32) win.HFONT {
		lf := win.LOGFONT{LfHeight: -px(height), LfWeight: weight}
		copy(lf.LfFaceName[:], syscall.StringToUTF16("Segoe UI"))
		return win.CreateFontIndirect(&lf)
	}
	body, title := font(15, 400), font(21, 600)
	defer win.DeleteObject(win.HGDIOBJ(body))
	defer win.DeleteObject(win.HGDIOBJ(title))
	makeControl := func(class, txt string, id uintptr, style, extended uint32, x, y, w, h int32, font win.HFONT) win.HWND {
		handle := win.CreateWindowEx(extended, text(class), text(txt), win.WS_CHILD|win.WS_VISIBLE|style, px(x), px(y), px(w), px(h), ui.handle, win.HMENU(id), inst, nil)
		win.SendMessage(handle, win.WM_SETFONT, uintptr(font), 1)
		return handle
	}
	ui.heading = makeControl("STATIC", "Allow control from your Mac?", 0, 0, 0, 24, 20, 462, 34, title)
	ui.info = makeControl("STATIC", ui.mac.host+" will see your main display and can use your mouse and keyboard for this session. Press Ctrl + Alt + F10 here to stop.", 0, 0, 0, 24, 62, 462, 84, body)
	ui.help = makeControl("STATIC", "Enter the six-digit code shown in EMP Screen on your Mac.", 0, 0, 0, 24, 154, 462, 62, body)
	ui.code = makeControl("EDIT", "", 103, win.WS_TABSTOP|win.ES_NUMBER|win.ES_CENTER, win.WS_EX_CLIENTEDGE, 24, 233, 120, 36, title)
	win.SendMessage(ui.code, win.EM_SETLIMITTEXT, 6, 0)
	ui.allow = makeControl("BUTTON", "Share and allow control", allowID, win.WS_TABSTOP, 0, 156, 232, 192, 38, body)
	ui.stop = makeControl("BUTTON", "Cancel", cancelID, win.WS_TABSTOP, 0, 360, 232, 126, 38, body)
	if ui.heading == 0 || ui.info == 0 || ui.help == 0 || ui.code == 0 || ui.allow == 0 || ui.stop == 0 {
		return problem
	}
	win.ShowWindow(ui.handle, win.SW_SHOW)
	win.UpdateWindow(ui.handle)
	win.SetFocus(ui.code)
	var m win.MSG
	for win.GetMessage(&m, 0, 0, 0) > 0 {
		if !win.IsDialogMessage(ui.handle, &m) {
			win.TranslateMessage(&m)
			win.DispatchMessage(&m)
		}
	}
	return nil
}

func main() {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if windows.GetCurrentProcessToken().IsElevated() {
		alert("Open EMP Control as your regular Windows user without administrator privileges.")
		return
	}
	user32.NewProc("SetProcessDPIAware").Call()
	mac, err := discover()
	if err != nil {
		alert(err.Error())
		return
	}
	ui := window{mac: mac, done: make(chan error, 1)}
	if err = ui.show(); err != nil {
		alert(err.Error())
	}
}
