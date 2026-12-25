package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"time"
)

type EngineBuild struct {
	Manifest    []byte
	Binary      string
	Resources   string
	Qualified   bool
	Unqualified string
	Outputs     map[string]bool
	Stamp       engineStamp
	Options     []byte
}

type engineStamp struct {
	Manifest  string `json:"manifest"`
	Tool      string `json:"tool"`
	Resources string `json:"resources"`
}

type engineRecord struct {
	engineStamp
	Options []byte `json:"options"`
}

func engineRecordPath(c Config) string { return filepath.Join(c.DataDir, "engine-check.json") }

func stampEngine(c Config, manifest []byte) (engineStamp, error) {
	sum := sha256.Sum256(manifest)
	stamp := engineStamp{Manifest: hex.EncodeToString(sum[:])}
	mark := func(st fs.FileInfo) string { return fmt.Sprintf("%d %d", st.Size(), st.ModTime().UnixNano()) }
	tool, err := os.Stat(c.Tool)
	if err != nil {
		return stamp, err
	}
	stamp.Tool = c.Tool + " " + mark(tool)
	h := sha256.New()
	fmt.Fprintf(h, "%s\n", c.Resources)
	err = filepath.WalkDir(c.Resources, func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		st, err := d.Info()
		if err == nil {
			fmt.Fprintf(h, "%s\x00%s\n", name, mark(st))
		}
		return err
	})
	stamp.Resources = hex.EncodeToString(h.Sum(nil))
	return stamp, err
}

func rememberedEngine(c Config, stamp engineStamp) (engineRecord, bool) {
	var record engineRecord
	b, err := os.ReadFile(engineRecordPath(c))
	return record, err == nil && json.Unmarshal(b, &record) == nil && record.engineStamp == stamp && len(record.Options) > 0
}

func rememberEngine(c Config, options []byte) {
	if c.Engine.Stamp.Resources == "" {
		return
	}
	b, err := json.Marshal(engineRecord{c.Engine.Stamp, options})
	if err == nil {
		err = durableWrite(engineRecordPath(c), b)
	}
	if err != nil {
		log.Printf("engine check not remembered: %v", err)
	}
}

func recheckEngine(c Config, health *engineHealth) {
	if c.Engine.Options == nil {
		return
	}
	time.Sleep(time.Minute)
	if err := compareEngine(c, 1); err != nil {
		os.Remove(engineRecordPath(c))
		log.Printf("engine check: %v", err)
		health.degrade(err.Error())
	}
}

func checkEngineBuild(c *Config) error {
	if c.SurfaceManifest == "" {
		return fmt.Errorf("no engine build manifest: start the service with -surface-manifest (ORCA_WEB_SURFACE_MANIFEST) naming the manifest shipped with engine %s", c.Tool)
	}
	raw, err := os.ReadFile(c.SurfaceManifest)
	if err != nil {
		return fmt.Errorf("engine build manifest unreadable: %w", err)
	}
	manifest, err := engineManifest(*c, raw)
	if err != nil {
		return err
	}
	c.Engine = EngineBuild{Manifest: raw, Binary: manifest.Binary, Resources: manifest.Resources}
	if stamp, err := stampEngine(*c, raw); err == nil {
		c.Engine.Stamp = stamp
		if record, ok := rememberedEngine(*c, stamp); ok {
			c.Engine.Options = record.Options
		}
	}
	if c.Engine.Options == nil {
		if err := compareEngine(*c, min(8, runtime.GOMAXPROCS(0))); err != nil {
			return err
		}
	}
	c.Engine.Outputs, c.Engine.Unqualified = qualifyEngine(c.ArtifactQualification, raw, manifest.Binary, manifest.Resources)
	c.Engine.Qualified = c.Engine.Unqualified == ""
	return nil
}

type engineIdentity struct {
	Source    string `json:"source_sha"`
	Binary    string `json:"binary_sha256"`
	Resources string `json:"resources_sha256"`
}

func engineManifest(c Config, raw []byte) (engineIdentity, error) {
	var manifest engineIdentity
	if err := json.Unmarshal(raw, &manifest); err != nil || manifest.Binary == "" || manifest.Resources == "" {
		return manifest, fmt.Errorf("engine build manifest %s has no binary_sha256 and resources_sha256", c.SurfaceManifest)
	}
	return manifest, nil
}

