/**
 * Smart Box Hortikultura — Main Application Controller (v3.0)
 * Features:
 *  - Real-time ESP32 Telemetry Monitoring & Dynamic Sensor Studio
 *  - Dual Random Forest Machine Learning Engine (Regressor + Classifier)
 *  - Dedicated Wi-Fi Management Center (Smartphone Hotspot Captive Portal Guide,
 *    OTA Cloud Wi-Fi Provisioning, USB Web Serial Wi-Fi Setter & Firmware v2.0 Generator)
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
    serialPort: null,
    serialReader: null,
    serialWriter: null,
    selectedTreeIndex: 0,
    uploadedCsvRows: [],
    commodities: JSON.parse(localStorage.getItem('sbh_commodities') || 'null') || [...PRESETS.commodities],
    config: {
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
    }, 3600);
  }

  function formatTimestamp(dateObj = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
  }

  function getActiveCommodity() {
    return state.commodities.find((c) => c.id === state.config.activeCommodity) || state.commodities[0];
  }

  function rssiToSignalQuality(rssi) {
    if (!Number.isFinite(rssi)) return { label: 'Belum Terdeteksi', color: 'var(--text-muted)' };
    if (rssi >= -60) return { label: 'Sangat Kuat (4/4)', color: '#34d399' };
    if (rssi >= -72) return { label: 'Baik / Stabil (3/4)', color: '#38bdf8' };
    if (rssi >= -82) return { label: 'Cukup / Sedang (2/4)', color: '#fbbf24' };
    return { label: 'Lemah (1/4)', color: '#f87171' };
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
  // RANDOM FOREST ML TRAINING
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
  // BACKEND API, SSE & VERCEL CLOUD SYNC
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
          state.config = { ...state.config, ...cfgData.config };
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
      if (savedCfg) state.config = { ...state.config, ...JSON.parse(savedCfg) };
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
        updateNetworkFromRecord(record);
        appendRecordLocally(record, false);
      } catch (_) {}
    });

    es.addEventListener('config_updated', (e) => {
      try {
        state.config = { ...state.config, ...JSON.parse(e.data) };
        renderAll();
      } catch (_) {}
    });

    es.addEventListener('history_cleared', () => {
      state.history = [];
      renderAll();
    });

    es.onerror = () => {
      es.close();
      startCloudPolling();
    };
  }

  function startCloudPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    updateConnectionStatusUI(true, state.platform === 'vercel' ? '☁️ Vercel Cloud Aktif' : 'Server IoT Aktif (Sync)');

    state.pollTimer = setInterval(async () => {
      try {
        const [tlmRes, cfgRes] = await Promise.all([
          fetch('/api/telemetry?limit=60'),
          fetch('/api/config')
        ]);
        if (cfgRes.ok) {
          const cData = await cfgRes.json();
          if (cData.config) {
            state.config.deviceNetwork = cData.config.deviceNetwork || state.config.deviceNetwork;
            state.config.pendingWifiUpdate = cData.config.pendingWifiUpdate || null;
            renderWifiTab();
          }
        }
        if (tlmRes.ok) {
          const data = await tlmRes.json();
          if (Array.isArray(data.items)) {
            for (const item of data.items) {
              if (!state.history.some((r) => r.id === item.id)) {
                updateNetworkFromRecord(item);
                appendRecordLocally(item, false);
              }
            }
          }
        }
      } catch (_) {}
    }, 3500);
  }

  function updateNetworkFromRecord(record) {
    if (!record) return;
    if (record.wifi_ssid || record.local_ip) {
      state.config.deviceNetwork = {
        ...state.config.deviceNetwork,
        wifiSsid: record.wifi_ssid || state.config.deviceNetwork?.wifiSsid || '',
        wifiRssi: Number.isFinite(Number(record.wifi_rssi)) ? Number(record.wifi_rssi) : state.config.deviceNetwork?.wifiRssi,
        localIp: record.local_ip || state.config.deviceNetwork?.localIp || '',
        lastSeenAt: record.timestamp || formatTimestamp()
      };
    }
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

  async function saveConfig(extraPayload = null) {
    const body = extraPayload || state.config;
    localStorage.setItem('sbh_config', JSON.stringify(state.config));
    if (state.serverOnline) {
      try {
        const res = await fetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (res.ok) {
          const json = await res.json();
          if (json.config) state.config = { ...state.config, ...json.config };
        }
      } catch (_) {}
    }
    renderAll();
  }

  async function ingestTelemetryPayload(payload, source = 'esp32-usb') {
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

    updateNetworkFromRecord(body);
    const rec = {
      id: `LOC-${Date.now()}`,
      device_id: body.device_id || state.config.deviceId,
      commodity: body.commodity || getActiveCommodity().name,
      timestamp: body.timestamp || formatTimestamp(),
      ...body
    };
    appendRecordLocally(rec, true);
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
    renderWifiTab();
    renderHistoryTab();
  }

  // =========================================================================
  // RENDERING: TAB 1 - MONITORING UTAMA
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
        'esp32-usb': '🔌 ESP32 USB Serial'
      };
      $('dataSourceChip').textContent = srcLabels[latest.source] || '📡 ESP32 Live';
      const tsParts = String(latest.timestamp || '').split(' ');
      $('lastUpdateClock').textContent = tsParts[1] || latest.timestamp || '--:--:--';
    } else {
      $('dataSourceChip').textContent = 'Menunggu ESP32';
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

    let gasGrade = 'Menunggu';
    if (Number.isFinite(ppm)) {
      if (ppm > comm.gasMax) gasGrade = 'Bahaya VOC';
      else if (ppm > comm.gasMax * 0.65) gasGrade = 'Waspada';
      else gasGrade = 'Udara Bersih';
    }
    $('gasGradeVal').textContent = gasGrade;
    $('twinConditionLabel').textContent = !latest
      ? 'Menunggu Transmisi Data Sensor ESP32...'
      : status === 'NORMAL'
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
      $('agronomyAdviceText').textContent = 'Hubungkan Smart Box ESP32 ke Wi-Fi (atau atur Wi-Fi lewat HP pada jaringan SmartBox-Setup) untuk memulai pembacaan sensor dan prediksi Random Forest.';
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

      let deltaHtml = hasVal ? 'Stabil' : 'Menunggu';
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
  // RENDERING: TAB 3 - SENSOR STUDIO & CALIBRATION LAB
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

    const targetCleanRatio = Math.pow(100.0 / 116.6020682, -1.0 / 2.769034857);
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
  // RENDERING: TAB 5 - PENGATURAN WI-FI & FIRMWARE v2.0 (CAPTIVE PORTAL HP)
  // =========================================================================
  function renderWifiTab() {
    const net = state.config.deviceNetwork || {};
    const pending = state.config.pendingWifiUpdate || null;
    const latest = state.history[state.history.length - 1] || null;

    const activeSsid = latest?.wifi_ssid || net.wifiSsid || '';
    const activeRssi = Number.isFinite(Number(latest?.wifi_rssi))
      ? Number(latest.wifi_rssi)
      : (Number.isFinite(Number(net.wifiRssi)) ? Number(net.wifiRssi) : NaN);
    const activeIp = latest?.local_ip || net.localIp || '';

    // Sidebar Wi-Fi status
    if ($('sidebarWifiSsid')) {
      $('sidebarWifiSsid').textContent = activeSsid
        ? `📶 ${activeSsid}${Number.isFinite(activeRssi) ? ` (${activeRssi} dBm)` : ''}`
        : 'Menunggu ESP32...';
    }
    if ($('sidebarWifiHint')) {
      $('sidebarWifiHint').innerHTML = pending?.status === 'queued'
        ? `⏳ Antrean OTA: <code>${pending.ssid}</code>`
        : `Hotspot pindah lokasi: <code>SmartBox-Setup</code>`;
    }

    // Tab 5 KPI cards
    if ($('wifiActiveSsidVal')) {
      $('wifiActiveSsidVal').textContent = activeSsid || 'Belum Terhubung';
      $('wifiLastSeenVal').textContent = net.lastSeenAt
        ? `Terakhir aktif: ${net.lastSeenAt}`
        : 'Nyalakan ESP32 atau atur lewat Hotspot HP';
    }

    if ($('wifiRssiVal')) {
      $('wifiRssiVal').textContent = Number.isFinite(activeRssi) ? `${activeRssi} dBm` : '-- dBm';
      const sig = rssiToSignalQuality(activeRssi);
      $('wifiSignalQualityVal').textContent = `Kualitas: ${sig.label}`;
      $('wifiSignalQualityVal').style.color = sig.color;
    }

    if ($('wifiLocalIpVal')) {
      $('wifiLocalIpVal').textContent = activeIp || '--.--.--.--';
    }

    // OTA Queue Banner
    const banner = $('otaQueueBanner');
    const chip = $('wifiOtaStatusChip');
    if (banner && chip) {
      if (pending && pending.status === 'queued') {
        banner.classList.remove('hidden');
        $('otaQueueTitle').textContent = `⏳ Antrean Wi-Fi Baru: "${pending.ssid}"`;
        $('otaQueueDesc').textContent = `Dibuat ${pending.queuedAt} — ESP32 otomatis mengunduh & menyimpan Wi-Fi ini saat mengirim paket sensor berikutnya.`;
        chip.textContent = 'Menunggu ESP32';
        chip.className = 'chip chip-emerald';
      } else if (pending && pending.status === 'delivered') {
        banner.classList.add('hidden');
        chip.textContent = `✓ Terkirim ke ESP32 (${pending.ssid})`;
        chip.className = 'chip chip-emerald';
      } else {
        banner.classList.add('hidden');
        chip.textContent = 'Siap';
        chip.className = 'chip';
      }
    }
  }

  function renderFirmwareCode() {
    const preview = $('firmwareCodePreview');
    if (!preview) return;

    const comm = getActiveCommodity();
    const ssid = $('fwWifiSsid')?.value || 'Roby';
    const pass = $('fwWifiPass')?.value || '20072005';
    const apName = $('fwApName')?.value || 'SmartBox-Setup';
    const devId = state.config.deviceId || 'SMARTBOX-01';
    const interval = Number($('fwIntervalMs')?.value) || 60000;
    const serverUrl = $('detectedEndpointUrl')?.textContent || 'https://smart-box-hortikultura.vercel.app/api/telemetry';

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
 * Horticulture Smart Box v2.0 - ESP32 Firmware (Hotspot HP + Cloud Vercel)
 * ========================================================================
 * Fitur Pindah Rumah : Jika Wi-Fi lama tidak ditemukan (15 dtk) atau tombol BOOT
 *                      ditahan 3 dtk, ESP32 memancarkan Hotspot "${apName}".
 *                      Sambungkan HP ke "${apName}" -> http://192.168.4.1 -> pilih Wi-Fi baru!
 * Endpoint Cloud     : ${serverUrl}
 */
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <DHT.h>
#include <time.h>
#include <math.h>

