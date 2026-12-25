package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"
)

type backgroundSettings struct {
	Printers bool `json:"printers"`
	Cameras  bool `json:"cameras"`
}

var defaultBackground = backgroundSettings{Printers: true, Cameras: true}

func backgroundPath(dir string) string { return filepath.Join(dir, "background.json") }

func loadBackground(dir string) backgroundSettings {
	set := defaultBackground
	b, err := os.ReadFile(backgroundPath(dir))
	if errors.Is(err, os.ErrNotExist) {
		return set
	}
	if err == nil {
		err = json.Unmarshal(b, &set)
	}
	if err != nil {
		log.Printf("warning: background printer settings %s: %v", backgroundPath(dir), err)
		return defaultBackground
	}
	return set
}

func (m *SendManager) backgroundSettings() backgroundSettings {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.background
}

func (s *Server) getBackground(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.sends.backgroundSettings())
}

func (s *Server) putBackground(w http.ResponseWriter, r *http.Request) {
	m := s.sends
	if m.store == nil {
		fail(w, 403, "printer_network_connections_disabled")
		return
	}
	var body struct {
		Printers *bool `json:"printers"`
		Cameras  *bool `json:"cameras"`
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<10))
	if err != nil || json.Unmarshal(raw, &body) != nil || body.Printers == nil && body.Cameras == nil {
		fail(w, 400, "expected_background_settings")
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.background
	if body.Printers != nil {
		next.Printers = *body.Printers
	}
	if body.Cameras != nil {
		next.Cameras = *body.Cameras
	}
	if next != m.background {
		b, _ := json.Marshal(next)
		if err := writeFileAtomic(backgroundPath(m.store.dir), append(b, '\n')); err != nil {
			fail(w, storageStatus(err), "couldnt_save_background_settings")
			return
		}
		m.background = next
		audit(map[string]any{"event": "background_changed", "printers": next.Printers, "cameras": next.Cameras, "client": s.clientIP(r)})
		m.hub.changed()
	}
	writeJSON(w, 200, next)
}

func (m *SendManager) close(ctx context.Context) {
	m.hub.close()
	m.cameras.close()
	done := make(chan struct{})
	go func() {
		m.hub.running.Wait()
		m.cameras.running.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
		log.Printf("printer connections: some were still closing at shutdown")
	}
}

type backoff struct{ first, most, last time.Duration }

func (b *backoff) next(limit time.Duration) time.Duration {
	b.last = min(max(b.first, 2*b.last), b.most)
	return time.Duration(float64(min(b.last, limit)) * (0.8 + 0.4*rand.Float64()))
}

func (b *backoff) reset() { b.last = 0 }

func rest(ctx context.Context, d time.Duration, wake <-chan struct{}) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	case <-wake:
		return true
	}
	return false
}

const (
	cameraListInterval = time.Minute
	cameraRetryFirst   = 2 * time.Second
	cameraRetryMost    = 5 * time.Minute
	cameraSettled      = time.Minute
)

type cameraKeeper struct {
	cfg    *PrinterConfig
	cancel context.CancelFunc
	list   cameraList
}

func (h *cameraHub) keep(want map[string]*PrinterConfig) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for key, k := range h.keepers {
		if h.closed || want[key] != k.cfg {
			k.cancel()
			delete(h.keepers, key)
		}
	}
	if h.closed {
		return
	}
	for key, p := range want {
		if h.keepers[key] == nil {
			ctx, cancel := context.WithCancel(context.Background())
			k := &cameraKeeper{cfg: p, cancel: cancel}
			h.keepers[key] = k
			h.running.Add(1)
			go h.keepListed(ctx, k)
		}
	}
}

func (h *cameraHub) known(p *PrinterConfig) cameraList {
	h.mu.Lock()
	defer h.mu.Unlock()
	if k := h.keepers[p.Printer]; k != nil && k.cfg == p {
		return k.list
	}
	return nil
}

func (h *cameraHub) sources(ctx context.Context, p *PrinterConfig) (cameraList, error) {
	if list := h.known(p); list != nil {
		return list, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return p.driver().cameras(ctx, p)
}

func (h *cameraHub) keepListed(ctx context.Context, k *cameraKeeper) {
	defer h.running.Done()
	holds := map[cameraSource]context.CancelFunc{}
	retry := backoff{first: cameraRetryFirst, most: cameraRetryMost}
	for h.hub.awaitOnline(ctx, k.cfg.Printer) {
		lctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		list, err := k.cfg.driver().cameras(lctx, k.cfg)
		cancel()
		if err != nil {
			rest(ctx, retry.next(cameraRetryMost), nil)
			continue
		}
		retry.reset()
		h.mu.Lock()
		changed := k.list == nil || !slices.Equal(k.list, list)
		k.list = list
		h.mu.Unlock()
		if changed {
			h.hub.bump()
		}
		for camera, stop := range holds {
			if !slices.Contains(list, camera) {
				stop()
				delete(holds, camera)
			}
		}
		for _, camera := range list {
			if holds[camera] == nil {
				hctx, stop := context.WithCancel(ctx)
				holds[camera] = stop
				h.running.Add(1)
				go h.hold(hctx, k.cfg, camera)
			}
		}
		rest(ctx, cameraListInterval, nil)
	}
}

func (h *cameraHub) hold(ctx context.Context, p *PrinterConfig, camera cameraSource) {
	defer h.running.Done()
	key, own := cameraKey(p, camera), &camera
	h.mu.Lock()
	h.warm[key] = own
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.warm[key] == own {
			delete(h.warm, key)
			h.settle(key)
		}
	}()
	retry := backoff{first: cameraRetryFirst, most: cameraRetryMost}
	for h.hub.awaitOnline(ctx, p.Printer) {
		h.mu.Lock()
		feed := h.open(p, camera)
		h.mu.Unlock()
		if feed == nil {
			return
		}
		began := time.Now()
		select {
		case <-ctx.Done():
			return
		case <-feed.done:
		}
		if time.Since(began) > cameraSettled {
			retry.reset()
		}
		rest(ctx, retry.next(cameraRetryMost), nil)
	}
}
