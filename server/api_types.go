package main

import (
	"encoding/json"

	"github.com/OrcaSlicer/OrcaSlicer/server/resolve"
)

type gcodeBlock struct {
	Lines []string `json:"lines"`
	Total int      `json:"total" doc:"Lines in the whole file"`
}

type workspaceView struct {
	Project string                  `json:"project" doc:"Empty when no project is open"`
	Record  *projectFile            `json:"record,omitempty"`
	Drafts  []resumedDraft          `json:"drafts,omitempty"`
	Tab     string                  `json:"tab,omitempty"`
	Camera  json.RawMessage         `json:"camera,omitempty"`
	Slices  map[string]resumedSlice `json:"slices,omitempty"`
}

type updateView struct {
	Release *release `json:"release"`
}

type fontList struct {
	Fonts []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"fonts"`
}

type connectionList struct {
	Enabled     bool              `json:"enabled"`
	Kinds       map[string]string `json:"kinds" doc:"Connection kinds this server supports, with their names"`
	Network     string            `json:"network,omitempty"`
	Connections []ConnectionView  `json:"connections"`
}

type discoveryView struct {
	Printers []DiscoveredPrinter `json:"printers"`
	Notes    []string            `json:"notes"`
}

type connectionSave struct {
	Kind       string  `json:"kind" doc:"bambu-lan, moonraker, octoprint, prusalink, duet, repetier, flashforge, creality, elegoolink or bambu-connect"`
	Name       string  `json:"name"`
	Host       string  `json:"host,omitempty" doc:"Address for bambu-lan, flashforge and creality"`
	URL        string  `json:"url,omitempty" doc:"Address for every other kind, such as http://192.168.1.20:7125"`
	Serial     string  `json:"serial,omitempty" doc:"bambu-lan and flashforge"`
	AccessCode string  `json:"access_code,omitempty" doc:"bambu-lan and flashforge"`
	Key        string  `json:"key,omitempty" doc:"API key or password for the other kinds"`
	ClearKey   bool    `json:"clear_key,omitempty" doc:"Forget the saved key"`
	Auth       string  `json:"auth,omitempty" doc:"digest for a PrusaLink username and password"`
	Username   string  `json:"username,omitempty"`
	Slug       string  `json:"slug,omitempty" doc:"Printer slug on Repetier Server"`
	Model      string  `json:"model,omitempty"`
	WebUI      *string `json:"web_ui,omitempty" doc:"Address of the printer's own web page"`
	Printer    string  `json:"printer,omitempty" doc:"Only for the test: use this printer's saved secret when none is given"`
}

type legacyConnection struct {
	Name   string            `json:"name"`
	Config map[string]string `json:"config" doc:"The profile's print_host, host_type, printhost_apikey and related settings"`
}

type macroResult struct {
	Running bool `json:"running" doc:"The macro was still running when the reply was sent"`
}

type cameraView struct {
	Cameras cameraList `json:"cameras"`
}

type cfsView struct {
	Slots []crealityCFSSlot `json:"slots"`
}

type trayView struct {
	Trays []AMSTray `json:"trays"`
}

type slotList struct {
	Printers map[string]printerSlots `json:"printers"`
}

type writeRequest struct {
	OperationID      string `json:"operationId" doc:"Any unique string. Repeat it to retry safely"`
	ExpectedRevision uint64 `json:"expectedRevision" doc:"The revision you last read"`
}

type writeReceipt struct {
	Revision    uint64 `json:"revision"`
	OperationID string `json:"operationId"`
}

type projectListing struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Objects   int     `json:"objects"`
	SavedAt   float64 `json:"savedAt"`
	Revision  uint64  `json:"revision"`
	FolderID  *string `json:"folderId"`
	Thumbnail *string `json:"thumbnail"`
}

type projectFile struct {
	Meta projectListing  `json:"meta"`
	Doc  json.RawMessage `json:"doc"`
}

type projectSave struct {
	writeRequest
	Record      projectFile `json:"record"`
	RetireDraft *draftRef   `json:"retireDraft,omitempty"`
}

type projectSaved struct {
	writeReceipt
	Project projectListing `json:"project"`
}

type projectRename struct {
	writeRequest
	Name string `json:"name"`
}

type projectCopy struct {
	writeRequest
	Name  string `json:"name"`
	NewID string `json:"newId"`
}

type draftSave struct {
	OperationID string          `json:"operationId"`
	Sequence    uint64          `json:"sequence"`
	Document    json.RawMessage `json:"document"`
	Metadata    json.RawMessage `json:"metadata,omitempty"`
	Supersedes  []draftRef      `json:"supersedes,omitempty"`
}

type draftReceipt struct {
	Sequence    uint64 `json:"sequence"`
	OperationID string `json:"operationId"`
}

type digestList struct {
	SHA256 []string `json:"sha256"`
}

type missingList struct {
	Missing []string `json:"missing"`
}

type assetReceipt struct {
	Key    string `json:"key"`
	SHA256 string `json:"sha256"`
}

type valueSave struct {
	writeRequest
	Document json.RawMessage `json:"document"`
}

type workspaceViewSave struct {
	Project string                 `json:"project" doc:"Project to resume, or empty for none"`
	Tab     string                 `json:"tab,omitempty" doc:"prepare, preview, device or library"`
	Camera  json.RawMessage        `json:"camera,omitempty"`
	Plates  map[string]resumePlate `json:"plates,omitempty"`
}

type leaseView struct {
	Held      bool         `json:"held"`
	Mine      bool         `json:"mine"`
	TTL       int64        `json:"ttlMs"`
	Heartbeat int64        `json:"heartbeatMs"`
	Holder    *leaseHolder `json:"holder,omitempty"`
}

type folderList struct {
	Revision uint64            `json:"revision"`
	Folders  []workspaceFolder `json:"folders"`
}

type folderCreate struct {
	writeRequest
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	ParentID *string `json:"parentId"`
}

type folderUpdate struct {
	writeRequest
	Name     *string `json:"name,omitempty"`
	ParentID *string `json:"parentId,omitempty"`
}

type folderMove struct {
	writeRequest
	FolderID   *string  `json:"folderId"`
	ProjectIDs []string `json:"projectIds"`
}

type libraryDocumentShape struct {
	Schema       int                   `json:"schema"`
	Revision     uint64                `json:"revision"`
	Printers     []resolve.Printer     `json:"printers"`
	Filaments    []resolve.Filament    `json:"filaments"`
	Processes    []resolve.Process     `json:"processes"`
	Calibrations []resolve.Calibration `json:"calibrations"`
}

type libraryView struct {
	Document    libraryDocumentShape        `json:"document"`
	Problems    map[string]*resolve.Problem `json:"problems"`
	Notices     []*resolve.Problem          `json:"notices"`
	Revision    uint64                      `json:"revision,omitempty"`
	OperationID string                      `json:"operationId,omitempty"`
}

type librarySave struct {
	writeRequest
	Document libraryDocumentShape `json:"document"`
}

type libraryExport struct {
	Kind      string           `json:"kind" doc:"preset, current, printer, filament, process, printer_bundle or filament_bundle"`
	IDs       []string         `json:"ids,omitempty"`
	Targets   []exportTarget   `json:"targets,omitempty"`
	Printer   string           `json:"printer,omitempty"`
	Selection *resolve.Request `json:"selection,omitempty"`
	Type      string           `json:"type,omitempty"`
	Slot      int              `json:"slot,omitempty"`
}