const char* DEFAULT_WIFI_SSID  = "${ssid}";
const char* DEFAULT_WIFI_PASS  = "${pass}";
const char* AP_HOTSPOT_NAME    = "${apName}";
const char* DEFAULT_SERVER_URL = "${serverUrl}";
const char* DEVICE_ID          = "${devId}";
const char* COMMODITY          = "${comm.name}";
const unsigned long SEND_INTERVAL_MS  = ${interval}UL;
const unsigned long PORTAL_TIMEOUT_MS = 180000UL;

#define DHTPIN       4
#define DHTTYPE      DHT22
#define MQ135_PIN    34
#define BOOT_BTN_PIN 0

const float MQ135_DIVIDER_FACTOR = ${(cal.dividerFactor ?? 2.0).toFixed(1)}f;
const float MQ135_VCC_V          = ${(cal.vcc ?? 5.0).toFixed(1)}f;
const float MQ135_RL_KOHM        = ${(cal.rlKohm ?? 1.0).toFixed(1)}f;
const float MQ135_R0_KOHM        = ${(cal.r0Kohm ?? 0.75).toFixed(2)}f; // ~100 ppm @ Raw ~1568
const float MQ135_PARA           = 116.6020682f;
const float MQ135_PARB           = 2.769034857f;

const float TEMP_MAX_C     = ${Number(tMax).toFixed(1)}f;
const float HUMIDITY_MIN_P = ${Number(hMin).toFixed(1)}f;
const float MQ135_MAX_PPM  = ${Number(gMax).toFixed(1)}f;

