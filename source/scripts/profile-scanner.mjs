#!/usr/bin/env node
/**
 * profile-scanner.mjs
 *
 * Scans the Stream Deck software's profile directory, builds a .streamDeckProfile
 * zip for each found user profile (using the real export format), and patches
 * manifest.json + ui/cycle.html so the plugin ships those profiles instead of
 * (or in addition to) the generic Sync_Slot_* placeholders.
 *
 * Usage:
 *   node scripts/profile-scanner.mjs [--profiles-dir <path>] [--dry-run] [--keep-slots]
 *
 * Flags:
 *   --profiles-dir <path>   Override the Stream Deck ProfilesV2 directory.
 *                           Defaults to the platform-standard path.
 *   --dry-run               Print what would be done without writing anything.
 *   --keep-slots            Preserve existing Sync_Slot_* entries in manifest +
 *                           cycle.html (default: replace with scanned profiles).
 *   --help                  Show this message.
 *
 * Platform defaults for the profiles directory:
 *   Windows : %appdata%\Elgato\StreamDeck\ProfilesV2
 *   macOS   : ~/Library/Application Support/com.elgato.StreamDeck/ProfilesV2
 *
 * Output:
 *   - One .streamDeckProfile per found profile written into sdPlugin/
 *   - manifest.json Profiles array updated
 *   - ui/cycle.html SLOTS array updated
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { randomUUID } from 'crypto';
import AdmZip from 'adm-zip';

// ---------------------------------------------------------------------------
// Parse args
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
let profilesDir = null;
let dryRun = false;
let keepSlots = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--profiles-dir' && args[i + 1]) profilesDir = args[++i];
  else if (args[i] === '--dry-run') dryRun = true;
  else if (args[i] === '--keep-slots') keepSlots = true;
  else if (args[i] === '--help') {
    console.log(`Usage: node scripts/profile-scanner.mjs [--profiles-dir <path>] [--dry-run] [--keep-slots]`);
    process.exit(0);
  }
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------
const SCRIPT_DIR = path.dirname(new URL(import.meta.url).pathname);
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..');
const SD_PLUGIN_DIR = path.join(PROJECT_ROOT, 'com.kevinmccomas.streamdeck-sync.sdPlugin');
const MANIFEST_PATH = path.join(SD_PLUGIN_DIR, 'manifest.json');
const CYCLE_HTML_PATH = path.join(SD_PLUGIN_DIR, 'ui', 'cycle.html');

// Platform-standard ProfilesV2 location
function defaultProfilesDir() {
  const plat = os.platform();
  if (plat === 'win32') {
    return path.join(process.env.APPDATA || '', 'Elgato', 'StreamDeck', 'ProfilesV2');
  } else if (plat === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'com.elgato.StreamDeck', 'ProfilesV2');
  } else {
    // Linux — not a native target for Stream Deck, but useful for inspecting a mounted share
    return path.join(os.homedir(), 'AppData', 'Roaming', 'Elgato', 'StreamDeck', 'ProfilesV2');
  }
}

// ---------------------------------------------------------------------------
// Device-type table (must match what Elgato uses in profile manifests)
// ---------------------------------------------------------------------------
const MODEL_TO_DEVICE_TYPE = {
  // MK.1 / original / MK.2 (same chip family, DeviceType 0)
  '20GAB9901': 0, // MK.1
  '20GBA9901': 0, // MK.2
  'JOSTICK':   0, // older MK.2 variant seen in the wild
  // Mini
  '20GAI9901': 1,
  // XL
  '20GAT9901': 2,
  // Stream Deck +
  '20GND9901': 7,
  // Neo
  '20GNG9901': 9,
  // Galleon 100 SD
  'GRETSCH':   12,
};

const DEVICE_TYPE_NAMES = {
  0:  'Stream Deck MK.2',
  1:  'Stream Deck Mini',
  2:  'Stream Deck XL',
  3:  'Stream Deck Mobile',
  4:  'Corsair G-Keys',
  5:  'Stream Deck Pedal',
  6:  'Corsair Voyager',
  7:  'Stream Deck +',
  8:  'SCUF Controller',
  9:  'Stream Deck Neo',
  10: 'Stream Deck Studio',
  11: 'Virtual Stream Deck',
  12: 'Galleon 100 SD',
  13: 'Stream Deck + XL',
};

// Short code used in profile zip Name field and manifest entry
function deviceTypeCode(type) {
  return {
    0:  'MK2',
    1:  'Mini',
    2:  'XL',
    7:  'Plus',
    9:  'Neo',
    12: 'Galleon',
  }[type] ?? `Type${type}`;
}

// ---------------------------------------------------------------------------
// Scan ProfilesV2 — handles BOTH:
//   a) Extracted .sdProfile directories (live ProfilesV2 on Windows/macOS)
//   b) .streamDeckProfile zip exports (e.g. from a network share)
// ---------------------------------------------------------------------------
function parseProfileFromDir(dir) {
  // Find the outer manifest (one level of Profiles/<UUID>.sdProfile/manifest.json)
  const profilesSubdir = path.join(dir, 'Profiles');
  if (!fs.existsSync(profilesSubdir)) {
    // Try manifest.json directly in dir (some formats)
    const directManifest = path.join(dir, 'manifest.json');
    if (fs.existsSync(directManifest)) {
      return JSON.parse(fs.readFileSync(directManifest, 'utf8'));
    }
    return null;
  }
  const inner = fs.readdirSync(profilesSubdir).find(n => n.endsWith('.sdProfile'));
  if (!inner) return null;
  const mf = path.join(profilesSubdir, inner, 'manifest.json');
  if (!fs.existsSync(mf)) return null;
  return JSON.parse(fs.readFileSync(mf, 'utf8'));
}

function parseProfileFromZip(zipPath) {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  // Find the outer sdProfile manifest: Profiles/<UUID>.sdProfile/manifest.json
  const outerEntry = entries.find(e => {
    const parts = e.entryName.split('/');
    return (
      parts.length === 3 &&
      parts[0] === 'Profiles' &&
      parts[1].endsWith('.sdProfile') &&
      parts[2] === 'manifest.json'
    );
  });
  if (!outerEntry) return null;
  return JSON.parse(outerEntry.getData().toString('utf8'));
}

function scanProfiles(dir) {
  if (!fs.existsSync(dir)) {
    console.warn(`[scanner] Directory not found: ${dir}`);
    console.warn('[scanner] Pass --profiles-dir <path> if it lives elsewhere.');
    return [];
  }

  const found = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    let manifest = null;

    if (entry.isDirectory() && entry.name.endsWith('.sdProfile')) {
      // Extracted profile directory (live ProfilesV2)
      const profileDir = path.join(dir, entry.name);
      const mf = path.join(profileDir, 'manifest.json');
      if (fs.existsSync(mf)) {
        try { manifest = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch { /* skip */ }
      }
      if (!manifest) {
        // Some builds nest it differently — try the inner Profiles/ dir
        try { manifest = parseProfileFromDir(profileDir); } catch { /* skip */ }
      }
    } else if (!entry.isDirectory() && entry.name.endsWith('.streamDeckProfile')) {
      // Zip export (e.g. from a network share or manual export)
      try {
        manifest = parseProfileFromZip(path.join(dir, entry.name));
      } catch (e) {
        console.warn(`[scanner] Could not read ${entry.name}: ${e.message}`);
      }
    } else {
      continue;
    }

    if (!manifest) {
      console.warn(`[scanner] No readable manifest in ${entry.name} — skipping`);
      continue;
    }

    const name = manifest.Name || path.basename(entry.name, '.sdProfile').replace('.streamDeckProfile', '');
    if (!name) continue; // skip unnamed
    const model = manifest.Device?.Model;
    const deviceUUID = manifest.Device?.UUID;
    const deviceType = MODEL_TO_DEVICE_TYPE[model] ?? null;

    found.push({ name, model, deviceUUID, deviceType });
  }

  return found;
}

