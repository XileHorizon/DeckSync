package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"github.com/google/uuid"
)

// ── Device model → deviceType lookup ─────────────────────────────────────────

var modelToType = map[string]int{
	// Stream Deck (type 0)
	"20GAB9901":              0, // MK.1 original
	"20GBA9901":              0, // MK.2
	"JOSTICK":                0, // MK.2 variant
	"20GAA9901":              0, // MK.1 alt
	"20GAA9902":              0, // MK.1 alt 2
	// Stream Deck Mini (type 1)
	"20GAI9901":              1, // Mini
	"20GAI9902":              1, // Mini (2022)
	// Stream Deck XL (type 2)
	"20GAT9901":              2, // XL
	"20GAP9901":              2, // XL (2022)
	// Stream Deck Mobile (type 3)
	"VSD2/WiFi":              3,
	"VSD2":                   3,
	// Corsair G-Keys (type 4)
	"Corsair G6 Keyboard":    4,
	"Corsair G-Keys":         4,
	// Stream Deck Pedal (type 5)
	"20GNE9901":              5, // Pedal
	// Corsair Voyager (type 6)
	"Corsair Voyager A1600":  6,
	"Corsair Voyager A1600M": 6,
	// Stream Deck + (type 7)
	"20GND9901":              7, // Stream Deck +
	// Stream Deck Neo (type 9)
	"20GNG9901":              9, // Neo
	// Stream Deck Studio (type 10)
	"20GNJ9901":              10, // Studio (model unconfirmed — report at github.com/XileHorizon/SyncDeck if wrong)
	// Galleon 100 SD (type 12)
	"GRETSCH":                12,
	// Stream Deck + XL (type 13)
	"20GNT9901":              13, // + XL (model unconfirmed — report at github.com/XileHorizon/SyncDeck if wrong)
}

var typeHasEncoder = map[int]bool{7: true, 10: true, 12: true, 13: true}

var typeName = map[int]string{
	0:  "Stream Deck",
	1:  "Stream Deck Mini",
	2:  "Stream Deck XL",
	3:  "Stream Deck Mobile",
	4:  "Corsair G-Keys",
	5:  "Stream Deck Pedal",
	6:  "Corsair Voyager",
	7:  "Stream Deck +",
	8:  "SCUF Controller",
	9:  "Stream Deck Neo",
	10: "Stream Deck Studio",
	11: "Virtual Stream Deck",
	12: "Galleon 100 SD",
	13: "Stream Deck + XL",
}

func typeCode(t int) string {
	codes := map[int]string{
		0: "MK2", 1: "Mini", 2: "XL", 3: "Mobile", 4: "GKeys",
		5: "Pedal", 6: "Voyager", 7: "Plus", 8: "SCUF",
		9: "Neo", 10: "Studio", 11: "VSD", 12: "Galleon", 13: "PlusXL",
	}
	if c, ok := codes[t]; ok {
		return c
	}
	return fmt.Sprintf("Type%d", t)
}

// ── Console helpers ───────────────────────────────────────────────────────────

func step(s string)  { fmt.Printf("  >> %s\n", s) }
func ok(s string)    { fmt.Printf("  OK  %s\n", s) }
func warn(s string)  { fmt.Printf("  !!  %s\n", s) }
func fail(s string)  { fmt.Printf("  XX  %s\n", s) }

func fatal(msg string) {
	fmt.Println()
	fail(msg)
	fmt.Println()
	fmt.Print("Press Enter to close...")
	fmt.Scanln()
	os.Exit(1)
}

// ── Profile manifest structs ──────────────────────────────────────────────────

type ProfileManifest struct {
	Name   string `json:"Name"`
	Device struct {
		Model string `json:"Model"`
		UUID  string `json:"UUID"`
	} `json:"Device"`
}

type SlotProfile struct {
	Name       string
	Model      string
	UUID       string
	DeviceType int // -1 = no device type (plugin-owned or unrecognized)
}

// ── Build an in-memory .streamDeckProfile zip ─────────────────────────────────