DHT dht(DHTPIN, DHTTYPE);
Preferences prefs;
WebServer portalServer(80);
DNSServer dnsServer;

String savedSsid1, savedPass1, savedSsid2, savedPass2, serverUrl;
bool portalSavedFlag = false;
unsigned long lastSendMs = 0;
bool firstCycleDone = false;

void loadWifiCredentials() {
  prefs.begin("smartbox", false);
  savedSsid1 = prefs.getString("ssid1", DEFAULT_WIFI_SSID);
  savedPass1 = prefs.getString("pass1", DEFAULT_WIFI_PASS);
  savedSsid2 = prefs.getString("ssid2", "");
  savedPass2 = prefs.getString("pass2", "");
  serverUrl  = prefs.getString("srv", DEFAULT_SERVER_URL);
  prefs.end();
}

void savePrimaryWifi(const String& s, const String& p) {
  prefs.begin("smartbox", false);
  String oldS = prefs.getString("ssid1", "");
  String oldP = prefs.getString("pass1", "");
  if (oldS.length() > 0 && oldS != s) {
    prefs.putString("ssid2", oldS); prefs.putString("pass2", oldP);
    savedSsid2 = oldS; savedPass2 = oldP;
  }
  prefs.putString("ssid1", s); prefs.putString("pass1", p);
  prefs.end();
  savedSsid1 = s; savedPass1 = p;
}