// ---------------------------------------------------------------------------
// Build a .streamDeckProfile zip that mirrors the real Stream Deck export format
// ---------------------------------------------------------------------------
function buildProfileZip(profile, slotName, packageMeta) {
  const zip = new AdmZip();

  // root package.json (keep it close to real exports)
  zip.addFile('package.json', Buffer.from(JSON.stringify(packageMeta)));

  const outerUUID = randomUUID().toUpperCase();
  const defaultPageUUID = randomUUID().toUpperCase();

  // Outer sdProfile manifest — name = slot name
  const outerManifest = {
    Device: {
      Model: profile.model || '',
      UUID: profile.deviceUUID || '00000000-0000-0000-0000-000000000000',
    },
    Name: slotName,
    Pages: {
      Current: '00000000-0000-0000-0000-000000000000',
      Default: defaultPageUUID.toLowerCase(),
      Pages: [],
    },
    Version: '3.0',
  };
  zip.addFile(`Profiles/${outerUUID}.sdProfile/manifest.json`, Buffer.from(JSON.stringify(outerManifest)));

  // One default page
  const hasEncoder = profile.deviceType === 7 || profile.deviceType === 12;
  const pageControllers = hasEncoder
    ? [{ Actions: null, Type: 'Keypad' }, { Actions: null, Type: 'Encoder' }]
    : [{ Actions: null, Type: 'Keypad' }];
  const pageManifest = { Controllers: pageControllers, Icon: '', Name: '' };
  zip.addFile(
    `Profiles/${outerUUID}.sdProfile/Profiles/${defaultPageUUID}/manifest.json`,
    Buffer.from(JSON.stringify(pageManifest))
  );
  zip.addFile(`Profiles/${outerUUID}.sdProfile/Profiles/${defaultPageUUID}/Images/`, Buffer.alloc(0));

  return zip.toBuffer();
}

