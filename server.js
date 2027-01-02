/**
 * Smart Box Hortikultura - IoT Telemetry & Dashboard Server
 * =========================================================
 * Unified Node.js server supporting BOTH:
 *  - Local Development (`node server.js` -> ./data/telemetry_db.json + Live SSE)
 *  - Vercel Production Node Runtime (`process.env.VERCEL` -> /tmp + optional FIREBASE_DB_URL)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const store = require('./lib/store');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

function getLocalIPv4Addresses() {
  if (store.IS_VERCEL) return [];
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const [name, nets] of Object.entries(interfaces)) {
    if (!nets) continue;
    for (const net of nets) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push({ interface: name, address: net.address });
      }
    }
  }
  return ips;
}

const sseClients = new Set();

function broadcastSSE(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 1e6) {
        req.destroy();
        reject(new Error('Payload terlalu besar'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (_) {
        reject(new Error('Format JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization'
  });
  res.end(JSON.stringify(data));
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ino': 'text/plain; charset=utf-8'
};

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });
    return res.end();
  }

  // 1. SSE Live Stream (Local mode)
  if (pathname === '/api/stream' && req.method === 'GET') {
    if (store.IS_VERCEL) {
      return sendJson(res, 200, { ok: true, mode: 'polling' });
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ status: 'ok', clients: sseClients.size + 1 })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // 2. GET /api/config
  if (pathname === '/api/config' && req.method === 'GET') {
    const db = await store.getDatabase();
    return sendJson(res, 200, {
      ok: true,
      platform: store.IS_VERCEL ? 'vercel' : 'local',
      persistentCloudDb: Boolean(store.FIREBASE_DB_URL),
      serverPort: PORT,
      localIPs: getLocalIPv4Addresses(),
      config: store.sanitizeConfigForClient(db.config)
    });
  }

  // 3. POST /api/config
  if (pathname === '/api/config' && (req.method === 'POST' || req.method === 'PUT')) {
    try {
      const updates = await readJsonBody(req);
      const updated = await store.updateConfig(updates);
      broadcastSSE('config_updated', updated);
      return sendJson(res, 200, { ok: true, config: updated });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // 4. GET /api/telemetry
  if (pathname === '/api/telemetry' && req.method === 'GET') {
    const db = await store.getDatabase();
    const limit = Math.min(store.MAX_HISTORY, Math.max(1, Number(parsedUrl.searchParams.get('limit')) || 200));
    return sendJson(res, 200, {
      ok: true,
      platform: store.IS_VERCEL ? 'vercel' : 'local',
      total: db.history.length,
      items: db.history.slice(-limit)
    });
  }

  // 5. POST /api/telemetry (Endpoint utama ESP32 HorticultureSmartBox.ino)
  if (pathname === '/api/telemetry' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      if (!payload || typeof payload !== 'object') {
        return sendJson(res, 400, { ok: false, error: 'Payload harus berupa JSON object' });
      }

      const { record, schemaChanged, config, wifiUpdateForDevice } = await store.ingestTelemetry(payload);

      if (schemaChanged || wifiUpdateForDevice) {
        broadcastSSE('config_updated', config);
      }
      broadcastSSE('telemetry', record);

      const responsePayload = {
        ok: true,
        message: 'Telemetry diterima oleh Smart Box Hortikultura Server',
        alert_status: record.alert_status,
        computed_status: record.computed_status,
        schema_updated: schemaChanged,
        id: record.id
      };
      if (wifiUpdateForDevice) {
        responsePayload.wifi_update = wifiUpdateForDevice;
      }
      return sendJson(res, 200, responsePayload);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // 6. DELETE /api/telemetry
  if (pathname === '/api/telemetry' && req.method === 'DELETE') {
    await store.clearHistory();
    broadcastSSE('history_cleared', { clearedAt: new Date().toISOString() });
    return sendJson(res, 200, { ok: true, message: 'Riwayat telemetri berhasil dihapus' });
  }

  // 7. Static File Serving
  let safePath = path.normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[\/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    fs.readFile(filePath, (readErr, content) => {
      if (readErr) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404 File Tidak Ditemukan');
      }
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
    });
  });
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    const ips = getLocalIPv4Addresses();
    console.log('\n============================================================');
    console.log('  SMART BOX HORTIKULTURA - IoT Web Server Aktif!');
    console.log('============================================================');
    console.log(`  Dashboard Lokal : http://localhost:${PORT}`);
    ips.forEach((ip) => {
      console.log(`  ESP32 SERVER_URL: http://${ip.address}:${PORT}/api/telemetry`);
    });
    console.log('============================================================\n');
  });
}

module.exports = server;
