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
      return res.status(200).json({
        ok: true,
        platform: store.IS_VERCEL ? 'vercel' : 'local',
        persistentCloudDb: Boolean(store.FIREBASE_DB_URL),
        localIPs: [],
        config: store.sanitizeConfigForClient(db.config)
      });
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const updated = await store.updateConfig(body);
      return res.status(200).json({ ok: true, config: updated });
    }

    return res.status(405).json({ ok: false, error: 'Method tidak didukung' });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
};