func buildProfileZip(slotName, model, deviceUUID string, hasEncoder bool) ([]byte, error) {
	outerUUID := strings.ToUpper(uuid.New().String())
	pageUUID  := strings.ToUpper(uuid.New().String())

	pkgJSON := fmt.Sprintf(
		`{"AppVersion":"7.4.2.22730","DeviceModel":%q,"DeviceSettings":null,"FormatVersion":1,"OSType":"Windows","OSVersion":"10.0.22631","RequiredPlugins":[]}`,
		model)

	outerManifest := fmt.Sprintf(
		`{"Device":{"Model":%q,"UUID":%q},"Name":%q,"Pages":{"Current":"00000000-0000-0000-0000-000000000000","Default":%q,"Pages":[]},"Version":"3.0"}`,
		model, deviceUUID, slotName, strings.ToLower(pageUUID))

	controllers := `[{"Actions":null,"Type":"Keypad"}]`
	if hasEncoder {
		controllers = `[{"Actions":null,"Type":"Keypad"},{"Actions":null,"Type":"Encoder"}]`
	}
	pageManifest := fmt.Sprintf(`{"Controllers":%s,"Icon":"","Name":""}`, controllers)

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	addFile := func(name, content string) error {
		w, err := zw.Create(name)
		if err != nil {
			return err
		}
		_, err = w.Write([]byte(content))
		return err
	}
	addDir := func(name string) error {
		_, err := zw.Create(name + "/")
		return err
	}

	outerPath := fmt.Sprintf("Profiles/%s.sdProfile", outerUUID)
	pagePath  := fmt.Sprintf("%s/Profiles/%s", outerPath, pageUUID)

	if err := addFile("package.json", pkgJSON); err != nil { return nil, err }
	if err := addDir(outerPath); err != nil { return nil, err }
	if err := addFile(outerPath+"/manifest.json", outerManifest); err != nil { return nil, err }
	if err := addDir(outerPath+"/Profiles"); err != nil { return nil, err }
	if err := addDir(pagePath); err != nil { return nil, err }
	if err := addDir(pagePath+"/Images"); err != nil { return nil, err }
	if err := addFile(pagePath+"/manifest.json", pageManifest); err != nil { return nil, err }

	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// ── Slug helper ───────────────────────────────────────────────────────────────

func toSlug(s string) string {
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteRune('_')
		}
	}
	slug := regexp.MustCompile(`_+`).ReplaceAllString(b.String(), "_")
	return strings.Trim(slug, "_")
}

// ── Main ──────────────────────────────────────────────────────────────────────

// typeCodes is the set of suffixes we append to profile names.
var typeCodes = []string{"_MK2", "_Mini", "_XL", "_Mobile", "_GKeys", "_Pedal", "_Voyager", "_Plus", "_SCUF", "_Neo", "_Studio", "_VSD", "_Galleon", "_PlusXL"}

// isOurGeneratedProfile returns true if the profile name ends with one of our type codes.
// Used to skip re-scanning profiles we previously installed.
func isOurGeneratedProfile(name string) bool {
	for _, code := range typeCodes {
		if strings.HasSuffix(name, code) {
			return true
		}
	}
	return false
}

// cleanupPreviousInstall removes .sdProfile directories from profilesDir whose
// names end with one of our type codes, so re-running setup starts fresh.
func cleanupPreviousInstall(profilesDir string) {
	entries, err := os.ReadDir(profilesDir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() || !strings.HasSuffix(e.Name(), ".sdProfile") {
			continue
		}
		// Read the manifest to get the profile Name
		mf := filepath.Join(profilesDir, e.Name(), "manifest.json")
		data, err := os.ReadFile(mf)
		if err != nil {
			continue
		}
		var m struct{ Name string }
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		if isOurGeneratedProfile(m.Name) {
			os.RemoveAll(filepath.Join(profilesDir, e.Name()))
		}
	}
}

