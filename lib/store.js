/**
 * Smart Box Hortikultura — Hybrid Storage, Telemetry & Wi-Fi Provisioning Engine
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const IS_VERCEL = Boolean(process.env.VERCEL);
const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || '').replace(/\/+$/, '');
const MAX_HISTORY = 1000;

const DATA_DIR = IS_VERCEL ? os.tmpdir() : path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'telemetry_db.json');

const DEFAULT_CONFIG = {
  deviceId: 'SMARTBOX-01',
  activeCommodity: 'sawi_putih',
  autoDiscoverSensors: true,
  sendIntervalSec: 60,
  deviceNetwork: {
    wifiSsid: '',
    wifiRssi: null,
    localIp: '',
    apHotspotName: 'SmartBox-Setup',
    apPortalIp: '192.168.4.1',
    lastSeenAt: null
  },
  pendingWifiUpdate: null,
  mq135Calibration: {
    vcc: 5.0,
    rlKohm: 1.0,
    r0Kohm: 0.75,
    cleanAirRawAdc: 1568,
    dividerFactor: 2.0,
    para: 116.6020682,
    parb: 2.769034857
  },
  sensors: [
    {
      key: 'temperature_c',
      name: 'Suhu Ruang Simpan',
      unit: '°C',
      category: 'microclimate',
      pin: 'GPIO 4 (DHT22)',
      color: '#10b981',
      minSafe: 0,
      maxSafe: 28.0,
      rule: 'above_max',
      decimals: 2,
      enabled: true,
      core: true,
      description: 'Suhu udara di dalam ruang Smart Box Hortikultura'
    },
    {
      key: 'humidity_pct',
      name: 'Kelembapan Relatif',
      unit: '%',
      category: 'microclimate',
      pin: 'GPIO 4 (DHT22)',
      color: '#38bdf8',
      minSafe: 80.0,
      maxSafe: 98.0,
      rule: 'below_min',
      decimals: 2,
      enabled: true,
      core: true,
      description: 'Kelembapan udara relatif untuk mencegah layu transpirasi'
    },
    {
      key: 'mq135_ppm',
      name: 'Gas Pembusukan / VOC',
      unit: 'ppm',
      category: 'gas',
      pin: 'GPIO 34 (MQ-135 AO)',
      color: '#f59e0b',
      minSafe: 0,
      maxSafe: 400.0,
      rule: 'above_max',
      decimals: 2,
      enabled: true,
      core: true,
      description: 'Estimasi konsentrasi NH3, alkohol, benzena & VOC hasil pembusukan'
    },
    {
      key: 'mq135_raw',
      name: 'ADC Mentah MQ-135',
      unit: 'ADC',
      category: 'diagnostic',
      pin: 'GPIO 34 (12-bit)',
      color: '#a78bfa',
      minSafe: 0,
      maxSafe: 4095,
      rule: 'none',
      decimals: 0,
      enabled: true,
      core: true,
      description: 'Nilai pembacaan mentah ADC 12-bit ESP32 (0 - 4095)'
    }
  ]
};

// Jangan jadikan metadata jaringan Wi-Fi sebagai kartu sensor auto-discovery
const RESERVED_KEYS = new Set([
  'id', 'device_id', 'commodity', 'timestamp', 'received_at',
  'alert_status', 'computed_status', 'violations', 'violated_sensors', 'source',
  'wifi_ssid', 'wifi_rssi', 'local_ip', 'fw_version'
]);

const AUTO_PALETTE = ['#f43f5e', '#22d3ee', '#eab308', '#c084fc', '#fb923c', '#34d399', '#60a5fa'];

function loadLocalOrTmpDb() {
  if (globalThis.__SMARTBOX_MEM_DB__) {
    return globalThis.__SMARTBOX_MEM_DB__;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      globalThis.__SMARTBOX_MEM_DB__ = {
        config: {
          ...DEFAULT_CONFIG,
          ...(parsed.config || {}),
          deviceNetwork: { ...DEFAULT_CONFIG.deviceNetwork, ...(parsed.config?.deviceNetwork || {}) }
        },
        history: Array.isArray(parsed.history) ? parsed.history : []
      };
      return globalThis.__SMARTBOX_MEM_DB__;
    }
  } catch (err) {
    console.warn('[Store] Fallback memory DB:', err.message);
  }
  globalThis.__SMARTBOX_MEM_DB__ = {
    config: JSON.parse(JSON.stringify(DEFAULT_CONFIG)),
    history: []
  };
  return globalThis.__SMARTBOX_MEM_DB__;
}

function saveLocalOrTmpDb(db) {
  globalThis.__SMARTBOX_MEM_DB__ = db;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
  } catch (err) {
    console.warn('[Store] Gagal menulis file sementara:', err.message);
  }
}

async function getDatabase() {
  if (FIREBASE_DB_URL) {
    try {
      const res = await fetch(`${FIREBASE_DB_URL}/smartbox.json`);
      if (res.ok) {
        const cloud = await res.json();
        if (cloud && typeof cloud === 'object') {
          return {
            config: {
              ...DEFAULT_CONFIG,
              ...(cloud.config || {}),
              deviceNetwork: { ...DEFAULT_CONFIG.deviceNetwork, ...(cloud.config?.deviceNetwork || {}) }
            },
            history: Array.isArray(cloud.history)
              ? cloud.history
              : cloud.history && typeof cloud.history === 'object'
                ? Object.values(cloud.history)
                : []
          };
        }
      }
    } catch (err) {
      console.warn('[Store] Firebase fetch gagal, gunakan fallback:', err.message);
    }
  }
  return loadLocalOrTmpDb();
}

async function persistDatabase(db) {
  saveLocalOrTmpDb(db);
  if (FIREBASE_DB_URL) {
    try {
      await fetch(`${FIREBASE_DB_URL}/smartbox.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(db)
      });
    } catch (err) {
      console.warn('[Store] Firebase simpan gagal:', err.message);
    }
  }
}

// Samarkan password Wi-Fi sebelum dikirim ke browser melalui GET /api/config
function sanitizeConfigForClient(config) {
  const clone = JSON.parse(JSON.stringify(config));
  if (clone.pendingWifiUpdate && clone.pendingWifiUpdate.password) {
    clone.pendingWifiUpdate.hasPassword = true;
    delete clone.pendingWifiUpdate.password;
  }
  return clone;
}

function formatNowWIB() {
  const nowUtcMs = Date.now() + 7 * 3600 * 1000;
  const wib = new Date(nowUtcMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${wib.getUTCFullYear()}-${pad(wib.getUTCMonth() + 1)}-${pad(wib.getUTCDate())} ${pad(wib.getUTCHours())}:${pad(wib.getUTCMinutes())}:${pad(wib.getUTCSeconds())}`;
}

function evaluatePayloadStatus(record, sensors) {
  let violations = 0;
  const violatedKeys = [];

  for (const s of sensors) {
    if (!s.enabled || s.rule === 'none') continue;
    const val = Number(record[s.key]);
    if (!Number.isFinite(val)) continue;

    if (s.rule === 'above_max' && val > s.maxSafe) {
      violations++;
      violatedKeys.push(s.key);
    } else if (s.rule === 'below_min' && val < s.minSafe) {
      violations++;
      violatedKeys.push(s.key);
    } else if (s.rule === 'outside_range' && (val < s.minSafe || val > s.maxSafe)) {
      violations++;
      violatedKeys.push(s.key);
    }
  }

  let computedStatus = 'NORMAL';
  if (violations >= 2) computedStatus = 'CRITICAL';
  else if (violations === 1) computedStatus = 'WARNING';

  return {
    alert_status: record.alert_status || computedStatus,
    computed_status: computedStatus,
    violations,
    violated_sensors: violatedKeys
  };
}

function autoDiscoverNewSensors(db, payload) {
  if (!db.config.autoDiscoverSensors) return false;
  let added = false;
  const existingKeys = new Set(db.config.sensors.map((s) => s.key));

  for (const [key, value] of Object.entries(payload)) {
    if (RESERVED_KEYS.has(key) || existingKeys.has(key)) continue;
    const numVal = Number(value);
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(numVal))) {
      const cleanName = key
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());

      let guessedUnit = '';
      if (key.includes('temp') || key.endsWith('_c')) guessedUnit = '°C';
      else if (key.includes('hum') || key.includes('pct')) guessedUnit = '%';
      else if (key.includes('ppm') || key.includes('gas') || key.includes('co2') || key.includes('eth')) guessedUnit = 'ppm';
      else if (key.includes('lux') || key.includes('light')) guessedUnit = 'lx';
      else if (key.includes('weight') || key.endsWith('_g')) guessedUnit = 'g';
      else if (key.includes('volt') || key.endsWith('_v')) guessedUnit = 'V';
      else if (key.includes('hpa') || key.includes('press')) guessedUnit = 'hPa';

      const color = AUTO_PALETTE[db.config.sensors.length % AUTO_PALETTE.length];

      db.config.sensors.push({
        key,
        name: cleanName,
        unit: guessedUnit,
        category: key.includes('gas') || key.includes('ppm') || key.includes('co2') ? 'gas' : 'custom',
        pin: 'Auto-Detected',
        color,
        minSafe: 0,
        maxSafe: Math.max(100, Math.round(numVal * 1.5) || 500),
        rule: 'none',
        decimals: Number.isInteger(numVal) ? 0 : 2,
        enabled: true,
        core: false,
        autoDiscovered: true,
        description: `Sensor terdeteksi otomatis dari payload key "${key}"`
      });

      existingKeys.add(key);
      added = true;
    }
  }
  return added;
}

async function updateConfig(updates) {
  const db = await getDatabase();

  // Aksi khusus: Antrekan pembaruan Wi-Fi OTA untuk ESP32
  if (updates && updates.wifiAction === 'queue' && updates.ssid) {
    db.config.pendingWifiUpdate = {
      ssid: String(updates.ssid).trim(),
      password: String(updates.password || ''),
      mode: updates.mode || 'switch_or_backup',
      status: 'queued',
      queuedAt: formatNowWIB()
    };
    await persistDatabase(db);
    return sanitizeConfigForClient(db.config);
  }

  if (updates && updates.wifiAction === 'cancel') {
    db.config.pendingWifiUpdate = null;
    await persistDatabase(db);
    return sanitizeConfigForClient(db.config);
  }

  // Jangan timpa password pendingWifiUpdate dengan objek yang sudah disamarkan dari client
  const safeUpdates = { ...updates };
  delete safeUpdates.pendingWifiUpdate;
  delete safeUpdates.deviceNetwork;

  db.config = {
    ...db.config,
    ...safeUpdates,
    mq135Calibration: {
      ...db.config.mq135Calibration,
      ...(safeUpdates.mq135Calibration || {})
    },
    sensors: Array.isArray(safeUpdates.sensors) ? safeUpdates.sensors : db.config.sensors
  };
  await persistDatabase(db);
  return sanitizeConfigForClient(db.config);
}

async function ingestTelemetry(payload) {
  const db = await getDatabase();
  const schemaChanged = autoDiscoverNewSensors(db, payload);

  const record = {
    id: `TLM-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    device_id: String(payload.device_id || db.config.deviceId || 'SMARTBOX-01'),
    commodity: String(payload.commodity || 'Sawi Putih'),
    timestamp: String(payload.timestamp || formatNowWIB()),
    received_at: new Date().toISOString(),
    source: payload.source || 'esp32-http'
  };

  if (payload.wifi_ssid) record.wifi_ssid = String(payload.wifi_ssid);
  if (payload.wifi_rssi !== undefined) record.wifi_rssi = Number(payload.wifi_rssi);
  if (payload.local_ip) record.local_ip = String(payload.local_ip);

  // Perbarui status koneksi Wi-Fi perangkat terakhir
  if (payload.wifi_ssid || payload.local_ip || payload.source === 'esp32-http') {
    db.config.deviceNetwork = {
      ...db.config.deviceNetwork,
      wifiSsid: payload.wifi_ssid ? String(payload.wifi_ssid) : (db.config.deviceNetwork?.wifiSsid || 'Terhubung via HTTP'),
      wifiRssi: Number.isFinite(Number(payload.wifi_rssi)) ? Number(payload.wifi_rssi) : (db.config.deviceNetwork?.wifiRssi ?? null),
      localIp: payload.local_ip ? String(payload.local_ip) : (db.config.deviceNetwork?.localIp || ''),
      lastSeenAt: formatNowWIB()
    };
  }

  for (const [k, v] of Object.entries(payload)) {
    if (RESERVED_KEYS.has(k)) continue;
    const num = Number(v);
    record[k] = (typeof v !== 'boolean' && v !== '' && Number.isFinite(num)) ? num : v;
  }

  const evalResult = evaluatePayloadStatus(record, db.config.sensors);
  Object.assign(record, evalResult);

  db.history.push(record);
  if (db.history.length > MAX_HISTORY) {
    db.history = db.history.slice(-MAX_HISTORY);
  }

  // Periksa apakah ada antrean perubahan Wi-Fi OTA untuk dikirim balik ke ESP32
  let wifiUpdateForDevice = null;
  if (db.config.pendingWifiUpdate && db.config.pendingWifiUpdate.status === 'queued' && record.source === 'esp32-http') {
    wifiUpdateForDevice = {
      ssid: db.config.pendingWifiUpdate.ssid,
      password: db.config.pendingWifiUpdate.password,
      mode: db.config.pendingWifiUpdate.mode || 'switch_or_backup'
    };
    db.config.pendingWifiUpdate.status = 'delivered';
    db.config.pendingWifiUpdate.deliveredAt = formatNowWIB();
  }

  await persistDatabase(db);
  return {
    record,
    schemaChanged,
    config: sanitizeConfigForClient(db.config),
    wifiUpdateForDevice
  };
}

async function clearHistory() {
  const db = await getDatabase();
  db.history = [];
  await persistDatabase(db);
  return true;
}

module.exports = {
  IS_VERCEL,
  FIREBASE_DB_URL,
  MAX_HISTORY,
  getDatabase,
  sanitizeConfigForClient,
  updateConfig,
  ingestTelemetry,
  clearHistory
};
