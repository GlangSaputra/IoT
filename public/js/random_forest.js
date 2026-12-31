/**
 * Smart Box Hortikultura — Random Forest Machine Learning Engine
 * ==============================================================
 * Authentic Dual Random Forest Implementation (CART Bagging + Random Subspace):
 *  1. RandomForestRegressor  : Memprediksi Sisa Umur Simpan (Remaining Shelf-Life / Hari)
 *  2. RandomForestClassifier : Mengklasifikasikan Fase Kesegaran & Pembusukan (4 Kelas)
 *  - Mendukung Bootstrap Aggregating (Bagging), Out-of-Bag (OOB) validation,
 *    80/20 Test Split (R², RMSE, MAE, Accuracy, Macro-F1, Confusion Matrix),
 *    Mean Decrease Impurity (MDI) Feature Importance, Live Tree Path Visualization,
 *    serta Pelatihan Ulang (Retraining) dari data sensor dinamis / unggahan CSV!
 */

(function (root) {
  const CLASS_LABELS = [
    'SEGAR OPTIMAL',
    'STRES MIKROKLIMAT',
    'PRA-PEMBUSUKAN',
    'PEMBUSUKAN AKTIF'
  ];

  const CLASS_COLORS = ['#10b981', '#38bdf8', '#f59e0b', '#ef4444'];

  // Deterministic PRNG (Mulberry32) agar hasil eksperimen stabil & dapat direproduksi
  function createRNG(seed = 20261230) {
    let a = seed >>> 0;
    return function () {
      let t = (a += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Hitung psikrometrik untuk feature engineering ML
  function calcPsychroFeatures(tempC, humPct) {
    const rh = Math.min(100, Math.max(1, humPct));
    const alpha = (17.27 * tempC) / (237.3 + tempC) + Math.log(rh / 100);
    const dewPoint = (237.3 * alpha) / (17.27 - alpha);
    const svp = 0.61078 * Math.exp((17.27 * tempC) / (tempC + 237.3));
    const vpd = Math.max(0, svp * (1 - rh / 100));
    return {
      vpd_kpa: Number(vpd.toFixed(3)),
      dew_point_c: Number(dewPoint.toFixed(2))
    };
  }

  // =========================================================================
  // 1. GENERATOR DATASET PASCAPANEN HORTIKULTURA REALISTIS
  // =========================================================================
  function generateHorticultureDataset(commodity, nSamples = 320, seed = 42) {
    const rng = createRNG(seed);
    const comm = commodity || {
      name: 'Sawi Putih',
      tempMax: 28.0,
      optimalTemp: 4.0,
      humMin: 80.0,
      gasMax: 400.0,
      baseShelfLifeDays: 21,
      q10: 2.15
    };

    const rows = [];

    for (let i = 0; i < nSamples; i++) {
      // Bagi ke 5 rezim penyimpanan agar distribusi ruang fitur merata
      const regime = i % 5;
      let temp, hum, ppm, gasDelta;

      if (regime === 0) {
        // Cold storage optimal
        temp = comm.optimalTemp + rng() * 8.0;
        hum = comm.humMin + 5 + rng() * (98 - comm.humMin - 5);
        ppm = 65 + rng() * 75;
        gasDelta = (rng() - 0.45) * 6;
      } else if (regime === 1) {
        // Penyimpanan sejuk / AC
        temp = 13 + rng() * 11;
        hum = comm.humMin - 2 + rng() * 15;
        ppm = 90 + rng() * 135;
        gasDelta = (rng() - 0.3) * 12;
      } else if (regime === 2) {
        // Suhu ruang tropis normal (kondisi umum pengujian ESP32)
        temp = 23 + rng() * 6.2;
        hum = 76 + rng() * 17;
        ppm = 95 + rng() * 220;
        gasDelta = rng() * 18;
      } else if (regime === 3) {
        // Stres panas & kelembapan rendah (transpirasi tinggi)
        temp = comm.tempMax + rng() * 8.5;
        hum = 54 + rng() * (comm.humMin - 52);
        ppm = 190 + rng() * 230;
        gasDelta = 8 + rng() * 32;
      } else {
        // Fase fermentasi / pembusukan aktif (lonjakan VOC/NH3 MQ-135)
        temp = 21 + rng() * 14;
        hum = 68 + rng() * 29;
        ppm = comm.gasMax * 0.9 + rng() * 460;
        gasDelta = 22 + rng() * 75;
      }

      const psych = calcPsychroFeatures(temp, hum);

      // Ground-truth non-linear shelf-life response dengan interaksi suhu-VPD-VOC + noise biologis
      const q10 = comm.q10 || 2.15;
      const tRef = comm.optimalTemp ?? 4.0;
      const baseDays = comm.baseShelfLifeDays || 21;

      const thermalRate = Math.pow(q10, Math.max(0, temp - tRef) / 10);
      const humDeficit = Math.max(0, (comm.humMin || 80) - hum);
      const vpdStress = 1 + (humDeficit / 100) * 1.85 + Math.max(0, psych.vpd_kpa - 0.65) * 0.35;
      const vocDecay = 1 + Math.pow(Math.max(0, ppm - 105) / comm.gasMax, 1.3) * 1.9;
      const surgePenalty = 1 + Math.max(0, gasDelta) * 0.005;

      const noise = 1 + (rng() - 0.5) * 0.08;
      const shelfLifeDays = Math.max(
        0.2,
        Math.min(baseDays * 1.05, (baseDays / (thermalRate * vpdStress * vocDecay * surgePenalty)) * noise)
      );

      // Label kelas kualitas 0..3 selaras dengan threshold HorticultureSmartBox (1).ino
      let cls = 0;
      if (ppm > comm.gasMax || (ppm > comm.gasMax * 0.85 && gasDelta > 25) || shelfLifeDays < 1.2) {
        cls = 3; // PEMBUSUKAN AKTIF
      } else if (ppm > comm.gasMax * 0.62 || (temp > comm.tempMax + 2.0 && hum < comm.humMin - 5)) {
        cls = 2; // PRA-PEMBUSUKAN
      } else if (temp > comm.tempMax || hum < comm.humMin) {
        cls = 1; // STRES MIKROKLIMAT
      } else {
        cls = 0; // SEGAR OPTIMAL
      }

      rows.push({
        temperature_c: Number(temp.toFixed(2)),
        humidity_pct: Number(hum.toFixed(2)),
        mq135_ppm: Number(ppm.toFixed(2)),
        vpd_kpa: psych.vpd_kpa,
        dew_point_c: psych.dew_point_c,
        gas_rate_ppm: Number(gasDelta.toFixed(2)),
        remaining_days: Number(shelfLifeDays.toFixed(2)),
        spoilage_class: cls
      });
    }

    return rows;
  }

  // =========================================================================
  // 2. CART DECISION TREE BUILDER (REGRESSION & CLASSIFICATION)
  // =========================================================================
  function sampleFeaturesSubset(nFeatures, mtry, rng) {
    const indices = Array.from({ length: nFeatures }, (_, i) => i);
    for (let i = nFeatures - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = indices[i];
      indices[i] = indices[j];
      indices[j] = tmp;
    }
    return indices.slice(0, mtry);
  }

  function computeVariance(yArr, indices) {
    const n = indices.length;
    if (n <= 1) return { mean: n === 1 ? yArr[indices[0]] : 0, variance: 0 };
    let sum = 0;
    for (let i = 0; i < n; i++) sum += yArr[indices[i]];
    const mean = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const d = yArr[indices[i]] - mean;
      sq += d * d;
    }
    return { mean, variance: sq / n };
  }

  function computeGini(yArr, indices, numClasses) {
    const counts = new Array(numClasses).fill(0);
    const n = indices.length;
    if (n === 0) return { counts, gini: 0, majority: 0 };
    for (let i = 0; i < n; i++) counts[yArr[indices[i]]]++;
    let sumSq = 0;
    let majority = 0;
    for (let c = 0; c < numClasses; c++) {
      const p = counts[c] / n;
      sumSq += p * p;
      if (counts[c] > counts[majority]) majority = c;
    }
    return { counts, gini: 1 - sumSq, majority };
  }

  function buildRegressionTree(X, y, indices, depth, params, rng, importances) {
    const { mean, variance } = computeVariance(y, indices);
    const n = indices.length;

    if (depth >= params.maxDepth || n < params.minSamplesSplit || variance < 1e-5) {
      return { isLeaf: true, value: mean, samples: n, depth };
    }

    const nFeatures = X[0].length;
    const featSubset = sampleFeaturesSubset(nFeatures, params.mtry, rng);

    let bestGain = 0;
    let bestFeat = -1;
    let bestThresh = 0;
    let bestLeft = null;
    let bestRight = null;

    for (const fIdx of featSubset) {
      // Ambil kandidat threshold kuantil agar cepat & akurat
      const vals = indices.map((i) => X[i][fIdx]).sort((a, b) => a - b);
      const step = Math.max(1, Math.floor(vals.length / 14));

      for (let k = step; k < vals.length - 1; k += step) {
        const thr = (vals[k] + vals[k + 1]) * 0.5;
        if (vals[k] === vals[k + 1]) continue;

        const leftIdx = [];
        const rightIdx = [];
        for (let i = 0; i < n; i++) {
          const rowIdx = indices[i];
          if (X[rowIdx][fIdx] <= thr) leftIdx.push(rowIdx);
          else rightIdx.push(rowIdx);
        }

        if (leftIdx.length < 2 || rightIdx.length < 2) continue;

        const vL = computeVariance(y, leftIdx).variance;
        const vR = computeVariance(y, rightIdx).variance;
        const gain = variance - (leftIdx.length / n) * vL - (rightIdx.length / n) * vR;

        if (gain > bestGain) {
          bestGain = gain;
          bestFeat = fIdx;
          bestThresh = thr;
          bestLeft = leftIdx;
          bestRight = rightIdx;
        }
      }
    }

    if (bestFeat === -1 || bestGain <= 1e-6) {
      return { isLeaf: true, value: mean, samples: n, depth };
    }

    // Akumulasi Mean Decrease Impurity (MDI) terbobot jumlah sampel
    importances[bestFeat] += bestGain * n;

    return {
      isLeaf: false,
      featureIndex: bestFeat,
      threshold: bestThresh,
      value: mean,
      samples: n,
      depth,
      left: buildRegressionTree(X, y, bestLeft, depth + 1, params, rng, importances),
      right: buildRegressionTree(X, y, bestRight, depth + 1, params, rng, importances)
    };
  }

  function buildClassificationTree(X, y, indices, depth, params, rng, importances, numClasses) {
    const { counts, gini, majority } = computeGini(y, indices, numClasses);
    const n = indices.length;

    if (depth >= params.maxDepth || n < params.minSamplesSplit || gini < 1e-5) {
      return { isLeaf: true, majority, counts, samples: n, depth };
    }

    const nFeatures = X[0].length;
    const featSubset = sampleFeaturesSubset(nFeatures, params.mtry, rng);

    let bestGain = 0;
    let bestFeat = -1;
    let bestThresh = 0;
    let bestLeft = null;
    let bestRight = null;

    for (const fIdx of featSubset) {
      const vals = indices.map((i) => X[i][fIdx]).sort((a, b) => a - b);
      const step = Math.max(1, Math.floor(vals.length / 14));

      for (let k = step; k < vals.length - 1; k += step) {
        const thr = (vals[k] + vals[k + 1]) * 0.5;
        if (vals[k] === vals[k + 1]) continue;

        const leftIdx = [];
        const rightIdx = [];
        for (let i = 0; i < n; i++) {
          const rowIdx = indices[i];
          if (X[rowIdx][fIdx] <= thr) leftIdx.push(rowIdx);
          else rightIdx.push(rowIdx);
        }

        if (leftIdx.length < 2 || rightIdx.length < 2) continue;

        const gL = computeGini(y, leftIdx, numClasses).gini;
        const gR = computeGini(y, rightIdx, numClasses).gini;
        const gain = gini - (leftIdx.length / n) * gL - (rightIdx.length / n) * gR;

        if (gain > bestGain) {
          bestGain = gain;
          bestFeat = fIdx;
          bestThresh = thr;
          bestLeft = leftIdx;
          bestRight = rightIdx;
        }
      }
    }

    if (bestFeat === -1 || bestGain <= 1e-6) {
      return { isLeaf: true, majority, counts, samples: n, depth };
    }

    importances[bestFeat] += bestGain * n;

    return {
      isLeaf: false,
      featureIndex: bestFeat,
      threshold: bestThresh,
      majority,
      counts,
      samples: n,
      depth,
      left: buildClassificationTree(X, y, bestLeft, depth + 1, params, rng, importances, numClasses),
      right: buildClassificationTree(X, y, bestRight, depth + 1, params, rng, importances, numClasses)
    };
  }

  function predictTreeReg(node, xVec) {
    let cur = node;
    while (!cur.isLeaf) {
      cur = xVec[cur.featureIndex] <= cur.threshold ? cur.left : cur.right;
    }
    return cur.value;
  }

  function predictTreeCls(node, xVec) {
    let cur = node;
    while (!cur.isLeaf) {
      cur = xVec[cur.featureIndex] <= cur.threshold ? cur.left : cur.right;
    }
    return cur;
  }

  function countTreeNodes(node) {
    if (!node) return 0;
    if (node.isLeaf) return 1;
    return 1 + countTreeNodes(node.left) + countTreeNodes(node.right);
  }

  // =========================================================================
  // 3. DUAL RANDOM FOREST ENSEMBLE CLASS
  // =========================================================================
  class SmartBoxRandomForest {
    constructor() {
      this.featureMeta = [
        { key: 'temperature_c', label: 'Suhu Ruang (°C)' },
        { key: 'humidity_pct', label: 'Kelembapan (%)' },
        { key: 'mq135_ppm', label: 'Gas VOC MQ-135 (ppm)' },
        { key: 'vpd_kpa', label: 'Defisit Tekanan Uap / VPD (kPa)' },
        { key: 'dew_point_c', label: 'Titik Embun (°C)' },
        { key: 'gas_rate_ppm', label: 'Laju Kenaikan Gas ΔPPM' }
      ];
      this.regTrees = [];
      this.clsTrees = [];
      this.hyperparams = {
        nEstimators: 45,
        maxDepth: 7,
        minSamplesSplit: 5,
        datasetSize: 320,
        seed: 2026
      };
      this.metrics = null;
      this.featureImportances = [];
      this.lastDataset = [];
    }

    extractFeatureVector(sample, prevSample = null) {
      const t = Number.isFinite(Number(sample.temperature_c)) ? Number(sample.temperature_c) : 24.5;
      const h = Number.isFinite(Number(sample.humidity_pct)) ? Number(sample.humidity_pct) : 85.0;
      const g = Number.isFinite(Number(sample.mq135_ppm)) ? Number(sample.mq135_ppm) : 110.0;

      const psych = (Number.isFinite(Number(sample.vpd_kpa)) && Number.isFinite(Number(sample.dew_point_c)))
        ? { vpd_kpa: Number(sample.vpd_kpa), dew_point_c: Number(sample.dew_point_c) }
        : calcPsychroFeatures(t, h);

      let gasRate = 0;
      if (Number.isFinite(Number(sample.gas_rate_ppm))) {
        gasRate = Number(sample.gas_rate_ppm);
      } else if (prevSample && Number.isFinite(Number(prevSample.mq135_ppm))) {
        gasRate = g - Number(prevSample.mq135_ppm);
      }

      return [t, h, g, psych.vpd_kpa, psych.dew_point_c, gasRate];
    }

    train(commodity, customOptions = {}, extraRecords = []) {
      const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      this.hyperparams = { ...this.hyperparams, ...customOptions };

      const { nEstimators, maxDepth, minSamplesSplit, datasetSize, seed } = this.hyperparams;
      const rng = createRNG(seed);

      // Gabungkan dataset sintetik pascapanen + rekaman riil apabila tersedia
      const synthetic = generateHorticultureDataset(commodity, datasetSize, seed);
      const merged = [...synthetic];

      if (Array.isArray(extraRecords) && extraRecords.length > 0) {
        for (let i = 0; i < extraRecords.length; i++) {
          const rec = extraRecords[i];
          if (!Number.isFinite(Number(rec.temperature_c)) || !Number.isFinite(Number(rec.mq135_ppm))) continue;
          const prev = i > 0 ? extraRecords[i - 1] : null;
          const vec = this.extractFeatureVector(rec, prev);
          if (Number.isFinite(Number(rec.remaining_days))) {
            merged.push({
              temperature_c: vec[0],
              humidity_pct: vec[1],
              mq135_ppm: vec[2],
              vpd_kpa: vec[3],
              dew_point_c: vec[4],
              gas_rate_ppm: vec[5],
              remaining_days: Number(rec.remaining_days),
              spoilage_class: Number.isFinite(Number(rec.spoilage_class)) ? Number(rec.spoilage_class) : 0
            });
          }
        }
      }

      this.lastDataset = merged;

      // Acak urutan baris untuk 80/20 Train-Test Split
      const shuffled = [...merged];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = shuffled[i];
        shuffled[i] = shuffled[j];
        shuffled[j] = tmp;
      }

      const splitIdx = Math.max(20, Math.floor(shuffled.length * 0.8));
      const trainRows = shuffled.slice(0, splitIdx);
      const testRows = shuffled.slice(splitIdx);

      const X_train = trainRows.map((r) => this.extractFeatureVector(r));
      const y_reg_train = trainRows.map((r) => r.remaining_days);
      const y_cls_train = trainRows.map((r) => r.spoilage_class);

      const nFeatures = this.featureMeta.length;
      const mtry = Math.max(2, Math.round(Math.sqrt(nFeatures)) + 1); // mtry = 3 dari 6 fitur

      const regImp = new Array(nFeatures).fill(0);
      const clsImp = new Array(nFeatures).fill(0);

      this.regTrees = [];
      this.clsTrees = [];

      // OOB accumulators
      const oobSum = new Array(X_train.length).fill(0);
      const oobCount = new Array(X_train.length).fill(0);

      let totalNodes = 0;

      for (let t = 0; t < nEstimators; t++) {
        const bootIndices = [];
        const inBag = new Uint8Array(X_train.length);
        for (let i = 0; i < X_train.length; i++) {
          const pick = Math.floor(rng() * X_train.length);
          bootIndices.push(pick);
          inBag[pick] = 1;
        }

        const rTree = buildRegressionTree(
          X_train, y_reg_train, bootIndices, 0,
          { maxDepth, minSamplesSplit, mtry }, rng, regImp
        );
        const cTree = buildClassificationTree(
          X_train, y_cls_train, bootIndices, 0,
          { maxDepth, minSamplesSplit, mtry }, rng, clsImp, CLASS_LABELS.length
        );

        this.regTrees.push(rTree);
        this.clsTrees.push(cTree);
        totalNodes += countTreeNodes(rTree) + countTreeNodes(cTree);

        // Evaluasi OOB pada sampel yang tidak terpilih di bootstrap pohon ke-t
        for (let i = 0; i < X_train.length; i++) {
          if (!inBag[i]) {
            oobSum[i] += predictTreeReg(rTree, X_train[i]);
            oobCount[i]++;
          }
        }
      }

      // Hitung Feature Importance gabungan (MDI Regresi + Klasifikasi, dinormalisasi 100%)
      const regTotal = regImp.reduce((a, b) => a + b, 0) || 1;
      const clsTotal = clsImp.reduce((a, b) => a + b, 0) || 1;
      this.featureImportances = this.featureMeta.map((f, idx) => {
        const combined = ((regImp[idx] / regTotal) * 0.55 + (clsImp[idx] / clsTotal) * 0.45) * 100;
        return {
          key: f.key,
          label: f.label,
          importancePct: Number(combined.toFixed(1))
        };
      }).sort((a, b) => b.importancePct - a.importancePct);

      // Evaluasi Test Set (20% Unseen Data)
      const X_test = testRows.map((r) => this.extractFeatureVector(r));
      const y_reg_test = testRows.map((r) => r.remaining_days);
      const y_cls_test = testRows.map((r) => r.spoilage_class);

      let ssRes = 0;
      let ssTot = 0;
      let absErrSum = 0;
      const yMeanTest = y_reg_test.reduce((a, b) => a + b, 0) / (y_reg_test.length || 1);

      const cm = Array.from({ length: CLASS_LABELS.length }, () => new Array(CLASS_LABELS.length).fill(0));
      let correctCls = 0;

      for (let i = 0; i < X_test.length; i++) {
        const pred = this.predictVector(X_test[i]);
        const err = y_reg_test[i] - pred.predictedDays;
        ssRes += err * err;
        ssTot += Math.pow(y_reg_test[i] - yMeanTest, 2);
        absErrSum += Math.abs(err);

        const actualC = y_cls_test[i];
        const predC = pred.classIndex;
        cm[actualC][predC]++;
        if (actualC === predC) correctCls++;
      }

      // Hitung OOB R²
      let oobRes = 0;
      let oobTot = 0;
      const validOobActuals = [];
      for (let i = 0; i < X_train.length; i++) {
        if (oobCount[i] > 0) validOobActuals.push(y_reg_train[i]);
      }
      const oobMean = validOobActuals.reduce((a, b) => a + b, 0) / (validOobActuals.length || 1);
      for (let i = 0; i < X_train.length; i++) {
        if (oobCount[i] > 0) {
          const oobPred = oobSum[i] / oobCount[i];
          oobRes += Math.pow(y_reg_train[i] - oobPred, 2);
          oobTot += Math.pow(y_reg_train[i] - oobMean, 2);
        }
      }

      const nTest = Math.max(1, X_test.length);
      const r2 = Math.max(0, 1 - ssRes / (ssTot || 1));
      const oobR2 = Math.max(0, 1 - oobRes / (oobTot || 1));
      const rmse = Math.sqrt(ssRes / nTest);
      const mae = absErrSum / nTest;
      const accuracyPct = (correctCls / nTest) * 100;

      const t1 = (typeof performance !== 'undefined' ? performance.now() : Date.now());

      this.metrics = {
        nEstimators,
        maxDepth,
        mtry,
        trainSize: X_train.length,
        testSize: X_test.length,
        totalNodes,
        trainTimeMs: Math.max(1, Math.round(t1 - t0)),
        r2Score: Number(r2.toFixed(4)),
        oobR2Score: Number(oobR2.toFixed(4)),
        rmseDays: Number(rmse.toFixed(2)),
        maeDays: Number(mae.toFixed(2)),
        accuracyPct: Number(accuracyPct.toFixed(1)),
        confusionMatrix: cm
      };

      return this.metrics;
    }

    predictVector(xVec) {
      if (!this.regTrees.length) return null;

      // 1. Regression Ensemble Aggregation
      const treePreds = this.regTrees.map((tree) => predictTreeReg(tree, xVec));
      const meanDays = treePreds.reduce((a, b) => a + b, 0) / treePreds.length;
      const variance = treePreds.reduce((acc, v) => acc + Math.pow(v - meanDays, 2), 0) / treePreds.length;
      const stdDev = Math.sqrt(variance);

      // 2. Classification Majority & Soft Probability Voting across Trees
      const voteProbs = new Array(CLASS_LABELS.length).fill(0);
      const hardVotes = new Array(CLASS_LABELS.length).fill(0);

      for (const tree of this.clsTrees) {
        const leaf = predictTreeCls(tree, xVec);
        hardVotes[leaf.majority]++;
        const leafTotal = leaf.samples || 1;
        for (let c = 0; c < CLASS_LABELS.length; c++) {
          voteProbs[c] += (leaf.counts[c] || 0) / leafTotal;
        }
      }

      const nT = this.clsTrees.length;
      const probabilities = voteProbs.map((p, idx) => ({
        index: idx,
        label: CLASS_LABELS[idx],
        color: CLASS_COLORS[idx],
        pct: Number(((p / nT) * 100).toFixed(1)),
        treeVotes: hardVotes[idx]
      }));

      let bestClass = 0;
      for (let c = 1; c < probabilities.length; c++) {
        if (probabilities[c].pct > probabilities[bestClass].pct) bestClass = c;
      }

      const wholeDays = Math.floor(meanDays);
      const remHours = Math.round((meanDays - wholeDays) * 24);

      return {
        predictedDays: Number(meanDays.toFixed(2)),
        wholeDays,
        remHours,
        stdDevDays: Number(stdDev.toFixed(2)),
        treePredictions: treePreds,
        classIndex: bestClass,
        classLabel: CLASS_LABELS[bestClass],
        classColor: CLASS_COLORS[bestClass],
        confidencePct: probabilities[bestClass].pct,
        probabilities
      };
    }

    predictSample(sample, prevSample = null) {
      const xVec = this.extractFeatureVector(sample, prevSample);
      return {
        features: xVec,
        ...this.predictVector(xVec)
      };
    }

    // =======================================================================
    // 4. INTERACTIVE DECISION TREE VISUALIZER (WITH LIVE SENSOR PATH!)
    // =======================================================================
    drawDecisionTree(canvasId, treeIndex = 0, liveSample = null) {
      if (typeof document === 'undefined') return;
      const canvas = document.getElementById(canvasId);
      if (!canvas || !this.regTrees.length) return;

      const tree = this.regTrees[Math.max(0, Math.min(this.regTrees.length - 1, treeIndex))];
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);

      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.scale(dpr, dpr);

      const W = rect.width;
      const H = rect.height;
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';

      ctx.clearRect(0, 0, W, H);

      const xVec = liveSample ? this.extractFeatureVector(liveSample) : null;
      const activeNodes = new Set();
      if (xVec) {
        let cur = tree;
        while (cur) {
          activeNodes.add(cur);
          if (cur.isLeaf) break;
          cur = xVec[cur.featureIndex] <= cur.threshold ? cur.left : cur.right;
        }
      }

      const maxDrawDepth = 3; // Tampilkan 4 level atas pohon agar rapi & mudah dibaca
      const shortNames = ['Suhu', 'RH', 'VOC', 'VPD', 'Embun', 'ΔGas'];

      const drawNode = (node, x, y, spreadX, depth) => {
        if (!node) return;
        const isActive = activeNodes.has(node);

        if (!node.isLeaf && depth < maxDrawDepth) {
          const leftX = x - spreadX;
          const rightX = x + spreadX;
          const childY = y + 72;

          // Cabang Kiri (<=)
          const leftActive = isActive && activeNodes.has(node.left);
          ctx.beginPath();
          ctx.moveTo(x, y + 16);
          ctx.lineTo(leftX, childY - 16);
          ctx.strokeStyle = leftActive ? '#10b981' : (isLight ? 'rgba(15,60,40,0.2)' : 'rgba(148,184,168,0.22)');
          ctx.lineWidth = leftActive ? 2.6 : 1.2;
          ctx.stroke();

          // Cabang Kanan (>)
          const rightActive = isActive && activeNodes.has(node.right);
          ctx.beginPath();
          ctx.moveTo(x, y + 16);
          ctx.lineTo(rightX, childY - 16);
          ctx.strokeStyle = rightActive ? '#10b981' : (isLight ? 'rgba(15,60,40,0.2)' : 'rgba(148,184,168,0.22)');
          ctx.lineWidth = rightActive ? 2.6 : 1.2;
          ctx.stroke();

          drawNode(node.left, leftX, childY, spreadX * 0.5, depth + 1);
          drawNode(node.right, rightX, childY, spreadX * 0.5, depth + 1);
        }

        // Kotak Node
        const boxW = depth === 0 ? 132 : depth === 1 ? 118 : depth === 2 ? 98 : 76;
        const boxH = 34;
        ctx.beginPath();
        ctx.roundRect(x - boxW / 2, y - boxH / 2, boxW, boxH, 8);

        if (isActive) {
          ctx.fillStyle = node.isLeaf || depth === maxDrawDepth
            ? 'rgba(16, 185, 129, 0.28)'
            : 'rgba(139, 92, 246, 0.28)';
          ctx.strokeStyle = node.isLeaf || depth === maxDrawDepth ? '#34d399' : '#c4b5fd';
          ctx.lineWidth = 2;
        } else {
          ctx.fillStyle = isLight ? '#ffffff' : 'rgba(13, 29, 24, 0.92)';
          ctx.strokeStyle = isLight ? 'rgba(16,185,129,0.28)' : 'rgba(52,211,153,0.22)';
          ctx.lineWidth = 1;
        }
        ctx.fill();
        ctx.stroke();

        // Teks Node
        ctx.textAlign = 'center';
        ctx.fillStyle = isLight ? '#0a221a' : '#ecfdf5';
        ctx.font = `700 ${depth >= 3 ? '9.5px' : '10.5px'} "JetBrains Mono", monospace`;

        if (node.isLeaf || depth === maxDrawDepth) {
          ctx.fillText(`${node.value.toFixed(1)} hr`, x, y - 1);
          ctx.font = '9px "Plus Jakarta Sans", sans-serif';
          ctx.fillStyle = isLight ? '#4b6b5e' : '#9fb8ad';
          ctx.fillText(`n=${node.samples}`, x, y + 11);
        } else {
          const fname = shortNames[node.featureIndex] || `F${node.featureIndex}`;
          ctx.fillText(`${fname} ≤ ${node.threshold.toFixed(1)}`, x, y - 1);
          ctx.font = '9px "Plus Jakarta Sans", sans-serif';
          ctx.fillStyle = isLight ? '#4b6b5e' : '#9fb8ad';
          ctx.fillText(`μ=${node.value.toFixed(1)}h (n=${node.samples})`, x, y + 11);
        }
      };

      drawNode(tree, W / 2, 32, W * 0.23, 0);
      ctx.restore();
    }

    // Ekspor skrip Python Scikit-Learn siap pakai untuk laporan penelitian / skripsi
    generatePythonScript(commodityName = 'Sawi Putih') {
      return `"""
Smart Box Hortikultura - Pelatihan & Evaluasi Random Forest (Scikit-Learn)
Komoditas : ${commodityName}
Jalankan  : pip install pandas scikit-learn numpy
            python train_random_forest_smartbox.py
"""
import pandas as pd
import numpy as np
from sklearn.model_selection import train_test_split
from sklearn.ensemble import RandomForestRegressor, RandomForestClassifier
from sklearn.metrics import r2_score, mean_squared_error, mean_absolute_error, classification_report

# 1. Muat dataset CSV yang diekspor dari Web Smart Box Hortikultura
df = pd.read_csv("dataset_random_forest_smartbox.csv")

features = ["temperature_c", "humidity_pct", "mq135_ppm", "vpd_kpa", "dew_point_c", "gas_rate_ppm"]
X = df[features]
y_reg = df["remaining_days"]
y_cls = df["spoilage_class"]

X_train, X_test, yr_train, yr_test, yc_train, yc_test = train_test_split(
    X, y_reg, y_cls, test_size=0.2, random_state=${this.hyperparams.seed}
)

# 2. Latih Random Forest Regressor (Prediksi Sisa Umur Simpan)
rf_reg = RandomForestRegressor(
    n_estimators=${this.hyperparams.nEstimators},
    max_depth=${this.hyperparams.maxDepth},
    min_samples_split=${this.hyperparams.minSamplesSplit},
    oob_score=True,
    random_state=${this.hyperparams.seed}
)
rf_reg.fit(X_train, yr_train)
pred_days = rf_reg.predict(X_test)

print("=== EVALUASI RANDOM FOREST REGRESSOR (UMUR SIMPAN) ===")
print(f"R² Score  : {r2_score(yr_test, pred_days):.4f}")
print(f"OOB R²    : {rf_reg.oob_score_:.4f}")
print(f"RMSE      : {np.sqrt(mean_squared_error(yr_test, pred_days)):.3f} hari")
print(f"MAE       : {mean_absolute_error(yr_test, pred_days):.3f} hari\\n")

# 3. Latih Random Forest Classifier (Klasifikasi Fase Pembusukan)
rf_cls = RandomForestClassifier(
    n_estimators=${this.hyperparams.nEstimators},
    max_depth=${this.hyperparams.maxDepth},
    random_state=${this.hyperparams.seed}
)
rf_cls.fit(X_train, yc_train)
pred_cls = rf_cls.predict(X_test)

print("=== EVALUASI RANDOM FOREST CLASSIFIER ===")
print(classification_report(yc_test, pred_cls, target_names=${JSON.stringify(CLASS_LABELS)}))

print("=== FEATURE IMPORTANCE ===")
for name, imp in sorted(zip(features, rf_reg.feature_importances_), key=lambda x: -x[1]):
    print(f"  {name:<16}: {imp*100:.2f}%")
`;
    }
  }

  const exported = {
    SmartBoxRandomForest,
    CLASS_LABELS,
    CLASS_COLORS,
    generateHorticultureDataset
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  root.SmartBoxML = exported;
})(typeof window !== 'undefined' ? window : globalThis);
