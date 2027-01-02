const store = require('../lib/store');

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

module.exports = async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  try {
    if (req.method === 'GET') {
      const db = await store.getDatabase();
      const limit = Math.min(store.MAX_HISTORY, Math.max(1, Number(req.query?.limit) || 200));
      return res.status(200).json({
        ok: true,
        platform: store.IS_VERCEL ? 'vercel' : 'local',
        total: db.history.length,
        items: db.history.slice(-limit)
      });
    }

    if (req.method === 'POST') {
      const payload = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ ok: false, error: 'Payload harus berupa JSON object' });
      }
      const { record, schemaChanged, wifiUpdateForDevice } = await store.ingestTelemetry(payload);
      const responsePayload = {
        ok: true,
        message: 'Telemetry diterima oleh Smart Box Hortikultura (Vercel Cloud)',
        alert_status: record.alert_status,
        computed_status: record.computed_status,
        schema_updated: schemaChanged,
        id: record.id
      };
      if (wifiUpdateForDevice) {
        responsePayload.wifi_update = wifiUpdateForDevice;
      }
      return res.status(200).json(responsePayload);
    }

    if (req.method === 'DELETE') {
      await store.clearHistory();
      return res.status(200).json({ ok: true, message: 'Riwayat telemetri berhasil dihapus' });
    }

    return res.status(405).json({ ok: false, error: 'Method tidak didukung' });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
};
