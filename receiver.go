package main

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const avType = "urn:schemas-upnp-org:service:AVTransport:1"

var lanClient = &http.Client{Timeout: 4 * time.Second, Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type Receiver struct {
	IP       string `json:"ip"`
	Name     string `json:"name"`
	Location string `json:"location"`
}
type description struct {
	Base   string `xml:"URLBase"`
	Device struct {
		Manufacturer string `xml:"manufacturer"`
		Name         string `xml:"friendlyName"`
		Services     []struct {
			Type    string `xml:"serviceType"`
			Control string `xml:"controlURL"`
		} `xml:"serviceList>service"`
	} `xml:"device"`
}

func privateIPv4(s string) bool {
	ip := net.ParseIP(s)
	return ip.To4() != nil && (ip.IsPrivate() || ip.IsLinkLocalUnicast())
}
func sameDevice(raw, ip string) (*url.URL, error) {
	u, e := url.Parse(raw)
	if e != nil || u.Scheme != "http" || u.User != nil || u.Hostname() != ip || !privateIPv4(ip) {
		return nil, errors.New(tr("Nieprawidłowy adres usługi amplitunera.", "Invalid receiver service address."))
	}
	return u, nil
}
func readDescription(r Receiver) (Receiver, string, error) {
	u, e := sameDevice(r.Location, r.IP)
	if e != nil {
		return r, "", e
	}
	resp, e := lanClient.Get(u.String())
	if e != nil {
		return r, "", e
	}
	defer resp.Body.Close()
	var d description
	if resp.StatusCode != 200 || xml.NewDecoder(io.LimitReader(resp.Body, 512<<10)).Decode(&d) != nil {
		return r, "", errors.New(tr("Nie można odczytać opisu DLNA.", "Cannot read the DLNA description."))
	}
	if !strings.Contains(strings.ToLower(d.Device.Manufacturer), "yamaha") {
		return r, "", errors.New(tr("Wybrane urządzenie nie jest amplitunerem Yamaha.", "The selected device is not a Yamaha receiver."))
	}
	if d.Base != "" {
		u, e = sameDevice(d.Base, r.IP)
		if e != nil {
			return r, "", e
		}
	}
	for _, s := range d.Device.Services {
		if s.Type == avType {
			target, e := u.Parse(s.Control)
			if e != nil {
				return r, "", e
			}
			_, e = sameDevice(target.String(), r.IP)
			if e != nil {
				return r, "", e
			}
			r.Name = d.Device.Name
			return r, target.String(), nil
		}
	}
	return r, "", errors.New(tr("Urządzenie nie udostępnia AVTransport.", "The device does not offer AVTransport."))
}

// Search from each LAN interface so a VPN or a second adapter does not hide the renderer.
func discover() []Receiver {
	interfaces, _ := net.Interfaces()
	ch := make(chan Receiver, 32)
	count := 0
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagMulticast == 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			ip, _, _ := net.ParseCIDR(addr.String())
			if !privateIPv4(ip.String()) {
				continue
			}
			count++
			go func(ip net.IP) {
				defer func() { ch <- Receiver{} }()
				c, e := net.ListenUDP("udp4", &net.UDPAddr{IP: ip})
				if e != nil {
					return
				}
				defer c.Close()
				dst := &net.UDPAddr{IP: net.IPv4(239, 255, 255, 250), Port: 1900}
				packet := "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n"
				c.WriteToUDP([]byte(packet), dst)
				c.SetReadDeadline(time.Now().Add(1800 * time.Millisecond))
				buf := make([]byte, 8192)
				for {
					n, from, e := c.ReadFromUDP(buf)
					if e != nil {
						return
					}
					for _, line := range strings.Split(string(buf[:n]), "\n") {
						key, value, ok := strings.Cut(line, ":")
						if ok && strings.EqualFold(strings.TrimSpace(key), "location") {
							r := Receiver{IP: from.IP.String(), Location: strings.TrimSpace(value)}
							if _, e := sameDevice(r.Location, r.IP); e == nil {
								ch <- r
							}
							break
						}
					}
				}
			}(ip)
		}
	}
	candidates := map[string]Receiver{}
	for count > 0 {
		r := <-ch
		if r.IP == "" {
			count--
		} else {
			candidates[r.Location] = r
		}
	}
	out := []Receiver{}
	for _, r := range candidates {
		if r, _, e := readDescription(r); e == nil {
			out = append(out, r)
		}
	}
	return out
}
func wake(ip string) error {
	if !privateIPv4(ip) {
		return errors.New(tr("Wybierz amplituner w sieci domowej.", "Choose a receiver on the home network."))
	}
	resp, e := lanClient.Get("http://" + ip + "/YamahaExtendedControl/v1/main/setPower?power=on")
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	return checkYamaha(resp)
}
func escaped(s string) string { var b bytes.Buffer; xml.EscapeText(&b, []byte(s)); return b.String() }
func soap(endpoint, action, args string) error {
	body := `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:` + action + ` xmlns:u="` + avType + `"><InstanceID>0</InstanceID>` + args + `</u:` + action + `></s:Body></s:Envelope>`
	req, e := http.NewRequestWithContext(context.Background(), "POST", endpoint, strings.NewReader(body))
	if e != nil {
		return e
	}
	req.Header.Set("Content-Type", `text/xml; charset="utf-8"`)
	req.Header.Set("SOAPAction", `"`+avType+"#"+action+`"`)
	res, e := lanClient.Do(req)
	if e != nil {
		return e
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		var fault struct {
			Message string `xml:"Body>Fault>detail>UPnPError>errorDescription"`
		}
		xml.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&fault)
		return fmt.Errorf("DLNA %s: HTTP %d %s", action, res.StatusCode, fault.Message)
	}
	return nil
}
func play(endpoint, media string, live bool) error {
	profile := "DLNA.ORG_PN=MP3;DLNA.ORG_OP=01;DLNA.ORG_CI=0"
	if live {
		profile = "DLNA.ORG_PN=MP3;DLNA.ORG_OP=00;DLNA.ORG_CI=1"
	}
	meta := `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="1" parentID="0" restricted="1"><dc:title>Salon</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class><res protocolInfo="http-get:*:audio/mpeg:` + profile + `">` + escaped(media) + `</res></item></DIDL-Lite>`
	e := soap(endpoint, "SetAVTransportURI", "<CurrentURI>"+escaped(media)+"</CurrentURI><CurrentURIMetaData>"+escaped(meta)+"</CurrentURIMetaData>")
	if e != nil {
		return e
	}
	return soap(endpoint, "Play", "<Speed>1</Speed>")
}