func compareEngine(c Config, workers int) error {
	manifest, err := engineManifest(c, c.Engine.Manifest)
	if err != nil {
		return err
	}
	var resources string
	var resourcesErr error
	hashed := make(chan struct{})
	go func() {
		defer close(hashed)
		resources, resourcesErr = bundleResourceHash(c.Resources, workers)
	}()
	binary, err := bundleFileHash(c.Tool)
	<-hashed
	if err != nil {
		return fmt.Errorf("engine %s unreadable: %w", c.Tool, err)
	}
	if resourcesErr != nil {
		return fmt.Errorf("engine resources %s unreadable: %w", c.Resources, resourcesErr)
	}
	if binary != manifest.Binary {
		return fmt.Errorf("engine %s is not the engine this service was built with (sha256 %s, manifest %s names %s for engine %s); install the engine from the same release as the service", c.Tool, binary, c.SurfaceManifest, manifest.Binary, manifest.Source)
	}
	if resources != manifest.Resources {
		return fmt.Errorf("engine resources %s are not the ones this service was built with (sha256 %s, manifest %s names %s for engine %s); install the resources from the same release as the service", c.Resources, resources, c.SurfaceManifest, manifest.Resources, manifest.Source)
	}
	return nil
}

func qualifyEngine(path string, raw []byte, binary, resources string) (map[string]bool, string) {
	var manifest struct {
		Schema          int               `json:"schema"`
		PublicationMain string            `json:"publication_main_sha"`
		Platform        *artifactPlatform `json:"platform"`
		Source          string            `json:"source_sha"`
		PrintQualified  bool              `json:"print_qualified"`
	}
	var proof struct {
		Ready           bool              `json:"ready"`
		PublicationMain string            `json:"publication_main_sha"`
		Platform        *artifactPlatform `json:"platform"`
		Source          string            `json:"source_sha"`
		Binary          string            `json:"binary_sha256"`
		Resources       string            `json:"resources_sha256"`
		Manifest        string            `json:"manifest_sha256"`
	}
	json.Unmarshal(raw, &manifest)
	if path == "" {
		return nil, "no qualification record: start the service with -artifact-qualification (ORCA_WEB_ARTIFACT_QUALIFICATION) naming the engine's artifact-qualification.ready"
	}
	proofRaw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Sprintf("qualification record %s unreadable: %v", path, err)
	}
	if err := json.Unmarshal(proofRaw, &proof); err != nil {
		return nil, fmt.Sprintf("qualification record %s is not JSON: %v", path, err)
	}
	manifestHash := sha256.Sum256(raw)
	running := runningPlatform()
	switch {
	case !proof.Ready:
		return nil, fmt.Sprintf("qualification record %s is not ready", path)
	case proof.Binary != binary:
		return nil, fmt.Sprintf("qualification record %s is for engine sha256 %s, not this engine's %s", path, proof.Binary, binary)
	case proof.Resources != resources:
		return nil, fmt.Sprintf("qualification record %s is for resources sha256 %s, not this engine's %s", path, proof.Resources, resources)
	case proof.Manifest != hex.EncodeToString(manifestHash[:]):
		return nil, fmt.Sprintf("qualification record %s is for manifest sha256 %s, not this engine's %s", path, proof.Manifest, hex.EncodeToString(manifestHash[:]))
	case manifest.Source == "" || proof.Source != manifest.Source:
		return nil, fmt.Sprintf("qualification record %s names engine source %q, the manifest %q", path, proof.Source, manifest.Source)
	case !manifest.PrintQualified:
		return nil, "the engine's manifest says it is not print-qualified"
	case manifest.Schema >= 3 && (manifest.Platform == nil || *manifest.Platform != running || proof.Platform == nil || *proof.Platform != *manifest.Platform):
		return nil, fmt.Sprintf("the engine was qualified on %v, not on this %s/%s", manifest.Platform, running.OS, running.Arch)
	case manifest.Schema >= 3 && (manifest.PublicationMain == "" || proof.PublicationMain != manifest.PublicationMain):
		return nil, fmt.Sprintf("qualification record %s names publication %q, the manifest %q", path, proof.PublicationMain, manifest.PublicationMain)
	}
	outputs, failed := nativeOutputHashes(raw)
	if failed > 0 {
		return nil, "a reference output is missing, failed its audit or has clearance hits"
	}
	return outputs, ""
}

func checkMethodModes(options *cachedResponse) error {
	var dict map[string]struct {
		Values []string `json:"enum_values"`
	}
	if err := json.Unmarshal(options.plain, &dict); err != nil {
		return err
	}
	for _, rule := range methodTable.Methods {
		key := map[string]string{"mode": "nonplanar_mode", "wave": "nonplanar_wave"}[rule.Target]
		if key != "" && rule.Disabled == "" && !slices.Contains(dict[key].Values, rule.ID) {
			return fmt.Errorf("the engine's %s has no %q, which this build's method table offers", key, rule.ID)
		}
	}
	return nil
}

var engineEnvKeys = []string{"PATH", "HOME", "USER", "LD_LIBRARY_PATH", "LANG",
	"SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "PATHEXT", "USERNAME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA"}

func engineEnv(tmp string) []string {
	env := []string{"TMPDIR=" + tmp, "TMP=" + tmp, "TEMP=" + tmp}
	for _, key := range engineEnvKeys {
		if v, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+v)
		}
	}
	return env
}
