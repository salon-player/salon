package main

import (
	"strings"
	"sync"

	"github.com/godbus/dbus/v5"
)

// The freedesktop notification service, used by GNOME, KDE Plasma, Xfce,
// Cinnamon, notification daemons such as dunst and mako, and others.
const (
	notifyName = "org.freedesktop.Notifications"
	notifyPath = "/org/freedesktop/Notifications"
)

var desktop struct {
	mu   sync.Mutex
	conn *dbus.Conn
	last uint32
	act  func(string)
}

func connectDesktop() (*dbus.Conn, error) {
	if desktop.conn != nil {
		return desktop.conn, nil
	}
	conn, e := dbus.ConnectSessionBus()
	if e != nil {
		return nil, e
	}
	if e := conn.AddMatchSignal(dbus.WithMatchInterface(notifyName), dbus.WithMatchMember("ActionInvoked")); e != nil {
		conn.Close()
		return nil, e
	}
	signals := make(chan *dbus.Signal, 8)
	conn.Signal(signals)
	go func() {
		for s := range signals {
			if len(s.Body) != 2 {
				continue
			}
			id, _ := s.Body[0].(uint32)
			key, _ := s.Body[1].(string)
			desktop.mu.Lock()
			ours, act := id == desktop.last && id != 0, desktop.act
			desktop.mu.Unlock()
			if !ours || act == nil {
				continue
			}
			switch key {
			case "next":
				act("next")
			case "default":
				act("show")
			}
		}
	}()
	desktop.conn = conn
	return conn, nil
}

// Notification bodies may contain simple markup, so titles such as
// "Bach & Busoni" are escaped.
var markup = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

func showNotice(n notice, act func(string)) error {
	desktop.mu.Lock()
	defer desktop.mu.Unlock()
	conn, e := connectDesktop()
	if e != nil {
		return errNoNotifications
	}
	desktop.act = act
	body := markup.Replace(n.Channel)
	actions := []string{"default", tr("Pokaż Salon", "Show Salon")}
	if n.Next != "" {
		if body != "" {
			body += "\n"
		}
		body += tr("Następnie: ", "Up next: ") + markup.Replace(n.Next)
		actions = append(actions, "next", tr("Następny utwór", "Next piece"))
	}
	// Transient: a "now playing" message does not need to stay in the history.
	hints := map[string]dbus.Variant{
		"suppress-sound": dbus.MakeVariant(true),
		"transient":      dbus.MakeVariant(true),
	}
	if n.Picture != "" {
		hints["image-path"] = dbus.MakeVariant(fileURL(n.Picture))
	}
	var id uint32
	call := conn.Object(notifyName, notifyPath).Call(notifyName+".Notify", 0,
		"Salon", desktop.last, n.Icon, n.Title, body, actions, hints, int32(-1))
	if call.Err != nil || call.Store(&id) != nil {
		// The service may have restarted; connect again next time.
		conn.Close()
		desktop.conn = nil
		return errNoNotifications
	}
	desktop.last = id
	return nil
}
