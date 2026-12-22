package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
)

type crealityPrinterHistoryJob struct {
	ID        string `json:"id"`
	Filename  string `json:"filename"`
	StartedAt string `json:"started_at,omitempty"`
	DurationS int64  `json:"duration_s,omitempty"`
	SizeBytes int64  `json:"size_bytes,omitempty"`
}

type crealityPrinterHistoryRecord struct {
	ID        json.RawMessage `json:"id"`
	Filename  string          `json:"filename"`
	Name      string          `json:"name"`
	StartTime json.RawMessage `json:"starttime"`
	UsageTime json.RawMessage `json:"usagetime"`
	Size      json.RawMessage `json:"size"`
}

func crealityHistoryValue(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var value string
	if raw[0] == '"' && json.Unmarshal(raw, &value) == nil {
		return strings.TrimSpace(value)
	}
	return strings.TrimSpace(string(raw))
}

func crealityHistoryInteger(raw json.RawMessage) int64 {
	value := crealityHistoryValue(raw)
	if value == "" {
		return 0
	}
	if n, err := strconv.ParseInt(value, 10, 64); err == nil {
		return n
	}
	if n, err := strconv.ParseFloat(value, 64); err == nil {
		return int64(n)
	}
	return 0
}

func crealityHistoryStartedAt(raw json.RawMessage) string {
	value := crealityHistoryValue(raw)
	if value == "" {
		return ""
	}
	if n, err := strconv.ParseFloat(value, 64); err == nil && n > 0 {
		if n > 1e12 {
			n /= 1000
		}
		return time.UnixMilli(int64(n * 1000)).UTC().Format(time.RFC3339)
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05"} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC().Format(time.RFC3339)
		}
	}
	return ""
}

func normalizeCrealityPrinterHistory(records []crealityPrinterHistoryRecord) []crealityPrinterHistoryJob {
	if len(records) > 200 {
		records = records[:200]
	}
	jobs := make([]crealityPrinterHistoryJob, 0, len(records))
	for i, record := range records {
		filename := strings.TrimSpace(record.Filename)
		if filename == "" {
			filename = strings.TrimSpace(record.Name)
		}
		if filename == "" {
			continue
		}
		id := crealityHistoryValue(record.ID)
		if id == "" {
			id = strconv.Itoa(i)
		}
		jobs = append(jobs, crealityPrinterHistoryJob{
			ID: id, Filename: path.Base(filename), StartedAt: crealityHistoryStartedAt(record.StartTime),
			DurationS: crealityHistoryInteger(record.UsageTime), SizeBytes: crealityHistoryInteger(record.Size),
		})
	}
	return jobs
}

func readCrealityPrinterHistory(ctx context.Context, p *PrinterConfig) ([]crealityPrinterHistoryJob, error) {
	ws, err := dialCrealityWS(ctx, p)
	if err != nil {
		return nil, err
	}
	defer ws.close()
	if err := ws.sendJSON(map[string]any{"method": "get", "params": map[string]int{"reqHistory": 1}}); err != nil {
		return nil, err
	}
	for {
		raw, err := ws.readMessage()
		if err != nil {
			return nil, fmt.Errorf("Couldn't read print history from the printer: %w", err)
		}
		var report struct {
			History json.RawMessage `json:"historyList"`
		}
		if json.Unmarshal(raw, &report) != nil || len(report.History) == 0 {
			continue
		}
		var records []crealityPrinterHistoryRecord
		if err := json.Unmarshal(report.History, &records); err != nil {
			return nil, errors.New("The printer returned print history in an unexpected format.")
		}
		return normalizeCrealityPrinterHistory(records), nil
	}
}

func (s *Server) crealityPrinterHistory(w http.ResponseWriter, r *http.Request) {
	p := s.sends.printer(r.PathValue("printer"))
	if p == nil || p.Kind != "creality" {
		fail(w, 404, "printer_doesnt_have_network")
		return
	}
	if ok, retry := s.sends.allowBurst("printer-history "+s.clientIP(r), 10, sendRate); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(min(retry, 86400)))
		fail(w, 429, "slow_down_too_many")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	history, err := readCrealityPrinterHistory(ctx, p)
	if err != nil {
		fail(w, 502, "printer_store_upstream", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"history": history})
}
