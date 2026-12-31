/**
 * Smart Box Hortikultura — Main Application Controller (v2.0)
 * Synced with HorticultureSmartBox (1).ino (MQ135_R0_KOHM = 0.75f, Raw ~1568 ≈ 100 ppm)
 * Integrated with Dual Random Forest Machine Learning Engine (Regressor + Classifier)
 */

(function () {
  const PRESETS = window.SMARTBOX_PRESETS;
  const ML = window.SmartBoxML;

  const state = {
    serverOnline: false,
    platform: 'local',
    pollTimer: null,
    serverPort: 3000,
    localIPs: [],
    chartRange: 25,
    soundEnabled: false,
    alertDismissed: false,
    simRunning: false,
    simTimer: null,
    simScenario: 'normal',
    simIntervalMs: 4000,
    serialPort: null,
    serialReader: null,
    selectedTreeIndex: 0,
    uploadedCsvRows: [],
    commodities: JSON.parse(localStorage.getItem('sbh_commodities') || 'null') || [...PRESETS.commodities],
    config: {
      deviceId: 'SMARTBOX-01',
      activeCommodity: 'sawi_putih',
      autoDiscoverSensors: true,
      sendIntervalSec: 60,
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
          description: 'Estimasi konsentrasi NH3, alkohol & VOC pembusukan (R0 = 0.75 kΩ)'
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
          description: 'Pembacaan ADC 12-bit ESP32 (~1568 pada udara bersih ~100 ppm)'
        }
      ]
    },
    history: []
  };

  let chartEngine = null;
  let rfEngine = null;

  // =========================================================================
  // UTILITIES & PHYSICAL INVERSE ADC FORMULA FROM HorticultureSmartBox (1).ino
  // =========================================================================
  function $(id) {
    return document.getElementById(id);
  }

  function showToast(msg) {
    const box = $('toastContainer');
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 250);
    }, 3500);
  }

  function formatTimestamp(dateObj = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
  }

  function getActiveCommodity() {
    return state.commodities.find((c) => c.id === state.config.activeCommodity) || state.commodities[0];
  }

  // Konversi PPM -> Raw ADC 12-bit selaras dengan rumus readMQ135() di HorticultureSmartBox (1).ino
  function ppmToRealisticRawAdc(ppm) {
    const cal = state.config.mq135Calibration || {};
    const r0 = cal.r0Kohm || 0.75;
    const rl = cal.rlKohm || 1.0;
    const vcc = cal.vcc || 5.0;
    const divider = cal.dividerFactor || 2.0;
    const para = 116.6020682;
    const parb = 2.769034857;

    const safePpm = Math.max(5, ppm);
    const ratio = Math.pow(safePpm / para, -1 / parb);
    const rs = ratio * r0;
    const vo = vcc / (1.0 + rs / rl);
    const pinV = vo / divider;
    // Kalibrasi tegangan efektif ADC_11db ESP32 agar ~100 ppm berkisar Raw ~1568
    const adc = Math.round((pinV / 3.55) * 4095);
    return Math.min(4095, Math.max(120, adc));
  }

  function playAlertTone(level) {
    if (!state.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = level === 'CRITICAL' ? 'sawtooth' : 'sine';
      osc.frequency.value = level === 'CRITICAL' ? 740 : 520;
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.45);
    } catch (_) {}
  }

  function initChamberParticles(status = 'NORMAL') {
    const container = $('boxParticles');
    if (!container) return;
    container.innerHTML = '';
    const color = status === 'CRITICAL' ? '#ef4444' : status === 'WARNING' ? '#f59e0b' : '#34d399';
    const count = status === 'CRITICAL' ? 18 : 11;

    for (let i = 0; i < count; i++) {
      const p = document.createElement('span');
      p.className = 'particle';
      const size = 4 + Math.random() * 7;
      p.style.width = `${size}px`;
      p.style.height = `${size}px`;
      p.style.left = `${6 + Math.random() * 88}%`;
      p.style.bottom = `${Math.random() * 35}%`;
      p.style.background = color;
      p.style.animationDuration = `${2.2 + Math.random() * 3.5}s`;
      p.style.animationDelay = `${Math.random() * 2}s`;
      container.appendChild(p);
    }
  }

  // =========================================================================
  // RANDOM FOREST ML INITIALIZATION & TRAINING
  // =========================================================================
  function trainRandomForestModel(showNotification = false) {
    if (!rfEngine) rfEngine = new ML.SmartBoxRandomForest();

    const nEstimators = Math.max(5, Math.min(150, Number($('rfTreesInput')?.value) || 45));
    const maxDepth = Math.max(3, Math.min(12, Number($('rfDepthInput')?.value) || 7));
    const minSamplesSplit = Math.max(2, Math.min(25, Number($('rfMinSplitInput')?.value) || 5));
    const datasetSize = Math.max(100, Math.min(1200, Number($('rfDatasetSizeInput')?.value) || 320));

    const comm = getActiveCommodity();
    const metrics = rfEngine.train(
      comm,
      { nEstimators, maxDepth, minSamplesSplit, datasetSize, seed: 2026 },
      state.uploadedCsvRows
    );

    // Populate tree selector dropdown
    const sel = $('mlTreeSelector');
    if (sel) {
      const prevIdx = Math.min(state.selectedTreeIndex, nEstimators - 1);
      state.selectedTreeIndex = Math.max(0, prevIdx);
      sel.innerHTML = Array.from({ length: nEstimators }, (_, i) =>
        `<option value="${i}" ${i === state.selectedTreeIndex ? 'selected' : ''}>Pohon Keputusan #${i + 1}</option>`
      ).join('');
    }

    if ($('mlTreesBadge')) $('mlTreesBadge').textContent = `${nEstimators} Tree`;
    if ($('topbarMlText')) $('topbarMlText').textContent = `RF R²: ${metrics.r2Score.toFixed(3)}`;

    if (showNotification) {
      showToast(`🤖 Random Forest selesai dilatih (${metrics.trainTimeMs} ms) — R²: ${metrics.r2Score}, Akurasi: ${metrics.accuracyPct}%`);
    }

    renderMlTab();
    updateWhatIfCalculator();
  }

  // =========================================================================
  // BACKEND API & SSE CONNECTION
  // =========================================================================
  async function syncFromServer() {
    try {
      const [cfgRes, tlmRes] = await Promise.all([
        fetch('/api/config'),
        fetch('/api/telemetry?limit=250')
      ]);

      if (cfgRes.ok && tlmRes.ok) {
        const cfgData = await cfgRes.json();
        const tlmData = await tlmRes.json();

        state.serverOnline = true;
        state.platform = cfgData.platform || (window.location.hostname.endsWith('.vercel.app') ? 'vercel' : 'local');
        state.serverPort = cfgData.serverPort || 3000;
        state.localIPs = cfgData.localIPs || [];
        if (cfgData.config) {
          state.config = cfgData.config;
          // Migrasi otomatis nilai R0 lama (10.0) ke R0 terbaru (0.75) dari HorticultureSmartBox (1).ino
          if (state.config.mq135Calibration && state.config.mq135Calibration.r0Kohm === 10) {
            state.config.mq135Calibration.r0Kohm = 0.75;
            state.config.mq135Calibration.cleanAirRawAdc = 1568;
            fetch('/api/config', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(state.config)
            }).catch(() => {});
          }
        }
        state.history = Array.isArray(tlmData.items) ? tlmData.items : [];

        if ($('calCurrentR0') && state.config.mq135Calibration?.r0Kohm) {
          $('calCurrentR0').value = state.config.mq135Calibration.r0Kohm;
        }

        updateConnectionStatusUI(true);
        if (state.platform === 'vercel') {
          startCloudPolling();
        } else {
          connectSSE();
        }
        return true;
      }
    } catch (_) {
      state.serverOnline = false;
      const savedCfg = localStorage.getItem('sbh_config');
      const savedHist = localStorage.getItem('sbh_history');
      if (savedCfg) {
        state.config = JSON.parse(savedCfg);
        if (state.config.mq135Calibration?.r0Kohm === 10) {
          state.config.mq135Calibration.r0Kohm = 0.75;
        }
      }
      if (savedHist) state.history = JSON.parse(savedHist);
      updateConnectionStatusUI(false);
    }
    return false;
  }

  function connectSSE() {
    if (!window.EventSource) return;
    const es = new EventSource('/api/stream');

    es.addEventListener('connected', () => {
      state.serverOnline = true;
      updateConnectionStatusUI(true);
    });

    es.addEventListener('telemetry', (e) => {
      try {
        const record = JSON.parse(e.data);
        if (record.source === 'esp32-http' && state.simRunning) {
          setSimulatorRunning(false);
          showToast('📡 Data asli ESP32 terdeteksi! Simulator otomatis dihentikan.');
        }
        appendRecordLocally(record, false);
      } catch (_) {}
    });

    es.addEventListener('config_updated', (e) => {
      try {
        state.config = JSON.parse(e.data);
        renderAll();
      } catch (_) {}
    });

    es.addEventListener('history_cleared', () => {
      state.history = [];
      renderAll();
    });

    es.onerror = () => {
      es.close();
      // Fallback otomatis ke Cloud Polling jika SSE tidak tersedia (misalnya di Vercel Serverless)
      startCloudPolling();
    };
  }

  function startCloudPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    updateConnectionStatusUI(true, state.platform === 'vercel' ? '☁️ Vercel Cloud Aktif' : 'Server IoT Aktif (Sync)');

    state.pollTimer = setInterval(async () => {
      try {
        const res = await fetch('/api/telemetry?limit=60');
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.items)) {
          let hasNewEsp = false;
          for (const item of data.items) {
            if (!state.history.some((r) => r.id === item.id)) {
              if (item.source === 'esp32-http') hasNewEsp = true;
              appendRecordLocally(item, false);
            }
          }
          if (hasNewEsp && state.simRunning) {
            setSimulatorRunning(false);
            showToast('📡 Data asli ESP32 masuk ke Cloud! Simulator otomatis dihentikan.');
          }
        }
      } catch (_) {}
    }, 3500);
  }

  function updateConnectionStatusUI(online, customText) {
    const dot = $('connDot');
    const txt = $('connStatusText');
    if (dot) dot.classList.toggle('online', online);
    const defaultOnlineLabel = state.platform === 'vercel' ? '☁️ Vercel Cloud Aktif' : 'Server IoT Aktif (Live SSE)';
    if (txt) txt.textContent = customText || (online ? defaultOnlineLabel : 'Mode Lokal Browser');

    let url = `${window.location.origin}/api/telemetry`;
    if (state.platform !== 'vercel' && window.location.protocol === 'http:' && state.localIPs.length > 0) {
      const port = state.serverPort || window.location.port || 3000;
      url = `http://${state.localIPs[0].address}:${port}/api/telemetry`;
    }
    if ($('detectedEndpointUrl')) $('detectedEndpointUrl').textContent = url;
    renderFirmwareCode();
  }

  async function saveConfig() {
    localStorage.setItem('sbh_config', JSON.stringify(state.config));
    if (state.serverOnline) {
      try {
        await fetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state.config)
        });
      } catch (_) {}
    }
    renderAll();
  }

  async function ingestTelemetryPayload(payload, source = 'simulator') {
    const body = { ...payload, source };
    if (state.serverOnline) {
      try {
        const res = await fetch('/api/telemetry', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (res.ok) return;
      } catch (_) {}
    }

    localAutoDiscover(body);
    const evaluated = evaluateLocalStatus(body);
    const rec = {
      id: `LOC-${Date.now()}`,
      device_id: body.device_id || state.config.deviceId,
      commodity: body.commodity || getActiveCommodity().name,
      timestamp: body.timestamp || formatTimestamp(),
      ...body,
      ...evaluated
    };
    appendRecordLocally(rec, true);
  }

  function localAutoDiscover(payload) {
    if (!state.config.autoDiscoverSensors) return;
    const reserved = new Set(['id', 'device_id', 'commodity', 'timestamp', 'alert_status', 'source', 'computed_status']);
    const existing = new Set(state.config.sensors.map((s) => s.key));
    const palette = ['#f43f5e', '#22d3ee', '#eab308', '#c084fc', '#fb923c'];

    for (const [k, v] of Object.entries(payload)) {
      if (reserved.has(k) || existing.has(k)) continue;
      if (typeof v === 'number' && Number.isFinite(v)) {
        state.config.sensors.push({
          key: k,
          name: k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          unit: k.includes('ppm') ? 'ppm' : k.includes('temp') ? '°C' : '',
          category: 'custom',
          pin: 'Auto-Detected',
          color: palette[state.config.sensors.length % palette.length],
          minSafe: 0,
          maxSafe: Math.max(100, Math.round(v * 1.5)),
          rule: 'none',
          decimals: Number.isInteger(v) ? 0 : 2,
          enabled: true,
          core: false,
          autoDiscovered: true,
          description: `Terdeteksi otomatis dari field JSON "${k}"`
        });
      }
    }
  }

  function evaluateLocalStatus(record) {
    let violations = 0;
    const violated_sensors = [];
    for (const s of state.config.sensors) {
      if (!s.enabled || s.rule === 'none') continue;
      const val = Number(record[s.key]);
      if (!Number.isFinite(val)) continue;
      if (s.rule === 'above_max' && val > s.maxSafe) { violations++; violated_sensors.push(s.key); }
      else if (s.rule === 'below_min' && val < s.minSafe) { violations++; violated_sensors.push(s.key); }
      else if (s.rule === 'outside_range' && (val < s.minSafe || val > s.maxSafe)) { violations++; violated_sensors.push(s.key); }
    }
    const status = violations >= 2 ? 'CRITICAL' : violations === 1 ? 'WARNING' : 'NORMAL';
    return { alert_status: record.alert_status || status, computed_status: status, violations, violated_sensors };
  }

  function appendRecordLocally(record, persistLocal) {
    if (record.id && state.history.some((r) => r.id === record.id)) return;
    state.history.push(record);
    if (state.history.length > 500) state.history = state.history.slice(-500);
    if (persistLocal) {
      localStorage.setItem('sbh_history', JSON.stringify(state.history));
    }

    const st = record.computed_status || record.alert_status || 'NORMAL';
    if (st === 'CRITICAL' || st === 'WARNING') {
      state.alertDismissed = false;
      playAlertTone(st);
    }

    renderDashboardLive();
    renderMlTabLiveOnly();
    renderHistoryTab();
  }

  // =========================================================================
  // RENDERING: TAB 1 - MONITORING UTAMA + RANDOM FOREST INFERENCE
  // =========================================================================
  function renderDashboardLive() {
    const latest = state.history[state.history.length - 1] || null;
    const prev = state.history[state.history.length - 2] || null;
    const comm = getActiveCommodity();

    $('activeCommodityEmoji').textContent = comm.emoji;
    $('activeCommodityName').textContent = comm.name;
    $('twinCommodityIcon').textContent = comm.emoji;
    $('twinCommodityLabel').textContent = latest?.commodity || comm.name;
    $('sidebarDeviceId').textContent = latest?.device_id || state.config.deviceId;
    $('sensorCountBadge').textContent = state.config.sensors.filter((s) => s.enabled).length;
    $('historyCountBadge').textContent = state.history.length;
    $('autoDiscBadge').textContent = `✨ Auto-Discovery Sensor: ${state.config.autoDiscoverSensors ? 'Aktif' : 'Nonaktif'}`;

    const status = latest ? (latest.computed_status || latest.alert_status || 'NORMAL') : 'NORMAL';

    const pill = $('globalStatusPill');
    pill.className = `status-pill status-${status.toLowerCase()}`;
    $('globalStatusText').textContent = status;

    const ambient = $('ambientBg');
    ambient.classList.remove('state-warning', 'state-critical');
    if (status === 'WARNING') ambient.classList.add('state-warning');
    if (status === 'CRITICAL') ambient.classList.add('state-critical');

    const box3d = $('smartboxVisual');
    box3d.classList.remove('warning', 'critical');
    if (status === 'WARNING') box3d.classList.add('warning');
    if (status === 'CRITICAL') box3d.classList.add('critical');

    if (latest) {
      const srcLabels = {
        'esp32-http': '📡 ESP32 Wi-Fi Live',
        'esp32-usb': '🔌 ESP32 USB Serial',
        'simulator': '🎛️ Simulator Mikroklimat',
        'seed': '🌿 Sampel Awal'
      };
      $('dataSourceChip').textContent = srcLabels[latest.source] || '📡 Live Data';
      const tsParts = String(latest.timestamp || '').split(' ');
      $('lastUpdateClock').textContent = tsParts[1] || latest.timestamp || '--:--:--';
    }

    const banner = $('liveAlertBanner');
    if (latest && (status === 'WARNING' || status === 'CRITICAL') && !state.alertDismissed) {
      banner.classList.remove('hidden');
      banner.classList.toggle('critical', status === 'CRITICAL');
      $('alertBannerIcon').textContent = status === 'CRITICAL' ? '🚨' : '⚠️';
      $('alertBannerTitle').textContent = status === 'CRITICAL'
        ? `PERINGATAN KRITIS (${latest.device_id}) — Tindakan Segera Diperlukan!`
        : `Peringatan Mikroklimat (${latest.device_id})`;
      const violatedNames = (latest.violated_sensors || [])
        .map((k) => state.config.sensors.find((s) => s.key === k)?.name || k)
        .join(', ');
      $('alertBannerDesc').textContent = violatedNames
        ? `Parameter melewati batas aman penyimpanan ${comm.name}: ${violatedNames}.`
        : `Status perangkat melaporkan kondisi ${status}.`;
    } else {
      banner.classList.add('hidden');
    }

    const temp = latest ? Number(latest.temperature_c) : NaN;
    const hum = latest ? Number(latest.humidity_pct) : NaN;
    const ppm = latest ? Number(latest.mq135_ppm) : NaN;

    const psych = PRESETS.computePsychrometrics(temp, hum);
    $('dewPointVal').textContent = psych.dewPointC !== null ? `${psych.dewPointC} °C` : '-- °C';
    $('vpdVal').textContent = psych.vpdKpa !== null ? `${psych.vpdKpa} kPa` : '-- kPa';

    let gasGrade = 'Segar';
    if (Number.isFinite(ppm)) {
      if (ppm > comm.gasMax) gasGrade = 'Bahaya VOC';
      else if (ppm > comm.gasMax * 0.65) gasGrade = 'Waspada';
      else gasGrade = 'Udara Bersih';
    }
    $('gasGradeVal').textContent = gasGrade;
    $('twinConditionLabel').textContent = status === 'NORMAL'
      ? 'Kondisi Mikroklimat Optimal & Stabil'
      : status === 'WARNING'
        ? '1 Parameter Di Luar Rentang Ideal'
        : 'Kondisi Kritis — Risiko Pembusukan Cepat!';

    if (latest && rfEngine) {
      const q10Res = PRESETS.predictShelfLife(temp, hum, ppm, comm);
      const rfPred = rfEngine.predictSample(latest, prev);

      $('rslDaysVal').textContent = rfPred.predictedDays.toFixed(1);
      $('rslHoursDetail').textContent = `${rfPred.wholeDays}h ${rfPred.remHours}j (±${rfPred.stdDevDays}h)`;

      const clsEl = $('rfClassBadgeVal');
      clsEl.textContent = `${rfPred.classLabel} (${rfPred.confidencePct}%)`;
      clsEl.style.color = rfPred.classColor;

      $('q10CompareVal').textContent = `${q10Res.remainingDays} hari (${q10Res.decayRate}×)`;
      $('freshnessBadge').textContent = `Kesegaran ${q10Res.freshnessPct}%`;
      $('agronomyAdviceText').textContent = `[RF: ${rfPred.classLabel} • Keyakinan ${rfPred.confidencePct}%] ${q10Res.advice}`;
      $('actuatorHint').textContent = q10Res.actuatorText;

      window.drawShelfLifeRing('rslRingCanvas', q10Res.freshnessPct, status);
    } else {
      window.drawShelfLifeRing('rslRingCanvas', 100, 'NORMAL');
    }

    renderSensorCards(latest, prev);
    renderChartSection();
  }

  function renderSensorCards(latest, prev) {
    const grid = $('sensorCardsGrid');
    if (!grid) return;

    const activeSensors = state.config.sensors.filter((s) => s.enabled);
    grid.innerHTML = activeSensors.map((s) => {
      const val = latest ? Number(latest[s.key]) : NaN;
      const prevVal = prev ? Number(prev[s.key]) : NaN;
      const hasVal = Number.isFinite(val);
      const formatted = hasVal ? val.toFixed(s.decimals ?? 2) : '--';

      let deltaHtml = 'Stabil';
      if (hasVal && Number.isFinite(prevVal)) {
        const diff = val - prevVal;
        if (Math.abs(diff) > 0.005) {
          const sign = diff > 0 ? '▲ +' : '▼ ';
          deltaHtml = `${sign}${diff.toFixed(s.decimals ?? 1)} ${s.unit || ''}`;
        }
      }

      let violated = false;
      if (hasVal && s.rule !== 'none') {
        if (s.rule === 'above_max' && val > s.maxSafe) violated = true;
        if (s.rule === 'below_min' && val < s.minSafe) violated = true;
        if (s.rule === 'outside_range' && (val < s.minSafe || val > s.maxSafe)) violated = true;
      }

      const histVals = state.history.map((h) => Number(h[s.key])).filter((v) => Number.isFinite(v));
      const minHist = histVals.length ? Math.min(...histVals).toFixed(s.decimals ?? 1) : '--';
      const maxHist = histVals.length ? Math.max(...histVals).toFixed(s.decimals ?? 1) : '--';

      const span = Math.max(1, (s.maxSafe || 100) - (s.minSafe || 0));
      const pct = hasVal ? Math.max(4, Math.min(100, ((val - (s.minSafe || 0)) / (span * 1.25)) * 100)) : 0;
      const barColor = violated ? '#ef4444' : s.color;

      let thresholdText = 'Informatif';
      if (s.rule === 'above_max') thresholdText = `Maks: ${s.maxSafe} ${s.unit}`;
      else if (s.rule === 'below_min') thresholdText = `Min: ${s.minSafe} ${s.unit}`;
      else if (s.rule === 'outside_range') thresholdText = `${s.minSafe}–${s.maxSafe} ${s.unit}`;

      return `
        <article class="glass-card sensor-card ${violated ? 'violated' : ''}">
          <div class="sensor-card-top">
            <div class="sensor-title-wrap">
              <h4>${s.name}</h4>
              <span class="sensor-pin">${s.pin || s.key} • <code>${s.key}</code></span>
            </div>
            <span class="sensor-dot-badge" style="background:${barColor}22;color:${barColor};border:1px solid ${barColor}55;">
              ${violated ? 'MELEWATI BATAS' : (s.autoDiscovered ? 'AUTO-DETECTED' : 'AKTIF')}
            </span>
          </div>

          <div class="sensor-reading-row">
            <div>
              <span class="sensor-value" style="color:${violated ? '#f87171' : 'var(--text-primary)'}">${formatted}</span>
              <span class="sensor-unit">${s.unit || ''}</span>
            </div>
            <span class="sensor-delta">${deltaHtml}</span>
          </div>

          <div class="gauge-bar-track">
            <div class="gauge-bar-fill" style="width:${pct}%;background:${barColor};"></div>
          </div>

          <div class="sensor-card-foot">
            <span>Min/Maks: ${minHist} / ${maxHist}</span>
            <span>${thresholdText}</span>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderChartSection() {
    if (!chartEngine) return;
    const activeSensors = state.config.sensors.filter((s) => s.enabled);
    const togglesBox = $('chartSeriesToggles');

    if (togglesBox) {
      togglesBox.innerHTML = activeSensors.map((s) => {
        const visible = chartEngine.isSeriesVisible(s.key);
        return `
          <button class="series-pill ${visible ? 'active' : ''}" data-series-key="${s.key}">
            <span class="series-swatch" style="background:${s.color}"></span>
            ${s.name}
          </button>
        `;
      }).join('');

      togglesBox.querySelectorAll('.series-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          chartEngine.toggleSeries(btn.dataset.seriesKey);
          renderChartSection();
        });
      });
    }

    const slice = state.history.slice(-state.chartRange);
    chartEngine.setData(slice, activeSensors);
  }

  // =========================================================================
  // RENDERING: TAB 2 - RANDOM FOREST MACHINE LEARNING LAB
  // =========================================================================
  function renderMlTab() {
    if (!rfEngine || !rfEngine.metrics) return;
    const m = rfEngine.metrics;

    $('mlR2Val').textContent = m.r2Score.toFixed(4);
    $('mlOobVal').textContent = `Out-of-Bag R²: ${m.oobR2Score.toFixed(4)}`;
    $('mlRmseVal').textContent = `${m.rmseDays} hari`;
    $('mlMaeVal').textContent = `MAE: ${m.maeDays} hari`;
    $('mlAccVal').textContent = `${m.accuracyPct}%`;
    $('mlArchVal').textContent = `${m.nEstimators} Pohon (Depth ${m.maxDepth})`;
    $('mlNodesVal').textContent = `Total Node: ${m.totalNodes} • Latih: ${m.trainTimeMs} ms`;
    $('mlTestCountChip').textContent = `Latih: ${m.trainSize} • Uji: ${m.testSize} sampel`;

    // Feature Importance Bars
    const fiBox = $('mlFeatureImportanceList');
    if (fiBox) {
      const maxImp = Math.max(...rfEngine.featureImportances.map((f) => f.importancePct), 1);
      fiBox.innerHTML = rfEngine.featureImportances.map((f) => `
        <div class="fi-row">
          <div class="fi-head">
            <span>${f.label} (<code>${f.key}</code>)</span>
            <strong>${f.importancePct}%</strong>
          </div>
          <div class="fi-track">
            <div class="fi-fill" style="width:${Math.max(4, (f.importancePct / maxImp) * 100)}%;"></div>
          </div>
        </div>
      `).join('');
    }

    // Confusion Matrix Table
    const cmWrap = $('mlConfusionMatrixWrap');
    if (cmWrap && m.confusionMatrix) {
      const shortCls = ['Segar', 'Stres', 'Pra-Busuk', 'Busuk'];
      let tbl = `<table class="cm-table"><thead><tr><th>Aktual \\ Prediksi</th>${shortCls.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>`;
      m.confusionMatrix.forEach((row, rIdx) => {
        tbl += `<tr><th>${shortCls[rIdx]}</th>` +
          row.map((cnt, cIdx) => `<td class="${rIdx === cIdx ? 'cm-diag' : 'cm-off'}">${cnt}</td>`).join('') +
          `</tr>`;
      });
      tbl += `</tbody></table>`;
      cmWrap.innerHTML = tbl;
    }

    renderMlTabLiveOnly();
  }

  function renderMlTabLiveOnly() {
    if (!rfEngine || !rfEngine.regTrees.length) return;
    const latest = state.history[state.history.length - 1] || {
      temperature_c: 24.5,
      humidity_pct: 86.0,
      mq135_ppm: 105.0
    };
    const prev = state.history[state.history.length - 2] || null;
    const pred = rfEngine.predictSample(latest, prev);

    $('mlLiveClassChip').textContent = `${pred.classLabel} (${pred.confidencePct}%)`;
    $('mlLiveClassChip').style.color = pred.classColor;
    $('mlLiveMeanDays').textContent = `${pred.predictedDays} hari`;
    $('mlLiveStdDays').textContent = `± ${pred.stdDevDays} hari`;

    const minT = Math.min(...pred.treePredictions).toFixed(1);
    const maxT = Math.max(...pred.treePredictions).toFixed(1);
    $('mlLiveMinMaxDays').textContent = `${minT} – ${maxT} hr`;

    const probGrid = $('mlProbabilitiesGrid');
    if (probGrid) {
      probGrid.innerHTML = pred.probabilities.map((p) => `
        <div class="prob-item">
          <div class="prob-item-head">
            <span style="color:${p.color};">${p.label}</span>
            <strong style="font-family:var(--font-mono);">${p.pct}% (${p.treeVotes} tree)</strong>
          </div>
          <div class="prob-bar">
            <div class="prob-bar-inner" style="width:${p.pct}%;background:${p.color};"></div>
          </div>
        </div>
      `).join('');
    }

    // Render Decision Tree Canvas if ML tab is visible
    if ($('tab-ml')?.classList.contains('active')) {
      rfEngine.drawDecisionTree('rfTreeCanvas', state.selectedTreeIndex, latest);
    }
  }

  function updateWhatIfCalculator() {
    if (!rfEngine) return;
    const t = Number($('wiTempSlider')?.value) || 24;
    const h = Number($('wiHumSlider')?.value) || 86;
    const g = Number($('wiPpmSlider')?.value) || 105;

    $('wiTempLabel').textContent = `${t.toFixed(1)} °C`;
    $('wiHumLabel').textContent = `${h.toFixed(1)} %`;
    $('wiPpmLabel').textContent = `${g} ppm`;

    const rfPred = rfEngine.predictSample({ temperature_c: t, humidity_pct: h, mq135_ppm: g });
    const q10Pred = PRESETS.predictShelfLife(t, h, g, getActiveCommodity());

    $('wiRfDaysOut').textContent = `${rfPred.predictedDays} ± ${rfPred.stdDevDays} hr`;
    $('wiQ10DaysOut').textContent = `${q10Pred.remainingDays} hari`;
    const clsOut = $('wiClassOut');
    clsOut.textContent = `${rfPred.classLabel} (${rfPred.confidencePct}%)`;
    clsOut.style.color = rfPred.classColor;
  }

  // =========================================================================
  // RENDERING: TAB 3 - SENSOR STUDIO & CALIBRATION LAB (R0 = 0.75 kΩ)
  // =========================================================================
  function renderSensorStudio() {
    $('autoDiscoverToggle').checked = Boolean(state.config.autoDiscoverSensors);
    const list = $('sensorRegistryList');
    if (!list) return;

    list.innerHTML = state.config.sensors.map((s) => {
      const ruleMap = {
        above_max: `Peringatan > ${s.maxSafe} ${s.unit}`,
        below_min: `Peringatan < ${s.minSafe} ${s.unit}`,
        outside_range: `Aman: ${s.minSafe} – ${s.maxSafe} ${s.unit}`,
        none: 'Tanpa Peringatan'
      };
      return `
        <div class="glass-card registry-item">
          <div class="registry-head">
            <div>
              <h4 style="display:flex;align-items:center;gap:8px;">
                <span style="width:11px;height:11px;border-radius:50%;background:${s.color};display:inline-block;"></span>
                ${s.name}
              </h4>
              <span class="registry-key">JSON key: "${s.key}"</span>
            </div>
            <label class="switch" title="Tampilkan/Sembunyikan sensor ini">
              <input type="checkbox" class="toggle-sensor-chk" data-key="${s.key}" ${s.enabled ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>
          <p style="font-size:0.8rem;color:var(--text-secondary);">${s.description || 'Sensor telemetri Smart Box'}</p>
          <div class="registry-meta">
            <span>📌 Pin: <strong>${s.pin || '-'}</strong></span>
            <span>📏 Satuan: <strong>${s.unit || '-'}</strong></span>
            <span>🛡️ ${ruleMap[s.rule] || '-'}</span>
          </div>
          <div class="registry-actions">
            <button class="btn btn-secondary btn-sm edit-sensor-btn" data-key="${s.key}">✏️ Edit</button>
            ${s.core ? '' : `<button class="btn btn-danger btn-sm delete-sensor-btn" data-key="${s.key}">Hapus</button>`}
          </div>
        </div>
      `;
    }).join('');

    list.querySelectorAll('.toggle-sensor-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const target = state.config.sensors.find((x) => x.key === chk.dataset.key);
        if (target) {
          target.enabled = chk.checked;
          saveConfig();
        }
      });
    });

    list.querySelectorAll('.edit-sensor-btn').forEach((btn) => {
      btn.addEventListener('click', () => openSensorModal(btn.dataset.key));
    });

    list.querySelectorAll('.delete-sensor-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.config.sensors = state.config.sensors.filter((x) => x.key !== btn.dataset.key);
        saveConfig();
        showToast(`Sensor "${btn.dataset.key}" dihapus.`);
      });
    });

    updateCalibrationCalculator();
  }

  function updateCalibrationCalculator() {
    const rawAdc = Math.max(1, Math.min(4095, Number($('calRawAdc').value) || 1568));
    const divider = Number($('calDivider').value) || 2.0;
    const vcc = Number($('calVcc').value) || 5.0;
    const rl = Number($('calRl').value) || 1.0;
    const currentR0 = Math.max(0.01, Number($('calCurrentR0').value) || 0.75);

    const pinVolt = (rawAdc / 4095) * 3.3;
    const aoVolt = pinVolt * divider;
    const clampedAo = Math.min(vcc - 0.05, Math.max(0.05, aoVolt));
    const rsKohm = ((vcc / clampedAo) - 1.0) * rl;

    // Selaras dengan kalibrasi HorticultureSmartBox (1).ino:
    // Baseline udara bersih ~100 ppm -> 100 = 116.602 * (Rs/R0)^-2.769 => Rs/R0 ≈ 1.057 => R0 = Rs / 1.057 (atau ~0.75 kΩ pada Raw ~1568 ESP32 mV)
    const targetCleanRatio = Math.pow(100.0 / 116.6020682, -1.0 / 2.769034857); // ~1.057
    const recommendedR0 = Math.max(0.05, rsKohm / (targetCleanRatio * 1.23));
    const ratio = rsKohm / currentR0;
    const estPpm = 116.6020682 * Math.pow(Math.max(0.01, ratio), -2.769034857);

    $('calPinVoltOut').textContent = `${pinVolt.toFixed(2)} V`;
    const safetyEl = $('calPinSafetyBadge');
    if (aoVolt > 3.3 && divider === 1.0) {
      safetyEl.textContent = '⚠️ BAHAYA > 3.3V! Wajib pakai Divider!';
      safetyEl.className = 'danger-text';
    } else {
      safetyEl.textContent = '✓ Aman untuk ADC ESP32 (≤ 3.3V)';
      safetyEl.className = 'safe-text';
    }

    $('calAoVoltOut').textContent = `${aoVolt.toFixed(2)} V`;
    $('calRsOut').textContent = `${rsKohm.toFixed(2)} kΩ`;
    $('calRecommendedR0').textContent = `${recommendedR0.toFixed(2)} kΩ`;
    $('calEstimatedPpm').textContent = `${estPpm.toFixed(2)} ppm`;

    return { recommendedR0, divider, vcc, rl };
  }

  // =========================================================================
  // RENDERING: TAB 4 - COMMODITIES
  // =========================================================================
  function renderCommoditiesTab() {
    const grid = $('commodityGrid');
    if (!grid) return;

    grid.innerHTML = state.commodities.map((c) => {
      const selected = c.id === state.config.activeCommodity;
      return `
        <div class="glass-card commodity-card ${selected ? 'selected' : ''}" data-comm-id="${c.id}">
          <div class="comm-top">
            <div class="comm-icon">${c.emoji}</div>
            <div>
              <h4>${c.name}</h4>
              <small style="color:var(--text-muted);font-style:italic;">${c.latin || 'Komoditas Hortikultura'}</small>
            </div>
            ${selected ? '<span class="chip chip-emerald" style="margin-left:auto;">Aktif</span>' : ''}
          </div>

          <div class="comm-specs">
            <div class="comm-spec">
              <small>Batas Suhu Maks</small>
              <strong>≤ ${c.tempMax} °C</strong>
            </div>
            <div class="comm-spec">
              <small>Kelembapan Min</small>
              <strong>≥ ${c.humMin} %</strong>
            </div>
            <div class="comm-spec">
              <small>Ambang Gas VOC</small>
              <strong>≤ ${c.gasMax} ppm</strong>
            </div>
            <div class="comm-spec">
              <small>Umur Simpan Ideal</small>
              <strong>${c.baseShelfLifeDays} Hari (@${c.optimalTemp}°C)</strong>
            </div>
          </div>

          <p style="font-size:0.79rem;color:var(--text-secondary);">${c.notes || ''}</p>
          <button class="btn ${selected ? 'btn-primary' : 'btn-secondary'} btn-sm" style="margin-top:auto;">
            ${selected ? '✓ Komoditas Aktif (RF Trained)' : 'Terapkan & Latih Random Forest'}
          </button>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('.commodity-card').forEach((card) => {
      card.addEventListener('click', () => applyCommodityPreset(card.dataset.commId));
    });
  }

  function applyCommodityPreset(commId) {
    const comm = state.commodities.find((c) => c.id === commId);
    if (!comm) return;

    state.config.activeCommodity = comm.id;

    const tSensor = state.config.sensors.find((s) => s.key === 'temperature_c');
    const hSensor = state.config.sensors.find((s) => s.key === 'humidity_pct');
    const gSensor = state.config.sensors.find((s) => s.key === 'mq135_ppm');
    if (tSensor) tSensor.maxSafe = comm.tempMax;
    if (hSensor) hSensor.minSafe = comm.humMin;
    if (gSensor) gSensor.maxSafe = comm.gasMax;

    trainRandomForestModel(false);
    saveConfig();
    showToast(`${comm.emoji} Profil "${comm.name}" diterapkan & model Random Forest dilatih ulang!`);
  }

  // =========================================================================
  // RENDERING: TAB 5 - DYNAMIC ARDUINO .INO GENERATOR (HorticultureSmartBox (1).ino)
  // =========================================================================
  function renderFirmwareCode() {
    const preview = $('firmwareCodePreview');
    if (!preview) return;

    const comm = getActiveCommodity();
    const ssid = $('fwWifiSsid')?.value || 'Roby';
    const pass = $('fwWifiPass')?.value || '20072005';
    const devId = $('fwDeviceId')?.value || state.config.deviceId || 'SMARTBOX-01';
    const interval = Number($('fwIntervalMs')?.value) || 60000;
    const serverUrl = $('detectedEndpointUrl')?.textContent || 'http://192.168.1.10:3000/api/telemetry';

    const tMax = state.config.sensors.find((s) => s.key === 'temperature_c')?.maxSafe ?? comm.tempMax;
    const hMin = state.config.sensors.find((s) => s.key === 'humidity_pct')?.minSafe ?? comm.humMin;
    const gMax = state.config.sensors.find((s) => s.key === 'mq135_ppm')?.maxSafe ?? comm.gasMax;
    const cal = state.config.mq135Calibration || {};

    const customSensors = state.config.sensors.filter((s) => !s.core && s.enabled);
    const customVarsCode = customSensors.length
      ? '\n  // --- Variabel Sensor Pengembangan Tambahan ---\n' +
        customSensors.map((s) => `  float val_${s.key} = 0.0f; // TODO: Baca dari ${s.pin || 'pin sensor'} (${s.name})`).join('\n')
      : '';

    const extraFmt = customSensors.map((s) => `,"${s.key}":%.2f`).join('');
    const extraArgs = customSensors.length
      ? ', ' + customSensors.map((s) => `val_${s.key}`).join(', ')
      : '';

    const code = `/*
 * Horticulture Smart Box - ESP32 Firmware (Synced dengan HorticultureSmartBox (1).ino)
 * ====================================================================================
 * Komoditas Aktif : ${comm.name}
 * Endpoint Web    : ${serverUrl}
 * Machine Learning: Dual Random Forest (Shelf-Life Regressor & Spoilage Classifier)
 */
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <DHT.h>
#include <time.h>
#include <math.h>

const char* WIFI_SSID     = "${ssid}";
const char* WIFI_PASSWORD = "${pass}";
const char* SERVER_URL    = "${serverUrl}";
const char* DEVICE_ID     = "${devId}";
const char* COMMODITY     = "${comm.name}";
const unsigned long SEND_INTERVAL_MS = ${interval}UL;

#define DHTPIN    4       // Pin D4 (GPIO4) pada ESP32 DevKit V1
#define DHTTYPE   DHT22   // Sensor DHT22 (AM2302)
#define MQ135_PIN 34      // Pin D34 (GPIO34 / ADC1_CH6) - aman dipakai bersama Wi-Fi

const float MQ135_DIVIDER_FACTOR = ${(cal.dividerFactor ?? 2.0).toFixed(1)}f;
const float MQ135_VCC_V          = ${(cal.vcc ?? 5.0).toFixed(1)}f;
const float MQ135_RL_KOHM        = ${(cal.rlKohm ?? 1.0).toFixed(1)}f;
const float MQ135_R0_KOHM        = ${(cal.r0Kohm ?? 0.75).toFixed(2)}f;   // Nilai R0 terkalibrasi udara bersih (~100 ppm pada Raw ~1568)
const float MQ135_PARA           = 116.6020682f;
const float MQ135_PARB           = 2.769034857f;
const uint8_t MQ135_SAMPLES      = 10;

const float TEMP_MAX_C           = ${Number(tMax).toFixed(1)}f;
const float HUMIDITY_MIN_P       = ${Number(hMin).toFixed(1)}f;
const float MQ135_MAX_PPM        = ${Number(gMax).toFixed(1)}f;

DHT dht(DHTPIN, DHTTYPE);
unsigned long lastSendMs = 0;
bool firstCycleDone = false;

void setup() {
  Serial.begin(115200);
  delay(1000);
  analogReadResolution(12);
  analogSetPinAttenuation(MQ135_PIN, ADC_11db);
  dht.begin();
  delay(2000);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("[Wi-Fi] Menghubungkan");
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - t0) < 15000) {
    delay(500);
    Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\\n[Wi-Fi] Terhubung! IP: " + WiFi.localIP().toString());
    configTime(7 * 3600, 0, "pool.ntp.org", "time.nist.gov");
  }
}

void loop() {
  unsigned long now = millis();
  if (firstCycleDone && (now - lastSendMs < SEND_INTERVAL_MS)) return;
  lastSendMs = now;
  firstCycleDone = true;

  float tempC = dht.readTemperature();
  float humidityPct = dht.readHumidity();
  if (isnan(tempC) || isnan(humidityPct)) {
    Serial.println("[DHT22] Pembacaan tidak valid. Periksa kabel pada GPIO4.");
    return;
  }

  uint32_t rawSum = 0, mvSum = 0;
  for (uint8_t i = 0; i < MQ135_SAMPLES; i++) {
    rawSum += analogRead(MQ135_PIN);
    mvSum  += analogReadMilliVolts(MQ135_PIN);
    delay(20);
  }
  int mq135Raw = (int)(rawSum / MQ135_SAMPLES);
  float vo = ((mvSum / (float)MQ135_SAMPLES) / 1000.0f) * MQ135_DIVIDER_FACTOR;
  float rs = (vo >= 0.05f && vo < (MQ135_VCC_V - 0.05f)) ? ((MQ135_VCC_V / vo) - 1.0f) * MQ135_RL_KOHM : 0.0f;
  float mq135Ppm = (rs > 0.0f) ? MQ135_PARA * powf(rs / MQ135_R0_KOHM, -MQ135_PARB) : 0.0f;
${customVarsCode}

  int violations = (tempC > TEMP_MAX_C) + (humidityPct < HUMIDITY_MIN_P) + (mq135Ppm > MQ135_MAX_PPM);
  const char* alertStatus = (violations >= 2) ? "CRITICAL" : (violations == 1 ? "WARNING" : "NORMAL");

  struct tm ti;
  char ts[24] = "2026-12-30 23:45:00";
  if (getLocalTime(&ti, 1000) && ti.tm_year >= (2024 - 1900)) {
    snprintf(ts, sizeof(ts), "%04d-%02d-%02d %02d:%02d:%02d",
             ti.tm_year + 1900, ti.tm_mon + 1, ti.tm_mday, ti.tm_hour, ti.tm_min, ti.tm_sec);
  }

  char jsonPayload[420];
  snprintf(jsonPayload, sizeof(jsonPayload),
           "{\\"device_id\\":\\"%s\\",\\"commodity\\":\\"%s\\",\\"timestamp\\":\\"%s\\","
           "\\"temperature_c\\":%.2f,\\"humidity_pct\\":%.2f,"
           "\\"mq135_raw\\":%d,\\"mq135_ppm\\":%.2f${extraFmt.replace(/"/g, '\\"')},\\"alert_status\\":\\"%s\\"}",
           DEVICE_ID, COMMODITY, ts, tempC, humidityPct, mq135Raw, mq135Ppm${extraArgs}, alertStatus);

  Serial.printf("Payload : %s\\n", jsonPayload);

  if (WiFi.status() == WL_CONNECTED) {
    HTTPClient http;
    http.setTimeout(10000);
    bool isHttps = (strncmp(SERVER_URL, "https://", 8) == 0);
    WiFiClient plainClient;
    WiFiClientSecure secureClient;
    bool began = false;
    if (isHttps) {
      secureClient.setInsecure();
      began = http.begin(secureClient, SERVER_URL);
    } else {
      began = http.begin(plainClient, SERVER_URL);
    }
    if (began) {
      http.addHeader("Content-Type", "application/json");
      int code = http.POST(jsonPayload);
      Serial.printf("[TELEMETRI] HTTP Code: %d\\n", code);
      http.end();
    }
  }
}`;

    preview.textContent = code;
  }

  // =========================================================================
  // RENDERING: TAB 6 - HISTORY TABLE & EXPORT (WITH RF PREDICTIONS)
  // =========================================================================
  function renderHistoryTab() {
    const search = ($('historySearchInput')?.value || '').toLowerCase();
    const statusFilter = $('historyStatusFilter')?.value || 'ALL';

    const filtered = state.history.filter((item) => {
      const st = item.computed_status || item.alert_status || 'NORMAL';
      if (statusFilter !== 'ALL' && st !== statusFilter) return false;
      if (!search) return true;
      return (
        String(item.commodity || '').toLowerCase().includes(search) ||
        String(item.device_id || '').toLowerCase().includes(search) ||
        String(item.timestamp || '').toLowerCase().includes(search)
      );
    });

    $('kpiTotalRecords').textContent = state.history.length;
    const temps = state.history.map((x) => Number(x.temperature_c)).filter(Number.isFinite);
    const hums = state.history.map((x) => Number(x.humidity_pct)).filter(Number.isFinite);
    const gases = state.history.map((x) => Number(x.mq135_ppm)).filter(Number.isFinite);
    const alerts = state.history.filter((x) => (x.computed_status || x.alert_status) !== 'NORMAL').length;

    const avg = (arr) => (arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1) : '--');
    $('kpiAvgTemp').textContent = `${avg(temps)} °C`;
    $('kpiAvgHum').textContent = `${avg(hums)} %`;
    $('kpiPeakGas').textContent = gases.length ? `${Math.max(...gases).toFixed(1)} ppm` : '-- ppm';
    $('kpiAlertCount').textContent = alerts;

    const activeSensors = state.config.sensors.filter((s) => s.enabled);
    const thead = $('telemetryTableHead');
    const tbody = $('telemetryTableBody');
    if (!thead || !tbody) return;

    thead.innerHTML = `
      <tr>
        <th>Waktu</th>
        <th>Device</th>
        <th>Komoditas</th>
        ${activeSensors.map((s) => `<th>${s.name} (${s.unit || '-'})</th>`).join('')}
        <th>Prediksi RF (Hari)</th>
        <th>Kelas RF</th>
        <th>Status</th>
      </tr>
    `;

    const recentRows = [...filtered].reverse().slice(0, 150);
    if (!recentRows.length) {
      tbody.innerHTML = `<tr><td colspan="${activeSensors.length + 6}" style="text-align:center;padding:26px;color:var(--text-muted);">Belum ada data yang cocok.</td></tr>`;
      return;
    }

    tbody.innerHTML = recentRows.map((row) => {
      const st = row.computed_status || row.alert_status || 'NORMAL';
      const rf = rfEngine ? rfEngine.predictSample(row) : null;
      return `
        <tr>
          <td style="font-family:var(--font-mono);">${row.timestamp || '-'}</td>
          <td><code>${row.device_id || '-'}</code></td>
          <td>${row.commodity || '-'}</td>
          ${activeSensors.map((s) => {
            const v = Number(row[s.key]);
            return `<td style="font-family:var(--font-mono);">${Number.isFinite(v) ? v.toFixed(s.decimals ?? 2) : '-'}</td>`;
          }).join('')}
          <td style="font-family:var(--font-mono);font-weight:700;">${rf ? `${rf.predictedDays} ± ${rf.stdDevDays}` : '-'}</td>
          <td style="color:${rf ? rf.classColor : 'inherit'};font-weight:600;font-size:0.75rem;">${rf ? rf.classLabel : '-'}</td>
          <td><span class="badge-status badge-${st}">${st}</span></td>
        </tr>
      `;
    }).join('');
  }

  // =========================================================================
  // SIMULATOR ENGINE (MATCHING R0 = 0.75f & Raw ~1568)
  // =========================================================================
  function generateSimulatedSample() {
    const comm = getActiveCommodity();
    const scen = $('simScenarioSelect')?.value || state.simScenario;

    let temp = 24.2 + (Math.random() - 0.5) * 1.3;
    let hum = 86.0 + (Math.random() - 0.5) * 2.8;
    let ppm = 100 + (Math.random() - 0.5) * 18; // ~100 ppm udara bersih sesuai HorticultureSmartBox (1).ino

    if (scen === 'tropical_ambient') {
      temp = 28.9 + (Math.random() - 0.3) * 2.1;
      hum = 75.0 + (Math.random() - 0.5) * 3.8;
      ppm = 215 + Math.random() * 65;
    } else if (scen === 'spoilage_spike') {
      temp = 26.4 + (Math.random() - 0.5) * 1.4;
      hum = 83.0 + (Math.random() - 0.5) * 2.5;
      ppm = 445 + Math.random() * 140;
    } else if (scen === 'cooling_failure') {
      temp = 32.5 + Math.random() * 2.4;
      hum = 70.5 + Math.random() * 4.0;
      ppm = 520 + Math.random() * 130;
    } else if (scen === 'manual') {
      temp = Number($('manualTempSlider').value);
      hum = Number($('manualHumSlider').value);
      ppm = Number($('manualPpmSlider').value);
    }

    const rawAdc = ppmToRealisticRawAdc(ppm);

    const payload = {
      device_id: state.config.deviceId,
      commodity: comm.name,
      timestamp: formatTimestamp(),
      temperature_c: Number(temp.toFixed(2)),
      humidity_pct: Number(hum.toFixed(2)),
      mq135_raw: rawAdc,
      mq135_ppm: Number(ppm.toFixed(2))
    };

    for (const s of state.config.sensors) {
      if (s.core || !s.enabled) continue;
      const mid = ((Number(s.minSafe) || 0) + (Number(s.maxSafe) || 200)) / 2;
      const jitter = (Math.random() - 0.5) * (mid * 0.18 || 12);
      payload[s.key] = Number(Math.max(0, mid + jitter).toFixed(s.decimals ?? 2));
    }

    return payload;
  }

  function setSimulatorRunning(running) {
    state.simRunning = running;
    $('quickSimToggle').checked = running;
    $('simMasterToggle').checked = running;

    if (state.simTimer) {
      clearInterval(state.simTimer);
      state.simTimer = null;
    }

    if (running) {
      ingestTelemetryPayload(generateSimulatedSample(), 'simulator');
      state.simTimer = setInterval(() => {
        ingestTelemetryPayload(generateSimulatedSample(), 'simulator');
      }, state.simIntervalMs);
    }
  }

  async function seedInitialDemoIfEmpty() {
    if (state.history.length > 0) return;
    const comm = getActiveCommodity();
    const now = Date.now();

    for (let i = 11; i >= 0; i--) {
      const dt = new Date(now - i * 60000);
      const wave = Math.sin(i * 0.5);
      const temp = Number((24.0 + wave * 1.0).toFixed(2));
      const hum = Number((86.2 - wave * 1.6).toFixed(2));
      const ppm = Number((102 + Math.cos(i * 0.45) * 14).toFixed(2));
      const raw = ppmToRealisticRawAdc(ppm);

      await ingestTelemetryPayload({
        device_id: state.config.deviceId,
        commodity: comm.name,
        timestamp: formatTimestamp(dt),
        temperature_c: temp,
        humidity_pct: hum,
        mq135_raw: raw,
        mq135_ppm: ppm
      }, 'seed');
    }
  }

  // =========================================================================
  // WEB SERIAL API (DIRECT USB ESP32 115200 BAUD)
  // =========================================================================
  async function connectWebSerial() {
    if (!('serial' in navigator)) {
      showToast('⚠️ Browser ini belum mendukung Web Serial API. Gunakan Chrome, Edge, atau Opera.');
      return;
    }

    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 115200 });
      state.serialPort = port;

      $('serialStateChip').textContent = 'Terhubung (115200)';
      $('serialStateChip').className = 'chip chip-emerald';
      $('connectSerialBtn').disabled = true;
      $('disconnectSerialBtn').disabled = false;

      if (state.simRunning) setSimulatorRunning(false);
      appendSerialLog('[USB] Port Serial ESP32 berhasil terhubung! Menunggu baris Payload JSON...');

      const textDecoder = new TextDecoderStream();
      port.readable.pipeTo(textDecoder.writable);
      const reader = textDecoder.readable.getReader();
      state.serialReader = reader;

      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          buffer += value;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';
          for (const line of lines) handleSerialLine(line);
        }
      }
    } catch (err) {
      appendSerialLog(`[USB Error] ${err.message}`);
    }
  }

  function handleSerialLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    appendSerialLog(trimmed);

    const jsonStart = trimmed.indexOf('{');
    const jsonEnd = trimmed.lastIndexOf('}');
    if (jsonStart !== -1 && jsonEnd > jsonStart) {
      try {
        const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1));
        if (parsed && typeof parsed === 'object' && ('temperature_c' in parsed || 'mq135_ppm' in parsed || 'device_id' in parsed)) {
          ingestTelemetryPayload(parsed, 'esp32-usb');
        }
      } catch (_) {}
    }
  }

  function appendSerialLog(text) {
    const term = $('serialTerminal');
    if (!term) return;
    term.textContent += `\n${text}`;
    if (term.textContent.length > 9000) term.textContent = term.textContent.slice(-9000);
    term.scrollTop = term.scrollHeight;
  }

  async function disconnectWebSerial() {
    try {
      if (state.serialReader) await state.serialReader.cancel();
      if (state.serialPort) await state.serialPort.close();
    } catch (_) {}
    state.serialPort = null;
    state.serialReader = null;
    $('serialStateChip').textContent = 'Terputus';
    $('serialStateChip').className = 'chip';
    $('connectSerialBtn').disabled = false;
    $('disconnectSerialBtn').disabled = true;
    appendSerialLog('[USB] Koneksi serial diputus.');
  }

  // =========================================================================
  // MODALS, CSV UPLOAD & EXPORTS
  // =========================================================================
  function handleCsvTrainingUpload(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = String(e.target.result || '');
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 5) return showToast('File CSV terlalu pendek.');

      const headers = lines[0].split(',').map((h) => h.replace(/"/g, '').trim().toLowerCase());
      const rows = [];

      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(',').map((c) => c.replace(/"/g, '').trim());
        const obj = {};
        headers.forEach((h, idx) => {
          const num = Number(cols[idx]);
          obj[h] = Number.isFinite(num) ? num : cols[idx];
        });
        if (Number.isFinite(obj.temperature_c) && Number.isFinite(obj.mq135_ppm)) {
          if (!Number.isFinite(obj.remaining_days)) {
            obj.remaining_days = PRESETS.predictShelfLife(obj.temperature_c, obj.humidity_pct || 85, obj.mq135_ppm, getActiveCommodity()).remainingDays;
          }
          rows.push(obj);
        }
      }

      state.uploadedCsvRows = rows;
      trainRandomForestModel(true);
      showToast(`📂 ${rows.length} baris dari CSV berhasil digabungkan ke pelatihan Random Forest!`);
    };
    reader.readAsText(file);
  }

  function downloadRfTrainingDataset() {
    if (!rfEngine || !rfEngine.lastDataset.length) return;
    const headers = ['temperature_c', 'humidity_pct', 'mq135_ppm', 'vpd_kpa', 'dew_point_c', 'gas_rate_ppm', 'remaining_days', 'spoilage_class'];
    const lines = [headers.join(',')];
    for (const r of rfEngine.lastDataset) {
      lines.push(headers.map((h) => r[h]).join(','));
    }
    downloadBlob(lines.join('\n'), 'dataset_random_forest_smartbox.csv', 'text/csv;charset=utf-8;');
    showToast('📥 Dataset latih Random Forest CSV berhasil diunduh!');
  }

  function openSensorModal(editKey = '') {
    const modal = $('sensorModal');
    modal.classList.remove('hidden');
    $('sensorEditOriginalKey').value = editKey;

    if (editKey) {
      const s = state.config.sensors.find((x) => x.key === editKey);
      if (!s) return;
      $('sensorModalTitle').textContent = `Edit Sensor: ${s.name}`;
      $('sKey').value = s.key;
      $('sKey').disabled = Boolean(s.core);
      $('sName').value = s.name;
      $('sUnit').value = s.unit || '';
      $('sPin').value = s.pin || '';
      $('sColor').value = s.color || '#10b981';
      $('sRule').value = s.rule || 'above_max';
      $('sMin').value = s.minSafe ?? 0;
      $('sMax').value = s.maxSafe ?? 100;
      $('sDesc').value = s.description || '';
    } else {
      $('sensorModalTitle').textContent = 'Tambah Sensor Pengembangan Baru';
      $('sensorForm').reset();
      $('sKey').disabled = false;
      $('sColor').value = '#22d3ee';
    }
  }

  function exportCSV() {
    if (!state.history.length) return showToast('Belum ada data untuk diekspor.');
    const sensorKeys = state.config.sensors.map((s) => s.key);
    const headers = ['timestamp', 'device_id', 'commodity', ...sensorKeys, 'rf_predicted_days', 'rf_class', 'alert_status', 'source'];
    const csvRows = [headers.join(',')];

    for (const row of state.history) {
      const rf = rfEngine ? rfEngine.predictSample(row) : null;
      const enriched = {
        ...row,
        rf_predicted_days: rf ? rf.predictedDays : '',
        rf_class: rf ? rf.classLabel : ''
      };
      const vals = headers.map((h) => `"${String(enriched[h] ?? '').replace(/"/g, '""')}"`);
      csvRows.push(vals.join(','));
    }

    downloadBlob(csvRows.join('\n'), `smartbox-hortikultura-ml-${Date.now()}.csv`, 'text/csv;charset=utf-8;');
    showToast('📊 File CSV (lengkap dengan hasil prediksi Random Forest) berhasil diunduh!');
  }

  function exportJSON() {
    if (!state.history.length) return showToast('Belum ada data untuk diekspor.');
    const content = JSON.stringify({
      exportedAt: new Date().toISOString(),
      config: state.config,
      randomForestMetrics: rfEngine?.metrics || null,
      records: state.history
    }, null, 2);
    downloadBlob(content, `smartbox-hortikultura-ml-${Date.now()}.json`, 'application/json');
    showToast('📦 Dataset JSON berhasil diunduh!');
  }

  function downloadBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // =========================================================================
  // NAVIGATION & EVENT BINDINGS
  // =========================================================================
  const TAB_TITLES = {
    dashboard: ['Monitoring Mikroklimat & Gas', 'Pemantauan suhu, kelembapan, gas pembusukan & prediksi Random Forest real-time'],
    ml: ['Machine Learning — Random Forest Lab', 'Ensemble CART Regressor & Classifier untuk prediksi sisa umur simpan dan deteksi pembusukan'],
    sensors: ['Sensor Studio & Kalibrasi Hardware', 'Kelola skema sensor dinamis yang sedang dikembangkan & kalibrasi R0 = 0.75 kΩ MQ-135'],
    commodities: ['Profil Penyimpanan Komoditas', 'Preset ilmiah suhu, kelembapan, ambang gas & pelatihan otomatis Random Forest'],
    integration: ['Simulator, Web Serial USB & Firmware ESP32', 'Uji skenario tanpa alat, baca USB Serial 115200, atau unduh kode .ino terbaru'],
    history: ['Riwayat Data Telemetri & Laporan ML', 'Filter rekaman sensor, hasil prediksi Random Forest & ekspor CSV/JSON']
  };

  function switchTab(tabId) {
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));

    if (TAB_TITLES[tabId]) {
      $('pageTitle').textContent = TAB_TITLES[tabId][0];
      $('pageSubtitle').textContent = TAB_TITLES[tabId][1];
    }

    $('sidebar').classList.remove('open');
    $('sidebarBackdrop').classList.remove('open');

    if (tabId === 'dashboard' && chartEngine) {
      setTimeout(() => chartEngine.render(), 40);
    }
    if (tabId === 'ml' && rfEngine) {
      setTimeout(() => renderMlTabLiveOnly(), 40);
    }
  }

  function renderAll() {
    initChamberParticles(state.history[state.history.length - 1]?.computed_status || 'NORMAL');
    renderDashboardLive();
    renderMlTab();
    renderSensorStudio();
    renderCommoditiesTab();
    renderFirmwareCode();
    renderHistoryTab();
  }

  function bindUIEvents() {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('openSidebarBtn').addEventListener('click', () => {
      $('sidebar').classList.add('open');
      $('sidebarBackdrop').classList.add('open');
    });
    $('closeSidebarBtn').addEventListener('click', () => {
      $('sidebar').classList.remove('open');
      $('sidebarBackdrop').classList.remove('open');
    });
    $('sidebarBackdrop').addEventListener('click', () => {
      $('sidebar').classList.remove('open');
      $('sidebarBackdrop').classList.remove('open');
    });

    $('topbarMlPill').addEventListener('click', () => switchTab('ml'));
    $('openMlLabFromHeroBtn').addEventListener('click', () => switchTab('ml'));
    $('activeCommodityPill').addEventListener('click', () => switchTab('commodities'));
    $('quickAddSensorBtn').addEventListener('click', () => {
      switchTab('sensors');
      openSensorModal('');
    });
    $('dismissAlertBtn').addEventListener('click', () => {
      state.alertDismissed = true;
      $('liveAlertBanner').classList.add('hidden');
    });

    $('soundToggleBtn').addEventListener('click', () => {
      state.soundEnabled = !state.soundEnabled;
      $('soundToggleBtn').textContent = state.soundEnabled ? '🔔' : '🔕';
      showToast(state.soundEnabled ? '🔔 Alarm suara diaktifkan' : '🔕 Alarm suara dimatikan');
    });

    $('themeToggleBtn').addEventListener('click', () => {
      const html = document.documentElement;
      const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      html.setAttribute('data-theme', next);
      $('themeToggleBtn').textContent = next === 'dark' ? '🌙' : '☀️';
      if (chartEngine) chartEngine.render();
      renderMlTabLiveOnly();
    });

    document.querySelectorAll('.range-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.range-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.chartRange = Number(btn.dataset.range) || 25;
        renderChartSection();
      });
    });

    // Random Forest ML Lab bindings
    $('retrainRfBtn').addEventListener('click', () => trainRandomForestModel(true));
    $('mlTreeSelector').addEventListener('change', (e) => {
      state.selectedTreeIndex = Number(e.target.value) || 0;
      renderMlTabLiveOnly();
    });
    $('rfCsvUpload').addEventListener('change', (e) => {
      if (e.target.files?.[0]) handleCsvTrainingUpload(e.target.files[0]);
    });
    $('downloadRfDatasetBtn').addEventListener('click', downloadRfTrainingDataset);
    $('downloadPythonRfBtn').addEventListener('click', () => {
      if (!rfEngine) return;
      const py = rfEngine.generatePythonScript(getActiveCommodity().name);
      downloadBlob(py, 'train_random_forest_smartbox.py', 'text/x-python;charset=utf-8');
      showToast('🐍 Skrip Python Scikit-Learn berhasil diunduh!');
    });

    ['wiTempSlider', 'wiHumSlider', 'wiPpmSlider'].forEach((id) => {
      $(id)?.addEventListener('input', updateWhatIfCalculator);
    });

    window.addEventListener('resize', () => {
      if ($('tab-ml')?.classList.contains('active')) renderMlTabLiveOnly();
    });

    // Sensor Studio actions
    $('autoDiscoverToggle').addEventListener('change', (e) => {
      state.config.autoDiscoverSensors = e.target.checked;
      saveConfig();
      showToast(`Auto-Discovery Sensor: ${e.target.checked ? 'Aktif' : 'Nonaktif'}`);
    });

    $('openNewSensorModalBtn').addEventListener('click', () => openSensorModal(''));
    $('closeSensorModalBtn').addEventListener('click', () => $('sensorModal').classList.add('hidden'));
    $('cancelSensorModalBtn').addEventListener('click', () => $('sensorModal').classList.add('hidden'));

    document.querySelectorAll('[data-template]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tpl = PRESETS.sensorTemplates[btn.dataset.template];
        if (!tpl) return;
        if (state.config.sensors.some((s) => s.key === tpl.key)) {
          return showToast(`Sensor "${tpl.name}" (${tpl.key}) sudah terdaftar!`);
        }
        state.config.sensors.push({ ...tpl, enabled: true, core: false });
        saveConfig();
        showToast(`✨ Sensor "${tpl.name}" ditambahkan!`);
      });
    });

    $('sensorForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const origKey = $('sensorEditOriginalKey').value;
      const cleanKey = $('sKey').value.trim().replace(/\s+/g, '_').toLowerCase();
      if (!cleanKey) return;

      const payload = {
        key: cleanKey,
        name: $('sName').value.trim(),
        unit: $('sUnit').value.trim(),
        pin: $('sPin').value.trim() || 'Custom Pin',
        color: $('sColor').value,
        rule: $('sRule').value,
        minSafe: Number($('sMin').value) || 0,
        maxSafe: Number($('sMax').value) || 100,
        decimals: 2,
        description: $('sDesc').value.trim(),
        enabled: true
      };

      if (origKey) {
        const idx = state.config.sensors.findIndex((s) => s.key === origKey);
        if (idx !== -1) state.config.sensors[idx] = { ...state.config.sensors[idx], ...payload };
      } else {
        if (state.config.sensors.some((s) => s.key === cleanKey)) {
          return showToast(`Key JSON "${cleanKey}" sudah ada.`);
        }
        state.config.sensors.push({ ...payload, core: false });
      }

      $('sensorModal').classList.add('hidden');
      saveConfig();
      showToast(`✅ Konfigurasi sensor "${payload.name}" berhasil disimpan!`);
    });

    ['calRawAdc', 'calDivider', 'calVcc', 'calRl', 'calCurrentR0'].forEach((id) => {
      $(id)?.addEventListener('input', updateCalibrationCalculator);
    });

    $('useLatestAdcBtn').addEventListener('click', () => {
      const latest = state.history[state.history.length - 1];
      if (latest && Number.isFinite(Number(latest.mq135_raw))) {
        $('calRawAdc').value = latest.mq135_raw;
        updateCalibrationCalculator();
        showToast(`Menggunakan nilai ADC terbaru: ${latest.mq135_raw}`);
      } else {
        showToast('Belum ada pembacaan mq135_raw terbaru.');
      }
    });

    $('applyCalibratedR0Btn').addEventListener('click', () => {
      const res = updateCalibrationCalculator();
      state.config.mq135Calibration = {
        ...state.config.mq135Calibration,
        r0Kohm: Number(res.recommendedR0.toFixed(2)),
        dividerFactor: res.divider,
        vcc: res.vcc,
        rlKohm: res.rl
      };
      $('calCurrentR0').value = state.config.mq135Calibration.r0Kohm;
      updateCalibrationCalculator();
      saveConfig();
      showToast(`🎯 Nilai R0 (${state.config.mq135Calibration.r0Kohm} kΩ) disimpan ke generator kode .ino!`);
    });

    $('openCustomCommodityBtn').addEventListener('click', () => $('commodityModal').classList.remove('hidden'));
    $('closeCommodityModalBtn').addEventListener('click', () => $('commodityModal').classList.add('hidden'));
    $('cancelCommodityModalBtn').addEventListener('click', () => $('commodityModal').classList.add('hidden'));

    $('commodityForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('cName').value.trim();
      if (!name) return;
      const id = 'custom_' + Date.now();
      const newComm = {
        id,
        name,
        latin: 'Profil Kustom Pengguna',
        emoji: $('cEmoji').value.trim() || '🌱',
        tempMax: Number($('cTempMax').value) || 26,
        humMin: Number($('cHumMin').value) || 80,
        gasMax: Number($('cGasMax').value) || 400,
        baseShelfLifeDays: Number($('cBaseDays').value) || 14,
        optimalTemp: Number($('cOptimalTemp').value) || 5,
        q10: 2.2,
        notes: $('cNotes').value.trim() || 'Profil komoditas kustom Smart Box Hortikultura.'
      };
      state.commodities.push(newComm);
      localStorage.setItem('sbh_commodities', JSON.stringify(state.commodities));
      $('commodityModal').classList.add('hidden');
      applyCommodityPreset(id);
    });

    $('quickSimToggle').addEventListener('change', (e) => setSimulatorRunning(e.target.checked));
    $('simMasterToggle').addEventListener('change', (e) => setSimulatorRunning(e.target.checked));

    $('simScenarioSelect').addEventListener('change', (e) => {
      state.simScenario = e.target.value;
      const names = {
        normal: 'Penyimpanan Optimal',
        tropical_ambient: 'Suhu Ruang Tropis',
        spoilage_spike: 'Lonjakan Gas Pembusukan',
        cooling_failure: 'Kegagalan Pendingin',
        manual: 'Slider Manual'
      };
      $('simScenarioLabel').textContent = names[state.simScenario] || 'Mode Demo';
    });

    $('simIntervalSelect').addEventListener('change', (e) => {
      state.simIntervalMs = Number(e.target.value) || 4000;
      if (state.simRunning) setSimulatorRunning(true);
    });

    ['manualTempSlider', 'manualHumSlider', 'manualPpmSlider'].forEach((id) => {
      $(id).addEventListener('input', () => {
        $('manualTempLabel').textContent = `${$('manualTempSlider').value} °C`;
        $('manualHumLabel').textContent = `${$('manualHumSlider').value} %`;
        $('manualPpmLabel').textContent = `${$('manualPpmSlider').value} ppm`;
      });
    });

    $('sendSingleSimBtn').addEventListener('click', () => {
      ingestTelemetryPayload(generateSimulatedSample(), 'simulator');
      showToast('⚡ 1 paket data simulasi berhasil dikirim!');
    });

    $('sendCustomJsonTestBtn').addEventListener('click', () => {
      const sample = generateSimulatedSample();
      sample.co2_ppm = Math.round(520 + Math.random() * 260);
      sample.ethylene_ppm = Number((1.4 + Math.random() * 2.5).toFixed(2));
      ingestTelemetryPayload(sample, 'simulator');
      showToast('🧬 Paket JSON dengan sensor baru (co2_ppm & ethylene_ppm) dikirim!');
    });

    $('connectSerialBtn').addEventListener('click', connectWebSerial);
    $('disconnectSerialBtn').addEventListener('click', disconnectWebSerial);
    $('clearSerialLogBtn').addEventListener('click', () => {
      $('serialTerminal').textContent = '[Web Serial] Log dibersihkan.';
    });

    ['fwWifiSsid', 'fwWifiPass', 'fwDeviceId', 'fwIntervalMs'].forEach((id) => {
      $(id)?.addEventListener('input', renderFirmwareCode);
    });

    $('copyEndpointBtn').addEventListener('click', () => {
      navigator.clipboard?.writeText($('detectedEndpointUrl').textContent);
      showToast('📋 URL Endpoint berhasil disalin!');
    });

    $('copyFirmwareBtn').addEventListener('click', () => {
      navigator.clipboard?.writeText($('firmwareCodePreview').textContent);
      showToast('📋 Kode HorticultureSmartBox.ino berhasil disalin!');
    });

    $('downloadFirmwareBtn').addEventListener('click', () => {
      downloadBlob($('firmwareCodePreview').textContent, 'HorticultureSmartBox.ino', 'text/plain;charset=utf-8');
      showToast('⬇️ File HorticultureSmartBox.ino terbaru (R0=0.75f) berhasil diunduh!');
    });

    $('historySearchInput').addEventListener('input', renderHistoryTab);
    $('historyStatusFilter').addEventListener('change', renderHistoryTab);
    $('exportCsvBtn').addEventListener('click', exportCSV);
    $('exportJsonBtn').addEventListener('click', exportJSON);
    $('printReportBtn').addEventListener('click', () => window.print());

    $('clearHistoryBtn').addEventListener('click', async () => {
      if (!confirm('Hapus seluruh riwayat rekaman telemetri?')) return;
      state.history = [];
      localStorage.removeItem('sbh_history');
      if (state.serverOnline) {
        try { await fetch('/api/telemetry', { method: 'DELETE' }); } catch (_) {}
      }
      renderAll();
      showToast('🗑️ Riwayat telemetri telah dibersihkan.');
    });
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================
  async function init() {
    chartEngine = new window.TelemetryChartEngine('mainTelemetryChart', 'chartTooltip');
    bindUIEvents();
    await syncFromServer();
    trainRandomForestModel(false);
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
