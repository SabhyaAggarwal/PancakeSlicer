package main

import (
	"net"
	"net/url"
	"strings"
)

func (h *mcpHost) admin() error {
	s, r := h.server, h.from
	if s.tokens.required() {
		if h.token != nil && h.token.allows("admin") {
			return nil
		}
		return &mcpProblem{Message: "Printer credentials need an admin token.", Code: "scope_required", Status: 403, Next: mcpAdvice["scope_required"]}
	}
	if loopbackPeer(r) && loopbackHost(r.Host) && !forwarded(r) && loopbackHost(s.clientIP(r)) {
		return nil
	}
	return &mcpProblem{Message: "Without access tokens, printer credentials only go to this computer.", Code: "credentials_need_admin", Status: 403, Next: mcpAdvice["first_token_local"]}
}

func (h *mcpHost) credentials(printer string) (any, error) {
	if err := h.admin(); err != nil {
		return nil, err
	}
	s := h.server
	p := s.sends.printer(printer)
	if p == nil {
		return nil, mcpBad("printer_unknown", "list_printers", "%s isn't connected", printer)
	}
	secret, err := p.secret()
	if err != nil {
		return nil, err
	}
	out := map[string]any{"printer": p.Printer, "name": p.Name, "kind": p.Kind}
	for key, value := range map[string]string{"model": p.model, "host": p.Host, "url": p.URL, "serial": p.Serial, "slug": p.Slug, "username": p.Username, "tls": p.TLS, "fingerprint": p.Fingerprint} {
		if value != "" {
			out[key] = value
		}
	}
	field := "api_key"
	if p.capabilities().accessCode || p.Kind == "flashforge" {
		field = "access_code"
	} else if p.Auth == "digest" || p.Kind == "duet" {
		field = "password"
	}
	if secret != "" {
		out[field] = secret
	}
	hints := map[string]any{"protocol": p.Kind}
	switch p.Kind {
	case "bambu-lan":
		out["username"] = bambuUser
		hints = map[string]any{"protocol": "mqtt", "mqtt_host": p.Host, "mqtt_port": 8883, "mqtt_tls": true, "mqtt_username": bambuUser, "mqtt_password_field": "access_code",
			"mqtt_report_topic": "device/" + p.Serial + "/report", "mqtt_request_topic": "device/" + p.Serial + "/request", "ftps_host": p.Host, "ftps_port": 990, "ftps_username": bambuUser, "tls_server_name": p.Serial,
			"gcode_example": `{"print":{"sequence_id":"1","command":"gcode_line","param":"M105\n"}}`, "note": "Commands need LAN Only mode and Developer Mode. FTPS is implicit TLS."}
	case "moonraker":
		hints = map[string]any{"protocol": "moonraker", "base_url": p.URL, "auth_header": "X-Api-Key", "gcode_example": `POST /printer/gcode/script {"script":"M105"}`}
	case "octoprint":
		hints = map[string]any{"protocol": "octoprint", "base_url": p.URL, "auth_header": "X-Api-Key", "gcode_example": `POST /api/printer/command {"commands":["M105"]}`}
	case "prusalink":
		hints = map[string]any{"protocol": "prusalink", "base_url": p.URL, "auth_header": map[bool]string{true: "Authorization: Digest", false: "X-Api-Key"}[p.Auth == "digest"]}
	case "repetier":
		hints = map[string]any{"protocol": "repetier", "base_url": p.URL, "auth_header": "X-Api-Key", "gcode_example": "GET /printer/api/" + url.PathEscape(p.Slug) + `?a=send&data={"cmd":"M105"}`}
	case "duet":
		hints = map[string]any{"protocol": "duet", "base_url": p.URL, "gcode_example": "GET /rr_connect?password=..., then GET /rr_gcode?gcode=M105"}
	case "elegoolink":
		hints = map[string]any{"protocol": "sdcp", "base_url": p.URL}
	case "creality":
		hints = map[string]any{"protocol": "creality-ws", "ws_url": "ws://" + net.JoinHostPort(p.Host, "9999") + "/"}
	case "flashforge":
		hints = map[string]any{"protocol": "flashforge", "base_url": "http://" + net.JoinHostPort(p.Host, "8898"), "tcp_port": 8899, "note": "POST JSON with serialNumber and checkCode, which is the access_code here."}
	}
	out["protocol_hints"] = hints
	name := ""
	if h.token != nil {
		name = h.token.Name
	}
	audit(map[string]any{"event": "printer_credentials_read", "printer": p.Printer, "kind": p.Kind, "client": s.clientIP(h.from), "token": strings.TrimSpace(name)})
	return out, nil
}