// ---------------------------------------------------------------------------
// Deduplicate slot name — if two profiles have the same name, append _2 etc.
// ---------------------------------------------------------------------------
function makeSlotName(baseName, seen) {
  let candidate = baseName;
  let n = 1;
  while (seen.has(candidate)) {
    n++;
    candidate = `${baseName}_${n}`;
  }
  seen.add(candidate);
  return candidate;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const dir = profilesDir || defaultProfilesDir();
console.log(`[scanner] Scanning: ${dir}`);
const profiles = scanProfiles(dir);

if (profiles.length === 0) {
  console.log('[scanner] No profiles found. Nothing to do.');
  process.exit(0);
}

console.log(`[scanner] Found ${profiles.length} profile(s):\n`);
for (const p of profiles) {
  const typeName = p.deviceType !== null ? DEVICE_TYPE_NAMES[p.deviceType] : `unknown model (${p.model})`;
  console.log(`  • "${p.name}" — ${typeName} (${p.model ?? '?'})`);
}
console.log();

// Build slot name list
const seen = new Set();
const slotEntries = [];

for (const p of profiles) {
  if (p.deviceType === null) {
    console.warn(`[scanner] Skipping "${p.name}" — unrecognized model "${p.model}". Add it to MODEL_TO_DEVICE_TYPE.`);
    continue;
  }
  const code = deviceTypeCode(p.deviceType);
  // Sanitize profile name for use as identifier: keep alphanumeric + underscore
  const safeName = p.name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  const baseName = `${safeName}_${code}`;
  const slotName = makeSlotName(baseName, seen);
  slotEntries.push({ slotName, profile: p });
}

// ---------------------------------------------------------------------------
// Patch manifest.json
// ---------------------------------------------------------------------------
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const existingProfiles = manifest.Profiles || [];

// Keep or drop generic Sync_Slot_* entries
const slotSlotRE = /^Sync_Slot_/;
const keptSlots = keepSlots ? existingProfiles.filter(p => slotSlotRE.test(p.Name)) : [];
const scannedManifestEntries = slotEntries.map(({ slotName, profile }) => ({
  Name: slotName,
  DeviceType: profile.deviceType,
  Readonly: false,
  DontAutoSwitchWhenInstalled: true,
}));

const newProfiles = [...keptSlots, ...scannedManifestEntries];
const newManifest = { ...manifest, Profiles: newProfiles };

if (dryRun) {
  console.log('[dry-run] Would write manifest.json Profiles:');
  console.log(JSON.stringify(newProfiles, null, 2));
} else {
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(newManifest, null, 2) + '\n');
  console.log(`[scanner] Updated manifest.json (${newProfiles.length} profiles)`);
}