bool tryConnect(const String& s, const String& p) {
  if (!s.length()) return false;
  WiFi.mode(WIFI_STA); WiFi.disconnect(); delay(100);
  WiFi.begin(s.c_str(), p.c_str());
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) delay(400);
  return WiFi.status() == WL_CONNECTED;
}

void handlePortalRoot() {
  int n = WiFi.scanNetworks();
  String list = "";
  for (int i = 0; i < n; i++) {
    if (!WiFi.SSID(i).length()) continue;
    list += "<button type='button' class='n' onclick=\\"document.getElementById('s').value='" + WiFi.SSID(i) + "'\\">📶 "
          + WiFi.SSID(i) + " (" + String(WiFi.RSSI(i)) + " dBm)</button>";
  }
  String h = "<!DOCTYPE html><html><head><meta charset='UTF-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
    "<style>body{font-family:sans-serif;background:#071310;color:#ecfdf5;padding:16px}.c{max-width:400px;margin:auto;background:#0e201b;padding:18px;border-radius:16px;border:1px solid #1f4d3d}"
    ".n{width:100%;text-align:left;background:#142c25;color:#fff;border:1px solid #235343;padding:9px;border-radius:9px;margin-bottom:6px}"
    "input{width:100%;box-sizing:border-box;padding:10px;margin:6px 0 12px;border-radius:9px;border:1px solid #265948;background:#071310;color:#fff}"
    ".b{width:100%;padding:12px;background:#10b981;color:#fff;border:none;border-radius:10px;font-weight:700}</style></head>"
    "<body><div class='c'><h3 style='color:#34d399;margin-top:0'>🥬 Smart Box - Pilih Wi-Fi</h3>" + list +
    "<form method='POST' action='/save'>SSID (2.4 GHz):<input id='s' name='ssid' value='" + savedSsid1 + "' required>"
    "Password:<input type='password' name='pass'><button class='b'>Simpan & Hubungkan</button></form></div></body></html>";
  portalServer.send(200, "text/html", h);
}