func main() {
	fmt.Println()
	fmt.Println("  Stream Deck Sync -- Setup")
	fmt.Println("  ----------------------------------------")
	fmt.Println()

	// Find plugin file next to the exe
	exeDir, err := filepath.Abs(filepath.Dir(os.Args[0]))
	if err != nil {
		fatal("Could not determine exe directory: " + err.Error())
	}

	matches, _ := filepath.Glob(filepath.Join(exeDir, "*.streamDeckPlugin"))
	if len(matches) == 0 {
		fatal("No .streamDeckPlugin file found in: " + exeDir + "\nMake sure setup.exe is in the same folder as the plugin file.")
	}
	pluginFile := matches[0]
	ok("Plugin: " + filepath.Base(pluginFile))

	// Locate Stream Deck profiles — try V3 first, fall back to V2
	appdata := os.Getenv("APPDATA")
	if appdata == "" {
		fatal("APPDATA environment variable is not set. Are you running this on Windows?")
	}
	sdBase := filepath.Join(appdata, "Elgato", "StreamDeck")
	profilesDir := ""
	for _, candidate := range []string{"ProfilesV3", "ProfilesV2"} {
		path := filepath.Join(sdBase, candidate)
		if _, err := os.Stat(path); err == nil {
			profilesDir = path
			break
		}
	}
	if profilesDir == "" {
		fatal("Stream Deck profiles folder not found under:\n  " + sdBase + "\n(looked for ProfilesV3 and ProfilesV2)\nIs Elgato Stream Deck software installed?")
	}
	step("Scanning: " + profilesDir)

	// Clean up profiles we installed in previous runs — they live in profilesDir
	// with names ending in our type codes (e.g. _MK2, _Galleon). Without this,
	// each run re-scans them and appends another suffix.
	cleanupPreviousInstall(profilesDir)

	// Read profiles
	entries, err := os.ReadDir(profilesDir)
	if err != nil {
		fatal("Could not read profiles directory: " + err.Error())
	}

	var profiles []SlotProfile
	skipped := 0

	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sdProfile") {
			continue
		}
		manifestPath := filepath.Join(profilesDir, entry.Name(), "manifest.json")
		data, err := os.ReadFile(manifestPath)
		if err != nil {
			skipped++
			continue
		}
		var m ProfileManifest
		if err := json.Unmarshal(data, &m); err != nil {
			warn("Could not parse " + entry.Name() + " -- skipping")
			skipped++
			continue
		}
		// Skip profiles with no name
		if m.Name == "" {
			skipped++
			continue
		}

		// Skip profiles that look like they were installed by us in a previous run
		if isOurGeneratedProfile(m.Name) {
			continue
		}

		// Plugin-owned profiles may have no Device.Model — include them as DeviceType -1
		dtype := -1
		devModel := m.Device.Model
		if devModel != "" {
			if dt, found := modelToType[devModel]; found {
				dtype = dt
			} else {
				// Unknown model — still include the profile but flag it.
				// A generic slot will be created; dial + touch features will be
				// included since we can't be sure whether this device has encoders.
				warn(fmt.Sprintf("Unknown device model %q for profile %q — including with encoder support.", devModel, m.Name))
				warn("  Please open a GitHub issue at github.com/XileHorizon/SyncDeck with this model string so it can be mapped correctly.")
			}
		}

		devUUID := m.Device.UUID
		if devUUID == "" {
			devUUID = "00000000-0000-0000-0000-000000000000"
		}
		profiles = append(profiles, SlotProfile{
			Name:       m.Name,
			Model:      devModel,
			UUID:       devUUID,
			DeviceType: dtype,
		})
		tname := typeName[dtype]
		if tname == "" {
			if devModel != "" {
				tname = devModel
			} else {
				tname = "any device"
			}
		}
		ok(fmt.Sprintf("%q  (%s)", m.Name, tname))
	}

	fmt.Println()

	if skipped > 0 {
		warn(fmt.Sprintf("%d profile(s) skipped (unrecognized device model).", skipped))
		warn("Send Kevin a screenshot of this window so those models can be added.")
		fmt.Println()
	}

	if len(profiles) == 0 {
		warn("No profiles found in: " + profilesDir)
		warn("Listing folder contents for debugging:")
		for _, e := range entries {
			fmt.Printf("    %s\n", e.Name())
		}
		fmt.Println()
		fmt.Print("Press Enter to close...")
		fmt.Scanln()
		os.Exit(1)
	}

	// Build deduplicated slot names
	type Slot struct {
		SlotName string
		Profile  SlotProfile
	}
	seen := map[string]bool{}
	var slots []Slot
	for _, p := range profiles {
		base := toSlug(p.Name) + "_" + typeCode(p.DeviceType)
		name := base
		n := 1
		for seen[name] {
			n++
			name = fmt.Sprintf("%s_%d", base, n)
		}
		seen[name] = true
		slots = append(slots, Slot{SlotName: name, Profile: p})
	}

	// Extract plugin zip to temp dir
	step("Patching plugin...")
	tmpDir, err := os.MkdirTemp("", "sdpatch_*")
	if err != nil {
		fatal("Could not create temp dir: " + err.Error())
	}
	// tmpDir is cleaned up after install below

	if err := extractZip(pluginFile, tmpDir); err != nil {
		fatal("Could not extract plugin: " + err.Error())
	}

	// Find .sdPlugin dir inside extracted content
	sdPluginDir := ""
	dirEntries, _ := os.ReadDir(tmpDir)
	for _, e := range dirEntries {
		if e.IsDir() && strings.HasSuffix(e.Name(), ".sdPlugin") {
			sdPluginDir = filepath.Join(tmpDir, e.Name())
			break
		}
	}
	if sdPluginDir == "" {
		fatal("Could not find .sdPlugin folder inside plugin archive.")
	}

	// Remove old bundled .streamDeckProfile files
	oldProfiles, _ := filepath.Glob(filepath.Join(sdPluginDir, "*.streamDeckProfile"))
	for _, f := range oldProfiles {
		os.Remove(f)
	}

	// Write new profile zips
	for _, s := range slots {
		// For unknown device types (dtype == -1), include encoder support to be safe.
		hasEncoder := typeHasEncoder[s.Profile.DeviceType] || s.Profile.DeviceType == -1
		zipBytes, err := buildProfileZip(s.SlotName, s.Profile.Model, s.Profile.UUID, hasEncoder)
		if err != nil {
			fatal("Failed to build profile zip for " + s.SlotName + ": " + err.Error())
		}
		outPath := filepath.Join(sdPluginDir, s.SlotName+".streamDeckProfile")
		if err := os.WriteFile(outPath, zipBytes, 0644); err != nil {
			fatal("Could not write " + outPath + ": " + err.Error())
		}
	}

	// Patch manifest.json
	manifestPath := filepath.Join(sdPluginDir, "manifest.json")
	manifestData, err := os.ReadFile(manifestPath)
	if err != nil {
		fatal("Could not read manifest.json: " + err.Error())
	}
	var manifest map[string]interface{}
	if err := json.Unmarshal(manifestData, &manifest); err != nil {
		fatal("Could not parse manifest.json: " + err.Error())
	}
	// Restore Profiles array in manifest — required for switchToProfile to work.
	// The prompt ("install preconfigured profiles?") fires when SD finds .streamDeckProfile
	// zips inside the plugin folder. We delete them from the plugin dir after installing
	// them directly into ProfilesV2/V3, so the manifest declares them but there is nothing
	// left for SD to prompt about.
	type ManifestProfile struct {
		Name                        string `json:"Name"`
		DeviceType                  *int   `json:"DeviceType,omitempty"`
		Readonly                    bool   `json:"Readonly"`
		DontAutoSwitchWhenInstalled bool   `json:"DontAutoSwitchWhenInstalled"`
	}
	newProfiles := make([]ManifestProfile, 0, len(slots))
	for _, s := range slots {
		var dt *int
		if s.Profile.DeviceType >= 0 {
			v := s.Profile.DeviceType
			dt = &v
		}
		newProfiles = append(newProfiles, ManifestProfile{
			Name:                        s.SlotName,
			DeviceType:                  dt,
			Readonly:                    false,
			DontAutoSwitchWhenInstalled: true,
		})
	}
	manifest["Profiles"] = newProfiles
	newManifestData, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		fatal("Could not re-encode manifest.json: " + err.Error())
	}
	if err := os.WriteFile(manifestPath, newManifestData, 0644); err != nil {
		fatal("Could not write manifest.json: " + err.Error())
	}

	// Patch ui/cycle.html SLOTS array
	htmlPath := filepath.Join(sdPluginDir, "ui", "cycle.html")
	if htmlData, err := os.ReadFile(htmlPath); err == nil {
		var lines []string
		for _, s := range slots {
			// Skip profiles with no device type — they can't be filtered by device
			// in the UI and would show for all decks, cluttering the picker.
			if s.Profile.DeviceType < 0 {
				continue
			}
			tname := typeName[s.Profile.DeviceType]
			if tname == "" {
				tname = fmt.Sprintf("Type%d", s.Profile.DeviceType)
			}
			label := strings.ReplaceAll(s.Profile.Name+" ("+tname+")", `"`, `\"`)
			lines = append(lines, fmt.Sprintf(
				"        { name: %q, deviceType: %d, label: %q },",
				s.SlotName, s.Profile.DeviceType, label))
		}
		newSlotsJS := "const SLOTS = [\n" + strings.Join(lines, "\n") + "\n      ]"
		slotsRE := regexp.MustCompile(`(?s)const SLOTS\s*=\s*\[.*?\]`)
		newHTML := slotsRE.ReplaceAllString(string(htmlData), newSlotsJS)
		os.WriteFile(htmlPath, []byte(newHTML), 0644)
	}


	ok(fmt.Sprintf("Patched plugin with %d profile(s)", len(slots)))
	fmt.Println()

	// ── Install directly into Stream Deck Plugins dir ────────────────────────
	pluginsDir := filepath.Join(appdata, "Elgato", "StreamDeck", "Plugins")
	installDir := filepath.Join(pluginsDir, "com.kevinmccomas.syncdeck.sdPlugin")

	// Stop Stream Deck if running
	streamDeckRunning := false
	step("Checking if Stream Deck is running...")
	checkCmd := exec.Command("tasklist", "/FI", "IMAGENAME eq StreamDeck.exe", "/NH")
	checkOut, _ := checkCmd.Output()
	if strings.Contains(string(checkOut), "StreamDeck.exe") {
		streamDeckRunning = true
		step("Stopping Stream Deck...")
		exec.Command("taskkill", "/IM", "StreamDeck.exe", "/F").Run()
		// Give it a moment to fully exit
		time.Sleep(2 * time.Second)
		ok("Stream Deck stopped")
	} else {
		ok("Stream Deck is not running")
	}

	// Remove old plugin install if present
	if _, err := os.Stat(installDir); err == nil {
		step("Removing old plugin install...")
		if err := os.RemoveAll(installDir); err != nil {
			fatal("Could not remove old plugin: " + err.Error() + "\nTry closing Stream Deck and running setup again.")
		}
		ok("Old version removed")
	}

	// Copy patched sdPlugin dir into Plugins
	step("Installing patched plugin...")
	if err := os.MkdirAll(pluginsDir, 0755); err != nil {
		fatal("Could not create Plugins dir: " + err.Error())
	}
	if err := copyDir(sdPluginDir, installDir); err != nil {
		fatal("Could not install plugin: " + err.Error())
	}
	ok("Plugin installed to: " + installDir)

	// ── Extract profile zips directly into ProfilesV3/V2 ─────────────────────
	// This prevents Stream Deck from prompting "install preconfigured profiles?"
	// every time the plugin runs switchToProfile.
	step("Installing profiles into Stream Deck...")
	profileFiles, _ := filepath.Glob(filepath.Join(installDir, "*.streamDeckProfile"))
	installed := 0
	for _, pf := range profileFiles {
		pfBase := strings.TrimSuffix(filepath.Base(pf), ".streamDeckProfile")
		// Each .streamDeckProfile is a zip; extract it into a UUID-named .sdProfile dir.
		// The zip contains: package.json + Profiles/<UUID>.sdProfile/...
		// We extract the inner Profiles/<UUID>.sdProfile dir to profilesDir.
		pfZip, err := zip.OpenReader(pf)
		if err != nil {
			warn("Could not open " + filepath.Base(pf) + ": " + err.Error())
			continue
		}
		for _, zf := range pfZip.File {
			// Only extract entries inside Profiles/<UUID>.sdProfile/
			parts := strings.SplitN(filepath.ToSlash(zf.Name), "/", 3)
			if len(parts) < 2 || parts[0] != "Profiles" || !strings.HasSuffix(parts[1], ".sdProfile") {
				continue
			}
			// Rename the inner .sdProfile to match the slot name for easier debugging
			outerName := pfBase + ".sdProfile"
			var relPath string
			if len(parts) == 2 {
				relPath = outerName
			} else {
				relPath = filepath.Join(outerName, filepath.FromSlash(parts[2]))
			}
			destPath := filepath.Join(profilesDir, relPath)
			if zf.FileInfo().IsDir() {
				os.MkdirAll(destPath, 0755)
				continue
			}
			os.MkdirAll(filepath.Dir(destPath), 0755)
			rc, err := zf.Open()
			if err != nil {
				continue
			}
			out, err := os.Create(destPath)
			if err != nil {
				rc.Close()
				continue
			}
			io.Copy(out, rc)
			out.Close()
			rc.Close()
		}
		pfZip.Close()

		// Patch the outer manifest.json Name field to match the slot name
		outerManifest := filepath.Join(profilesDir, pfBase+".sdProfile", "manifest.json")
		if data, err := os.ReadFile(outerManifest); err == nil {
			var m map[string]interface{}
			if json.Unmarshal(data, &m) == nil {
				m["Name"] = pfBase
				if b, err := json.MarshalIndent(m, "", "  "); err == nil {
					os.WriteFile(outerManifest, b, 0644)
				}
			}
		}
			installed++
	}
	// Delete .streamDeckProfile zips from the plugin dir — SD uses their presence
	// to trigger the "install preconfigured profiles?" prompt. The profiles are now
	// already in ProfilesV2/V3 directly, so the zips are no longer needed.
	for _, pf := range profileFiles {
		os.Remove(pf)
	}
	ok(fmt.Sprintf("Installed %d profile(s) into %s", installed, profilesDir))

	// Clean up temp dir
	os.RemoveAll(tmpDir)

	// Restart Stream Deck if it was running
	if streamDeckRunning {
		step("Restarting Stream Deck...")
		sdExe := findStreamDeckExe()
		if sdExe != "" {
			exec.Command(sdExe).Start()
			ok("Stream Deck restarted")
		} else {
			warn("Could not find Stream Deck executable to restart it.")
			warn("Please open Stream Deck manually.")
		}
	} else {
		warn("Stream Deck was not running — open it manually to activate the plugin.")
	}

	fmt.Println()
	fmt.Println("  ----------------------------------------")
	ok("All done!")
	fmt.Println()
	fmt.Println("  Your profiles are now in the 'Sync Dial' action settings.")
	fmt.Println()
	fmt.Print("Press Enter to close...")
	fmt.Scanln()
}