// ---------------------------------------------------------------------------
// Write .streamDeckProfile zips
// ---------------------------------------------------------------------------
const packageMeta = {
  AppVersion: '7.4.2.22730',
  DeviceModel: '',
  DeviceSettings: null,
  FormatVersion: 1,
  OSType: 'Windows',
  OSVersion: '10.0.22631',
  RequiredPlugins: [],
};

for (const { slotName, profile } of slotEntries) {
  const outPath = path.join(SD_PLUGIN_DIR, `${slotName}.streamDeckProfile`);
  if (dryRun) {
    console.log(`[dry-run] Would write ${slotName}.streamDeckProfile (DeviceType ${profile.deviceType})`);
    continue;
  }
  const buf = buildProfileZip(profile, slotName, { ...packageMeta, DeviceModel: profile.model || '' });
  fs.writeFileSync(outPath, buf);
  console.log(`[scanner] Wrote ${slotName}.streamDeckProfile`);
}

// ---------------------------------------------------------------------------
// Patch ui/cycle.html SLOTS array
// ---------------------------------------------------------------------------
const cycleHtml = fs.readFileSync(CYCLE_HTML_PATH, 'utf8');

// Build new SLOTS entries
const keptSlotsJs = keepSlots
  ? (() => {
    const m = cycleHtml.match(/const SLOTS\s*=\s*\[([^\]]*)\]/s);
    if (!m) return '';
    const existing = m[1];
    // Keep lines that reference Sync_Slot_
    return existing.split('\n').filter(l => l.includes('Sync_Slot_')).join('\n');
  })()
  : '';

const scannedSlotsJs = slotEntries.map(({ slotName, profile }) => {
  const label = `${profile.name} (${DEVICE_TYPE_NAMES[profile.deviceType] ?? profile.deviceType})`;
  return `        { name: "${slotName}", deviceType: ${profile.deviceType}, label: "${label.replace(/"/g, '\\"')}" },`;
}).join('\n');

const newSlotsContent = [keptSlotsJs, scannedSlotsJs].filter(Boolean).join('\n');
const newSlotsBlock = `const SLOTS = [\n${newSlotsContent}\n      ]`;

const slotsRE = /const SLOTS\s*=\s*\[[\s\S]*?\]/;
if (!slotsRE.test(cycleHtml)) {
  console.warn('[scanner] Could not locate SLOTS array in ui/cycle.html — skipping HTML patch.');
} else {
  const newHtml = cycleHtml.replace(slotsRE, newSlotsBlock);
  if (dryRun) {
    console.log('\n[dry-run] Would patch SLOTS in ui/cycle.html:');
    const match = newHtml.match(/const SLOTS\s*=\s*\[[\s\S]*?\]/);
    if (match) console.log(match[0]);
  } else {
    fs.writeFileSync(CYCLE_HTML_PATH, newHtml);
    console.log('[scanner] Updated ui/cycle.html SLOTS array');
  }
}

console.log('\n[scanner] Done.');
if (!dryRun) {
  console.log('→ Rebuild the plugin: npm run build && npm run package');
}