void startCaptivePortal() {
  WiFi.disconnect(); WiFi.mode(WIFI_AP_STA);
  IPAddress apIP(192, 168, 4, 1);
  WiFi.softAPConfig(apIP, apIP, IPAddress(255, 255, 255, 0));
  WiFi.softAP(AP_HOTSPOT_NAME);
  dnsServer.start(53, "*", apIP);
  portalServer.on("/", handlePortalRoot);
  portalServer.on("/save", HTTP_POST, []() {
    String s = portalServer.arg("ssid"); s.trim();
    if (s.length()) { savePrimaryWifi(s, portalServer.arg("pass")); portalSavedFlag = true; }
    portalServer.send(200, "text/html", "<h3 style='font-family:sans-serif'>Wi-Fi Tersimpan! Menyambungkan...</h3>");
  });
  portalServer.onNotFound(handlePortalRoot);
  portalServer.begin();
  portalSavedFlag = false;
  unsigned long t0 = millis();
  while (!portalSavedFlag && millis() - t0 < PORTAL_TIMEOUT_MS) {
    dnsServer.processNextRequest(); portalServer.handleClient(); delay(10);
  }
  delay(800); portalServer.stop(); dnsServer.stop(); WiFi.softAPdisconnect(true);
}

bool ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED) return true;
  if (tryConnect(savedSsid1, savedPass1)) return true;
  if (savedSsid2.length() && tryConnect(savedSsid2, savedPass2)) { savePrimaryWifi(savedSsid2, savedPass2); return true; }
  startCaptivePortal();
  return tryConnect(savedSsid1, savedPass1);
}

void setup() {
  Serial.begin(115200);
  pinMode(BOOT_BTN_PIN, INPUT_PULLUP);
  analogReadResolution(12);
  analogSetPinAttenuation(MQ135_PIN, ADC_11db);
  dht.begin();
  loadWifiCredentials();
  if (ensureWiFi()) configTime(7 * 3600, 0, "pool.ntp.org", "time.nist.gov");
}

void loop() {
  if (digitalRead(BOOT_BTN_PIN) == LOW) {
    delay(2800);
    if (digitalRead(BOOT_BTN_PIN) == LOW) { startCaptivePortal(); ensureWiFi(); }
  }
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\\n'); cmd.trim();
    if (cmd.startsWith("SETWIFI:")) {
      int p = cmd.indexOf('|', 8);
      if (p > 8) { savePrimaryWifi(cmd.substring(8, p), cmd.substring(p + 1)); tryConnect(savedSsid1, savedPass1); }
    } else if (cmd == "OPENPORTAL") { startCaptivePortal(); ensureWiFi(); }
  }

  if (firstCycleDone && millis() - lastSendMs < SEND_INTERVAL_MS) return;
  lastSendMs = millis(); firstCycleDone = true;
  if (!ensureWiFi()) return;

  float tempC = dht.readTemperature();
  float humidityPct = dht.readHumidity();
  if (isnan(tempC) || isnan(humidityPct)) return;

  uint32_t rawSum = 0, mvSum = 0;
  for (int i = 0; i < 10; i++) { rawSum += analogRead(MQ135_PIN); mvSum += analogReadMilliVolts(MQ135_PIN); delay(20); }
  int mq135Raw = rawSum / 10;
  float vo = ((mvSum / 10.0f) / 1000.0f) * MQ135_DIVIDER_FACTOR;
  float rs = (vo >= 0.05f && vo < (MQ135_VCC_V - 0.05f)) ? ((MQ135_VCC_V / vo) - 1.0f) * MQ135_RL_KOHM : 0.0f;
  float mq135Ppm = (rs > 0.0f) ? MQ135_PARA * powf(rs / MQ135_R0_KOHM, -MQ135_PARB) : 0.0f;