// ── Zip helpers ───────────────────────────────────────────────────────────────

func extractZip(src, dst string) error {
	r, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer r.Close()
	for _, f := range r.File {
		fpath := filepath.Join(dst, filepath.FromSlash(f.Name))
		if f.FileInfo().IsDir() {
			os.MkdirAll(fpath, 0755)
			continue
		}
		if err := os.MkdirAll(filepath.Dir(fpath), 0755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.Create(fpath)
		if err != nil {
			rc.Close()
			return err
		}
		_, err = io.Copy(out, rc)
		out.Close()
		rc.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func createZip(srcDir, dst string) error {
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	zw := zip.NewWriter(out)
	defer zw.Close()

	return filepath.Walk(srcDir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(srcDir, path)
		if err != nil {
			return err
		}
		// Use forward slashes in zip entries
		zipName := filepath.ToSlash(rel)
		if info.IsDir() {
			_, err = zw.Create(zipName + "/")
			return err
		}
		w, err := zw.Create(zipName)
		if err != nil {
			return err
		}
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = io.Copy(w, f)
		return err
	})
}

// copyDir recursively copies src directory to dst.
func copyDir(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0755)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
			return err
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.Create(target)
		if err != nil {
			return err
		}
		defer out.Close()
		_, err = io.Copy(out, in)
		return err
	})
}

// findStreamDeckExe looks for the Stream Deck executable in common install locations.
func findStreamDeckExe() string {
	candidates := []string{
		filepath.Join(os.Getenv("PROGRAMFILES"), "Elgato", "StreamDeck", "StreamDeck.exe"),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "Elgato", "StreamDeck", "StreamDeck.exe"),
		filepath.Join(os.Getenv("PROGRAMFILES(X86)"), "Elgato", "StreamDeck", "StreamDeck.exe"),
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil {
			return c
		}
	}
	return ""
}
