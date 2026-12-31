/**
 * Smart Box Hortikultura — Presets, Agronomic Shelf-Life Model & Sensor Templates
 */

window.SMARTBOX_PRESETS = {
  // Preset komoditas hortikultura (Sawi Putih sebagai default sesuai HorticultureSmartBox.ino)
  commodities: [
    {
      id: 'sawi_putih',
      name: 'Sawi Putih',
      latin: 'Brassica rapa subsp. pekinensis',
      emoji: '🥬',
      tempMax: 28.0,
      optimalTemp: 4.0,
      humMin: 80.0,
      gasMax: 400.0,
      baseShelfLifeDays: 21,
      q10: 2.15,
      notes: 'Komoditas utama Smart Box (.ino). Laju respirasi meningkat tajam di atas 25°C dan rentan layu jika RH < 80%.'
    },
    {
      id: 'pakcoy',
      name: 'Pakcoy / Sawi Hijau',
      latin: 'Brassica rapa subsp. chinensis',
      emoji: '🌿',
      tempMax: 26.0,
      optimalTemp: 4.0,
      humMin: 85.0,
      gasMax: 350.0,
      baseShelfLifeDays: 14,
      q10: 2.3,
      notes: 'Daun tipis dengan laju transpirasi tinggi; membutuhkan kelembapan tinggi agar tidak cepat menguning.'
    },
    {
      id: 'cabai_merah',
      name: 'Cabai Merah Segar',
      latin: 'Capsicum annuum',
      emoji: '🌶️',
      tempMax: 27.0,
      optimalTemp: 8.0,
      humMin: 80.0,
      gasMax: 420.0,
      baseShelfLifeDays: 18,
      q10: 2.0,
      notes: 'Rentan keriput pada kelembapan rendah dan pembusukan antraknosa bila ventilasi gas VOC buruk.'
    },
    {
      id: 'tomat',
      name: 'Tomat Hortikultura',
      latin: 'Solanum lycopersicum',
      emoji: '🍅',
      tempMax: 26.0,
      optimalTemp: 12.0,
      humMin: 82.0,
      gasMax: 380.0,
      baseShelfLifeDays: 16,
      q10: 2.1,
      notes: 'Komoditas klimakterik penghasil etilen aktif; lonjakan gas mempercepat pelunakan buah.'
    },
    {
      id: 'stroberi',
      name: 'Stroberi Segar',
      latin: 'Fragaria × ananassa',
      emoji: '🍓',
      tempMax: 22.0,
      optimalTemp: 2.0,
      humMin: 88.0,
      gasMax: 300.0,
      baseShelfLifeDays: 9,
      q10: 2.5,
      notes: 'Sangat mudah rusak oleh jamur Botrytis dan fermentasi; gas VOC naik drastis saat mulai membusuk.'
    },
    {
      id: 'brokoli',
      name: 'Brokoli Kepala',
      latin: 'Brassica oleracea var. italica',
      emoji: '🥦',
      tempMax: 24.0,
      optimalTemp: 3.0,
      humMin: 88.0,
      gasMax: 340.0,
      baseShelfLifeDays: 15,
      q10: 2.4,
      notes: 'Laju respirasi sangat tinggi; peka terhadap akumulasi gas amonia/VOC dan suhu hangat.'
    }
  ],

  // Template cepat untuk sensor pengembangan masa depan
  sensorTemplates: {
    co2: {
      key: 'co2_ppm',
      name: 'Karbon Dioksida (CO₂)',
      unit: 'ppm',
      category: 'gas',
      pin: 'GPIO 16/17 (MH-Z19B / SCD40)',
      color: '#22d3ee',
      minSafe: 350,
      maxSafe: 2000,
      rule: 'above_max',
      decimals: 0,
      description: 'Mengukur laju respirasi aerobik komoditas di dalam Smart Box'
    },
    ethylene: {
      key: 'ethylene_ppm',
      name: 'Gas Etilen (C₂H₄)',
      unit: 'ppm',
      category: 'gas',
      pin: 'GPIO 35 (MiCS-5524 / MQ-3)',
      color: '#f43f5e',
      minSafe: 0,
      maxSafe: 15,
      rule: 'above_max',
      decimals: 2,
      description: 'Hormon pematangan & penuaan daun/buah hortikultura'
    },
    weight: {
      key: 'weight_g',
      name: 'Bobot Komoditas',
      unit: 'g',
      category: 'physical',
      pin: 'GPIO 25/26 (HX711 Load Cell)',
      color: '#eab308',
      minSafe: 100,
      maxSafe: 5000,
      rule: 'below_min',
      decimals: 1,
      description: 'Memantau susut bobot (weight loss) akibat transpirasi selama penyimpanan'
    },
    lux: {
      key: 'light_lux',
      name: 'Intensitas Cahaya',
      unit: 'lx',
      category: 'microclimate',
      pin: 'GPIO 21/22 (I2C BH1750)',
      color: '#fde047',
      minSafe: 0,
      maxSafe: 500,
      rule: 'above_max',
      decimals: 0,
      description: 'Mendeteksi paparan cahaya atau pembukaan tutup Smart Box'
    },
    pressure: {
      key: 'pressure_hpa',
      name: 'Tekanan Barometrik',
      unit: 'hPa',
      category: 'microclimate',
      pin: 'GPIO 21/22 (I2C BME280)',
      color: '#60a5fa',
      minSafe: 980,
      maxSafe: 1040,
      rule: 'none',
      decimals: 1,
      description: 'Tekanan atmosfer mikro di dalam ruang penyimpanan'
    },
    o2: {
      key: 'o2_pct',
      name: 'Kadar Oksigen (O₂)',
      unit: '%',
      category: 'gas',
      pin: 'GPIO 32 (ME2-O2)',
      color: '#34d399',
      minSafe: 15.0,
      maxSafe: 22.0,
      rule: 'below_min',
      decimals: 2,
      description: 'Mencegah fermentasi anaerobik pada penyimpanan atmosfer termodifikasi'
    }
  },

  // Perhitungan ilmiah Titik Embun (Dew Point) & Vapor Pressure Deficit (VPD)
  computePsychrometrics(tempC, humidityPct) {
    if (!Number.isFinite(tempC) || !Number.isFinite(humidityPct)) {
      return { dewPointC: null, vpdKpa: null };
    }
    const rh = Math.min(100, Math.max(1, humidityPct));
    // Magnus formula
    const a = 17.27;
    const b = 237.3;
    const alpha = ((a * tempC) / (b + tempC)) + Math.log(rh / 100);
    const dewPointC = (b * alpha) / (a - alpha);

    // Saturation Vapor Pressure (kPa)
    const svp = 0.61078 * Math.exp((17.27 * tempC) / (tempC + 237.3));
    const vpdKpa = Math.max(0, svp * (1 - rh / 100));

    return {
      dewPointC: Number(dewPointC.toFixed(1)),
      vpdKpa: Number(vpdKpa.toFixed(2))
    };
  },

  // Model Kinetika Q10 + Akselerasi Gas Pembusukan untuk Prediksi Sisa Umur Simpan
  predictShelfLife(tempC, humidityPct, gasPpm, commodity) {
    const comm = commodity || this.commodities[0];
    const t = Number.isFinite(tempC) ? tempC : 25.0;
    const h = Number.isFinite(humidityPct) ? humidityPct : 85.0;
    const g = Number.isFinite(gasPpm) ? gasPpm : 120.0;

    const q10 = comm.q10 || 2.15;
    const tRef = comm.optimalTemp ?? 4.0;
    const baseDays = comm.baseShelfLifeDays || 20;

    // 1. Faktor respirasi termal (Q10)
    const tempFactor = Math.pow(q10, Math.max(0, t - tRef) / 10);

    // 2. Faktor defisit kelembapan (transpirasi & kelayuan)
    const humDeficit = Math.max(0, (comm.humMin || 80) - h);
    const humFactor = 1 + (humDeficit / 100) * 1.9;

    // 3. Faktor gas pembusukan VOC / NH3 (indikasi degradasi jaringan sel)
    const gasExcess = Math.max(0, g - 110);
    const gasFactor = 1 + (gasExcess / Math.max(200, comm.gasMax || 400)) * 1.75;

    const totalDecayRate = Math.max(1.0, tempFactor * humFactor * gasFactor);
    const remainingDaysRaw = Math.max(0.15, baseDays / totalDecayRate);

    // Indeks kesegaran 0 - 100%
    const gasPenalty = g > comm.gasMax ? Math.min(45, ((g - comm.gasMax) / comm.gasMax) * 50) : (g / comm.gasMax) * 14;
    const tempPenalty = t > comm.tempMax ? Math.min(35, (t - comm.tempMax) * 4.2) : Math.max(0, (t - tRef) * 0.65);
    const humPenalty = h < comm.humMin ? Math.min(25, (comm.humMin - h) * 0.9) : 0;
    const freshnessPct = Math.round(Math.max(5, Math.min(100, 100 - gasPenalty - tempPenalty - humPenalty)));

    const wholeDays = Math.floor(remainingDaysRaw);
    const remHours = Math.round((remainingDaysRaw - wholeDays) * 24);

    let riskLabel = 'Rendah (Stabil)';
    if (totalDecayRate >= 4.2 || g > comm.gasMax) riskLabel = 'Tinggi (Cepat Busuk)';
    else if (totalDecayRate >= 2.4 || t > comm.tempMax || h < comm.humMin) riskLabel = 'Sedang (Perlu Perhatian)';

    // Rekomendasi agronomi cerdas
    const advices = [];
    if (g > comm.gasMax) {
      advices.push(`Konsentrasi gas VOC (${g.toFixed(0)} ppm) melampaui batas aman ${comm.gasMax} ppm — indikasi awal fermentasi/pembusukan pada ${comm.name}. Segera aktifkan exhaust fan & sortir jaringan daun yang membusuk.`);
    }
    if (t > comm.tempMax) {
      advices.push(`Suhu ruang (${t.toFixed(1)}°C) di atas batas ${comm.tempMax}°C mempercepat laju respirasi hingga ${tempFactor.toFixed(1)}×. Aktifkan pendingin Peltier/kipas sirkulasi.`);
    }
    if (h < comm.humMin) {
      advices.push(`Kelembapan (${h.toFixed(1)}%) di bawah ${comm.humMin}% memicu layu transpirasi. Aktifkan mist maker / pelembap ultrasonik.`);
    }
    if (advices.length === 0) {
      advices.push(`Mikroklimat ${comm.name} terkendali baik pada ${t.toFixed(1)}°C & RH ${h.toFixed(1)}%. Gas VOC rendah (${g.toFixed(0)} ppm), kesegaran terjaga optimal.`);
    }

    return {
      remainingDays: Number(remainingDaysRaw.toFixed(1)),
      wholeDays,
      remHours,
      freshnessPct,
      decayRate: Number(totalDecayRate.toFixed(2)),
      riskLabel,
      advice: advices.join(' '),
      actuatorText: `${t > comm.tempMax ? '❄️ Pendingin: AKTIF' : '❄️ Pendingin: Standby'} • ${h < comm.humMin ? '💧 Humidifier: AKTIF' : '💧 Humidifier: Normal'} • ${g > comm.gasMax ? '🌀 Exhaust: MAX' : '🌀 Ventilasi: Normal'}`
    };
  }
};