${customVarsCode}

  int v = (tempC > TEMP_MAX_C) + (humidityPct < HUMIDITY_MIN_P) + (mq135Ppm > MQ135_MAX_PPM);
  const char* st = (v >= 2) ? "CRITICAL" : (v == 1 ? "WARNING" : "NORMAL");

  struct tm ti; char ts[24] = "2027-01-02 12:00:00";
  if (getLocalTime(&ti, 1000)) snprintf(ts, sizeof(ts), "%04d-%02d-%02d %02d:%02d:%02d", ti.tm_year+1900, ti.tm_mon+1, ti.tm_mday, ti.tm_hour, ti.tm_min, ti.tm_sec);

  char jsonPayload[480];
  snprintf(jsonPayload, sizeof(jsonPayload),
           "{\\"device_id\\":\\"%s\\",\\"commodity\\":\\"%s\\",\\"timestamp\\":\\"%s\\","
           "\\"temperature_c\\":%.2f,\\"humidity_pct\\":%.2f,"
           "\\"mq135_raw\\":%d,\\"mq135_ppm\\":%.2f${extraFmt.replace(/"/g, '\\"')},\\"alert_status\\":\\"%s\\","
           "\\"wifi_ssid\\":\\"%s\\",\\"wifi_rssi\\":%d,\\"local_ip\\":\\"%s\\"}",
           DEVICE_ID, COMMODITY, ts, tempC, humidityPct, mq135Raw, mq135Ppm${extraArgs}, st,
           WiFi.SSID().c_str(), WiFi.RSSI(), WiFi.localIP().toString().c_str());

  Serial.printf("Payload : %s\\n", jsonPayload);

  HTTPClient http; http.setTimeout(10000);
  WiFiClient plain; WiFiClientSecure sec; sec.setInsecure();
  if (serverUrl.startsWith("https://") ? http.begin(sec, serverUrl) : http.begin(plain, serverUrl)) {
    http.addHeader("Content-Type", "application/json");
    int code = http.POST(jsonPayload);
    if (code > 0) {
      String resp = http.getString();
      int wi = resp.indexOf("\\"wifi_update\\"");
      if (wi >= 0) {
        int s1 = resp.indexOf("\\"ssid\\":\\"", wi); int p1 = resp.indexOf("\\"password\\":\\"", wi);
        if (s1 > 0) {
          s1 += 8; String ns = resp.substring(s1, resp.indexOf("\\"", s1));
          String np = (p1 > 0) ? resp.substring(p1 + 12, resp.indexOf("\\"", p1 + 12)) : "";
          prefs.begin("smartbox", false); prefs.putString("ssid2", ns); prefs.putString("pass2", np); prefs.end();
          savedSsid2 = ns; savedPass2 = np;
          if (tryConnect(ns, np)) savePrimaryWifi(ns, np); else tryConnect(savedSsid1, savedPass1);
        }
      }
    }
    http.end();
  }
}`;

    preview.textContent = code;
  }

  // =========================================================================
  // RENDERING: TAB 6 - HISTORY TABLE & EXPORT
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
        <th>Wi-Fi</th>
        <th>Komoditas</th>
        ${activeSensors.map((s) => `<th>${s.name} (${s.unit || '-'})</th>`).join('')}
        <th>Prediksi RF (Hari)</th>
        <th>Kelas RF</th>
        <th>Status</th>
      </tr>
    `;

    const recentRows = [...filtered].reverse().slice(0, 150);
    if (!recentRows.length) {
      tbody.innerHTML = `<tr><td colspan="${activeSensors.length + 7}" style="text-align:center;padding:26px;color:var(--text-muted);">Belum ada rekaman data sensor ESP32.</td></tr>`;
      return;
    }

    tbody.innerHTML = recentRows.map((row) => {
      const st = row.computed_status || row.alert_status || 'NORMAL';
      const rf = rfEngine ? rfEngine.predictSample(row) : null;
      return `
        <tr>
          <td style="font-family:var(--font-mono);">${row.timestamp || '-'}</td>
          <td><code>${row.device_id || '-'}</code></td>
          <td>${row.wifi_ssid || '-'}</td>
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
  // WEB SERIAL API (DIRECT USB WI-FI CONFIG & TELEMETRY @ 115200 BAUD)
  // =========================================================================
  async function connectWebSerial() {
    if (!('serial' in navigator)) {
      showToast('⚠️ Gunakan Google Chrome, Edge, atau Opera di PC untuk fitur USB Web Serial.');
      return false;
    }

    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 115200 });
      state.serialPort = port;

      $('serialStateChip').textContent = 'USB Terhubung';
      $('serialStateChip').className = 'chip chip-emerald';
      $('connectSerialBtn').disabled = true;
      $('disconnectSerialBtn').disabled = false;
      $('openPortalUsbBtn').disabled = false;

      appendSerialLog('[USB] Terhubung ke ESP32 (115200 baud). Siap mengirim perintah Wi-Fi atau menerima data.');

      const textDecoder = new TextDecoderStream();
      port.readable.pipeTo(textDecoder.writable);
      const reader = textDecoder.readable.getReader();
      state.serialReader = reader;

      readSerialLoop(reader);
      return true;
    } catch (err) {
      appendSerialLog(`[USB Error] ${err.message}`);
      return false;
    }
  }

  async function readSerialLoop(reader) {
    let buffer = '';
    try {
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
    } catch (_) {}
  }

  async function sendSerialCommand(cmdText) {
    if (!state.serialPort || !state.serialPort.writable) {
      const ok = await connectWebSerial();
      if (!ok) return false;
    }
    try {
      const writer = state.serialPort.writable.getWriter();
      const encoder = new TextEncoder();
      await writer.write(encoder.encode(cmdText + '\n'));
      writer.releaseLock();
      return true;
    } catch (err) {
      appendSerialLog(`[USB Write Error] ${err.message}`);
      return false;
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
        if (parsed && typeof parsed === 'object' && ('temperature_c' in parsed || 'mq135_ppm' in parsed)) {
          ingestTelemetryPayload(parsed, 'esp32-usb');
        }
      } catch (_) {}
    }
  }

  function appendSerialLog(text) {
    const term = $('serialTerminal');
    if (!term) return;
    term.textContent += `\n${text}`;
    if (term.textContent.length > 8000) term.textContent = term.textContent.slice(-8000);
    term.scrollTop = term.scrollHeight;
  }

  async function disconnectWebSerial() {
    try {
      if (state.serialReader) await state.serialReader.cancel();
      if (state.serialPort) await state.serialPort.close();
    } catch (_) {}
    state.serialPort = null;
    state.serialReader = null;
    $('serialStateChip').textContent = 'USB Terputus';
    $('serialStateChip').className = 'chip';
    $('connectSerialBtn').disabled = false;
    $('disconnectSerialBtn').disabled = true;
    $('openPortalUsbBtn').disabled = true;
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
    const headers = ['timestamp', 'device_id', 'wifi_ssid', 'commodity', ...sensorKeys, 'rf_predicted_days', 'rf_class', 'alert_status'];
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
    showToast('📊 File CSV berhasil diunduh!');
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
    wifi: ['Pengaturan Wi-Fi & Hotspot HP ESP32', 'Ganti Wi-Fi saat pindah rumah lewat Hotspot HP (SmartBox-Setup), Cloud OTA, atau Kabel USB'],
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
    renderWifiTab();
    renderFirmwareCode();
    renderHistoryTab();
  }

  function bindUIEvents() {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('sidebarOpenWifiBtn')?.addEventListener('click', () => switchTab('wifi'));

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

    // Random Forest ML Lab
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

    // Sensor Studio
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
        showToast('Belum ada pembacaan mq135_raw dari ESP32.');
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
      showToast(`🎯 Nilai R0 (${state.config.mq135Calibration.r0Kohm} kΩ) disimpan ke kode firmware!`);
    });

    // Commodities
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

    // Wi-Fi Management Center (Tab 5)
    $('toggleWifiPassBtn')?.addEventListener('click', () => {
      const inp = $('wifiNewPass');
      if (!inp) return;
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    $('wifiConfigForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ssid = $('wifiNewSsid').value.trim();
      const password = $('wifiNewPass').value;
      if (!ssid) return;

      await saveConfig({ wifiAction: 'queue', ssid, password });
      $('wifiNewPass').value = '';
      showToast(`☁️ Wi-Fi "${ssid}" berhasil diantrekan! ESP32 akan menyimpannya pada pengiriman berikutnya.`);
    });

    $('cancelOtaWifiBtn')?.addEventListener('click', async () => {
      await saveConfig({ wifiAction: 'cancel' });
      showToast('Antrean perubahan Wi-Fi OTA dibatalkan.');
    });

    $('applyWifiUsbBtn')?.addEventListener('click', async () => {
      const ssid = $('wifiNewSsid').value.trim();
      const pass = $('wifiNewPass').value;
      if (!ssid) return showToast('Masukkan Nama Wi-Fi (SSID) terlebih dahulu.');
      const sent = await sendSerialCommand(`SETWIFI:${ssid}|${pass}`);
      if (sent) {
        appendSerialLog(`[Web -> USB] Mengirim konfigurasi Wi-Fi baru ke NVS ESP32: SSID="${ssid}"`);
        showToast(`🔌 Perintah Wi-Fi "${ssid}" dikirim ke ESP32 melalui USB!`);
      }
    });

    $('openPortalUsbBtn')?.addEventListener('click', async () => {
      const sent = await sendSerialCommand('OPENPORTAL');
      if (sent) {
        showToast('📡 Memerintahkan ESP32 menyalakan Hotspot HP "SmartBox-Setup"!');
      }
    });

    $('connectSerialBtn').addEventListener('click', connectWebSerial);
    $('disconnectSerialBtn').addEventListener('click', disconnectWebSerial);
    $('clearSerialLogBtn').addEventListener('click', () => {
      $('serialTerminal').textContent = '[USB Serial] Log dibersihkan.';
    });

    ['fwWifiSsid', 'fwWifiPass', 'fwApName', 'fwIntervalMs'].forEach((id) => {
      $(id)?.addEventListener('input', renderFirmwareCode);
    });

    $('copyEndpointBtn').addEventListener('click', () => {
      navigator.clipboard?.writeText($('detectedEndpointUrl').textContent);
      showToast('📋 URL Endpoint Cloud berhasil disalin!');
    });

    $('copyFirmwareBtn').addEventListener('click', () => {
      navigator.clipboard?.writeText($('firmwareCodePreview').textContent);
      showToast('📋 Kode HorticultureSmartBox.ino v2.0 (Hotspot HP) berhasil disalin!');
    });

    $('downloadFirmwareBtn').addEventListener('click', () => {
      downloadBlob($('firmwareCodePreview').textContent, 'HorticultureSmartBox.ino', 'text/plain;charset=utf-8');
      showToast('⬇️ File HorticultureSmartBox.ino v2.0 berhasil diunduh!');
    });

    // History & Exports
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
