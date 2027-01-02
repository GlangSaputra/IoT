/*
 * Horticulture Smart Box - ESP32 Firmware v2.0 (Wi-Fi Mobile Portal + Cloud IoT)
 * ==============================================================================
 * Project  : IoT-Based Microclimate & Spoilage Gas Monitoring and Remaining
 *            Shelf-Life Prediction of Napa Cabbage (Sawi Putih)
 * Hardware : ESP32 DevKit V1 (30-Pin)
 *            - DHT22 (3-Pin Module) -> GPIO 4 (D4), VCC 3V3, GND
 *            - MQ-135 Gas Sensor    -> AO to GPIO 34 (D34 / ADC1), VCC VIN (5V), GND
 *            - Tombol BOOT Bawaan   -> GPIO 0 (Tahan 3 detik untuk buka Hotspot Wi-Fi HP)
 *
 * Fitur Pengaturan Wi-Fi Fleksibel (Tanpa Upload Ulang Kode Saat Pindah Rumah!):
 *   1. Hotspot HP Otomatis ("SmartBox-Setup" -> http://192.168.4.1):
 *      Jika dibawa pindah rumah dan Wi-Fi lama tidak ditemukan dalam 15 detik
 *      (atau tombol BOOT ditahan 3 detik), ESP32 memancarkan Wi-Fi "SmartBox-Setup".
 *      Sambungkan HP ke Wi-Fi "SmartBox-Setup", pilih Wi-Fi rumah baru, simpan!
 *   2. Memori Permanen NVS (Preferences.h):
 *      Wi-Fi baru tersimpan permanen di chip ESP32 (aman walau listrik mati).
 *   3. Update Wi-Fi via Web Dashboard (OTA) & USB Web Serial.
 *
 * Libraries required (sama seperti sebelumnya, TANPA library tambahan baru!):
 *   1. "DHT sensor library" by Adafruit
 *   2. "Adafruit Unified Sensor" by Adafruit
 *   (WebServer, DNSServer, dan Preferences sudah bawaan resmi board ESP32)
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

// ============================================================================
// 1. KONFIGURASI DEFAULT AWAL & SERVER CLOUD VERCEL
// ============================================================================
const char* DEFAULT_WIFI_SSID = "Roby";       // Wi-Fi awal jika memori NVS masih kosong
const char* DEFAULT_WIFI_PASS = "20072005";
const char* AP_HOTSPOT_NAME   = "SmartBox-Setup"; // Nama Wi-Fi pengaturan di HP

// Endpoint Cloud Vercel (aktif 24/7 dari jaringan internet/rumah mana saja)
const char* DEFAULT_SERVER_URL = "https://smart-box-hortikultura.vercel.app/api/telemetry";

const char* DEVICE_ID = "SMARTBOX-01";
const char* COMMODITY = "Sawi Putih";
const unsigned long SEND_INTERVAL_MS   = 60000UL; // Interval kirim (60 detik)
const unsigned long PORTAL_TIMEOUT_MS  = 180000UL; // Coba ulang Wi-Fi otomatis setelah 3 menit di mode portal

// ============================================================================
// 2. KONFIGURASI PIN, KALIBRASI MQ-135 (R0 = 0.75f), & THRESHOLD
// ============================================================================
#define DHTPIN       4    // Pin D4 (GPIO4)
#define DHTTYPE      DHT22
#define MQ135_PIN    34   // Pin D34 (GPIO34 / ADC1_CH6)
#define BOOT_BTN_PIN 0    // Tombol BOOT bawaan ESP32 (tahan 3 detik = ganti Wi-Fi via HP)

const float MQ135_DIVIDER_FACTOR = 2.0f;
const float MQ135_VCC_V          = 5.0f;
const float MQ135_RL_KOHM        = 1.0f;
const float MQ135_R0_KOHM        = 0.75f;   // Terkalibrasi udara bersih (~100 ppm pada Raw ~1568)
const float MQ135_PARA           = 116.6020682f;
const float MQ135_PARB           = 2.769034857f;
const uint8_t MQ135_SAMPLES      = 10;

const float TEMP_MAX_C           = 28.0f;
const float HUMIDITY_MIN_P       = 80.0f;
const float MQ135_MAX_PPM        = 400.0f;

const char* NTP_SERVER_1         = "pool.ntp.org";
const char* NTP_SERVER_2         = "time.nist.gov";
const long  GMT_OFFSET_SEC       = 7 * 3600;
const int   DAYLIGHT_OFFSET_SEC  = 0;

const uint8_t  DHT_MAX_RETRIES   = 3;
const uint16_t HTTP_TIMEOUT_MS   = 10000;
const uint16_t WIFI_TIMEOUT_MS   = 15000;

DHT dht(DHTPIN, DHTTYPE);
Preferences prefs;
WebServer portalServer(80);
DNSServer dnsServer;

String savedSsid1, savedPass1;
String savedSsid2, savedPass2;
String serverUrl;

bool portalActive        = false;
bool portalSavedFlag     = false;
unsigned long portalStartMs = 0;
unsigned long lastSendMs    = 0;
bool firstCycleDone         = false;

// ============================================================================
// 3. MANAJEMEN MEMORI PERMANEN NVS & HOTSPOT CAPTIVE PORTAL HP
// ============================================================================
void loadWifiCredentials() {
  prefs.begin("smartbox", false);
  savedSsid1 = prefs.getString("ssid1", DEFAULT_WIFI_SSID);
  savedPass1 = prefs.getString("pass1", DEFAULT_WIFI_PASS);
  savedSsid2 = prefs.getString("ssid2", "");
  savedPass2 = prefs.getString("pass2", "");
  serverUrl  = prefs.getString("srv", DEFAULT_SERVER_URL);
  prefs.end();
}

void savePrimaryWifi(const String& ssid, const String& pass) {
  prefs.begin("smartbox", false);
  // Geser Wi-Fi sebelumnya ke slot cadangan (agar tetap ingat rumah sebelumnya)
  String oldSsid = prefs.getString("ssid1", "");
  String oldPass = prefs.getString("pass1", "");
  if (oldSsid.length() > 0 && oldSsid != ssid) {
    prefs.putString("ssid2", oldSsid);
    prefs.putString("pass2", oldPass);
    savedSsid2 = oldSsid;
    savedPass2 = oldPass;
  }
  prefs.putString("ssid1", ssid);
  prefs.putString("pass1", pass);
  prefs.end();

  savedSsid1 = ssid;
  savedPass1 = pass;
  Serial.printf("[NVS] Wi-Fi baru disimpan permanen: %s\n", ssid.c_str());
}

void saveBackupWifi(const String& ssid, const String& pass) {
  prefs.begin("smartbox", false);
  prefs.putString("ssid2", ssid);
  prefs.putString("pass2", pass);
  prefs.end();
  savedSsid2 = ssid;
  savedPass2 = pass;
  Serial.printf("[NVS] Wi-Fi tujuan/cadangan disimpan: %s\n", ssid.c_str());
}

bool tryConnectSingleNetwork(const String& ssid, const String& pass) {
  if (ssid.length() == 0) return false;
  Serial.printf("[Wi-Fi] Mencoba menghubungkan ke \"%s\" ", ssid.c_str());

  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  delay(100);
  WiFi.begin(ssid.c_str(), pass.c_str());

  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - t0) < WIFI_TIMEOUT_MS) {
    delay(400);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[Wi-Fi] Terhubung ke %s! IP: %s | RSSI: %d dBm\n",
                  WiFi.SSID().c_str(), WiFi.localIP().toString().c_str(), WiFi.RSSI());
    return true;
  }
  return false;
}

// Halaman HTML Mobile-Friendly saat HP tersambung ke Hotspot "SmartBox-Setup"
void handlePortalRoot() {
  int n = WiFi.scanNetworks();
  String netListHtml = "";
  for (int i = 0; i < n; i++) {
    String s = WiFi.SSID(i);
    if (s.length() == 0) continue;
    int rssi = WiFi.RSSI(i);
    netListHtml += "<button type='button' class='net' onclick=\"pick('" + s + "')\">";
    netListHtml += "<span>📶 " + s + "</span><small>" + String(rssi) + " dBm</small></button>";
  }
  if (netListHtml.length() == 0) {
    netListHtml = "<p style='color:#9fb8ad;font-size:13px;'>Tidak ada jaringan 2.4 GHz terdeteksi. Ketik nama Wi-Fi secara manual di bawah.</p>";
  }

  String html = "<!DOCTYPE html><html><head><meta charset='UTF-8'>"
    "<meta name='viewport' content='width=device-width,initial-scale=1'>"
    "<title>Smart Box Hortikultura - Pengaturan Wi-Fi</title>"
    "<style>"
    "body{font-family:-apple-system,sans-serif;background:#071310;color:#ecfdf5;margin:0;padding:18px;}"
    ".card{max-width:420px;margin:0 auto;background:#0e201b;border:1px solid #1f4d3d;border-radius:18px;padding:20px;}"
    "h2{margin:0 0 4px;color:#34d399;font-size:20px;}p{margin:0 0 14px;color:#9fb8ad;font-size:13px;}"
    ".net{width:100%;display:flex;justify-content:space-between;align-items:center;background:#142c25;"
    "border:1px solid #235343;color:#ecfdf5;padding:10px 12px;border-radius:10px;margin-bottom:7px;cursor:pointer;font-size:14px;}"
    "label{display:block;font-size:12px;color:#9fb8ad;margin:12px 0 5px;font-weight:600;}"
    "input{width:100%;box-sizing:border-box;padding:11px;border-radius:10px;border:1px solid #265948;background:#071310;color:#fff;font-size:14px;}"
    ".btn{width:100%;margin-top:16px;padding:12px;border:none;border-radius:11px;background:#10b981;color:#fff;font-weight:700;font-size:15px;cursor:pointer;}"
    "</style></head><body><div class='card'>"
    "<h2>🥬 Smart Box Hortikultura</h2>"
    "<p>Pilih jaringan Wi-Fi 2.4 GHz di lokasi baru ini (ID: " + String(DEVICE_ID) + "):</p>"
    + netListHtml +
    "<form method='POST' action='/save'>"
    "<label>Nama Wi-Fi (SSID 2.4 GHz)</label>"
    "<input type='text' id='ssid' name='ssid' value='" + savedSsid1 + "' required placeholder='Ketik atau pilih Wi-Fi di atas'>"
    "<label>Password Wi-Fi</label>"
    "<input type='password' name='pass' placeholder='Masukkan password Wi-Fi'>"
    "<button type='submit' class='btn'>Simpan & Hubungkan Smart Box</button>"
    "</form></div>"
    "<script>function pick(s){document.getElementById('ssid').value=s;}</script>"
    "</body></html>";

  portalServer.send(200, "text/html", html);
}

void handlePortalSave() {
  String newSsid = portalServer.arg("ssid");
  String newPass = portalServer.arg("pass");
  newSsid.trim();

  if (newSsid.length() == 0) {
    portalServer.send(400, "text/plain", "SSID tidak boleh kosong.");
    return;
  }

  savePrimaryWifi(newSsid, newPass);
  portalSavedFlag = true;

  String okHtml = "<!DOCTYPE html><html><head><meta charset='UTF-8'>"
    "<meta name='viewport' content='width=device-width,initial-scale=1'>"
    "<style>body{font-family:sans-serif;background:#071310;color:#ecfdf5;padding:28px;text-align:center;}"
    ".box{max-width:380px;margin:20px auto;background:#0e201b;border:1px solid #10b981;border-radius:16px;padding:22px;}</style></head>"
    "<body><div class='box'><h2 style='color:#34d399;'>✓ Wi-Fi Tersimpan!</h2>"
    "<p>Smart Box sedang menyambung ke <b>" + newSsid + "</b> dan mengirim data ke Dashboard Cloud.</p>"
    "<p style='font-size:12px;color:#9fb8ad;'>Hotspot SmartBox-Setup akan mati otomatis.</p></div></body></html>";

  portalServer.send(200, "text/html", okHtml);
}

void startCaptivePortal() {
  Serial.println("\n============================================================");
  Serial.println("  [MODE PINDAH LOKASI] Membuka Hotspot Pengaturan Wi-Fi HP!");
  Serial.printf("  1. Hubungkan HP ke Wi-Fi : %s\n", AP_HOTSPOT_NAME);
  Serial.println("  2. Buka browser HP ke    : http://192.168.4.1");
  Serial.println("============================================================");

  WiFi.disconnect();
  WiFi.mode(WIFI_AP_STA);
  IPAddress apIP(192, 168, 4, 1);
  WiFi.softAPConfig(apIP, apIP, IPAddress(255, 255, 255, 0));
  WiFi.softAP(AP_HOTSPOT_NAME);

  dnsServer.start(53, "*", apIP);

  portalServer.on("/", HTTP_GET, handlePortalRoot);
  portalServer.on("/save", HTTP_POST, handlePortalSave);
  portalServer.on("/generate_204", HTTP_GET, handlePortalRoot);
  portalServer.on("/hotspot-detect.html", HTTP_GET, handlePortalRoot);
  portalServer.on("/ncsi.txt", HTTP_GET, handlePortalRoot);
  portalServer.onNotFound(handlePortalRoot);
  portalServer.begin();

  portalActive = true;
  portalSavedFlag = false;
  portalStartMs = millis();

  while (portalActive) {
    dnsServer.processNextRequest();
    portalServer.handleClient();

    // Cek juga perintah via USB Serial selama mode portal
    if (Serial.available()) {
      String cmd = Serial.readStringUntil('\n');
      cmd.trim();
      if (cmd.startsWith("SETWIFI:")) {
        int sep = cmd.indexOf('|', 8);
        if (sep > 8) {
          savePrimaryWifi(cmd.substring(8, sep), cmd.substring(sep + 1));
          portalSavedFlag = true;
        }
      }
    }

    if (portalSavedFlag) {
      delay(1200);
      break;
    }

    // Jika lewat 3 menit belum ada yang setting (misal mati lampu & router rumah baru menyala), coba ulang Wi-Fi tersimpan
    if (millis() - portalStartMs > PORTAL_TIMEOUT_MS) {
      Serial.println("[Portal] Timeout 3 menit — mencoba kembali Wi-Fi tersimpan...");
      break;
    }
    delay(10);
  }

  portalServer.stop();
  dnsServer.stop();
  WiFi.softAPdisconnect(true);
  portalActive = false;
}

bool ensureWiFiConnected() {
  if (WiFi.status() == WL_CONNECTED) return true;

  if (tryConnectSingleNetwork(savedSsid1, savedPass1)) return true;
  if (savedSsid2.length() > 0 && tryConnectSingleNetwork(savedSsid2, savedPass2)) {
    // Promosikan ssid2 menjadi utama karena berhasil terhubung di lokasi ini
    savePrimaryWifi(savedSsid2, savedPass2);
    return true;
  }

  // Kedua Wi-Fi tidak ditemukan (pindah rumah!) -> Aktifkan Hotspot HP "SmartBox-Setup"
  startCaptivePortal();
  return tryConnectSingleNetwork(savedSsid1, savedPass1);
}

// ============================================================================
// 4. SINKRONISASI NTP, PEMBACAAN SENSOR & USB SERIAL LISTENER
// ============================================================================
bool syncNTP() {
  configTime(GMT_OFFSET_SEC, DAYLIGHT_OFFSET_SEC, NTP_SERVER_1, NTP_SERVER_2);
  struct tm timeinfo;
  for (int i = 0; i < 10; i++) {
    if (getLocalTime(&timeinfo, 1000) && timeinfo.tm_year >= (2024 - 1900)) {
      return true;
    }
  }
  return false;
}

bool getFormattedTimestamp(char* outBuffer, size_t bufferSize) {
  struct tm timeinfo;
  if (!getLocalTime(&timeinfo, 1000) || timeinfo.tm_year < (2024 - 1900)) {
    return false;
  }
  snprintf(outBuffer, bufferSize, "%04d-%02d-%02d %02d:%02d:%02d",
           timeinfo.tm_year + 1900, timeinfo.tm_mon + 1, timeinfo.tm_mday,
           timeinfo.tm_hour, timeinfo.tm_min, timeinfo.tm_sec);
  return true;
}

bool readDHT22WithRetry(float& outTempC, float& outHumidityPct) {
  for (uint8_t attempt = 1; attempt <= DHT_MAX_RETRIES; attempt++) {
    float h = dht.readHumidity();
    float t = dht.readTemperature();
    if (!isnan(h) && !isnan(t) && t >= -40.0f && t <= 80.0f && h >= 0.0f && h <= 100.0f) {
      outTempC = t;
      outHumidityPct = h;
      return true;
    }
    delay(2000);
  }
  return false;
}

void readMQ135(int& outRawAdc, float& outVoltageAo, float& outPpm) {
  uint32_t rawSum = 0, mvSum = 0;
  for (uint8_t i = 0; i < MQ135_SAMPLES; i++) {
    rawSum += analogRead(MQ135_PIN);
    mvSum  += analogReadMilliVolts(MQ135_PIN);
    delay(20);
  }
  outRawAdc = (int)(rawSum / MQ135_SAMPLES);
  outVoltageAo = ((mvSum / (float)MQ135_SAMPLES) / 1000.0f) * MQ135_DIVIDER_FACTOR;

  if (outVoltageAo < 0.05f || outVoltageAo >= (MQ135_VCC_V - 0.05f)) {
    outPpm = 0.0f;
    return;
  }
  float rsKohm = ((MQ135_VCC_V / outVoltageAo) - 1.0f) * MQ135_RL_KOHM;
  float ratio  = rsKohm / MQ135_R0_KOHM;
  outPpm = (ratio > 0.0f) ? (MQ135_PARA * powf(ratio, -MQ135_PARB)) : 0.0f;
}

const char* evaluateAlertStatus(float tempC, float humidityPct, float mq135Ppm) {
  int violations = 0;
  if (tempC > TEMP_MAX_C)           violations++;
  if (humidityPct < HUMIDITY_MIN_P) violations++;
  if (mq135Ppm > MQ135_MAX_PPM)     violations++;
  if (violations >= 2) return "CRITICAL";
  if (violations == 1) return "WARNING";
  return "NORMAL";
}

// Helper ringan mengekstrak field string JSON dari balasan OTA server
String extractJsonField(const String& json, const String& key) {
  String pattern = "\"" + key + "\":\"";
  int start = json.indexOf(pattern);
  if (start < 0) return "";
  start += pattern.length();
  int end = json.indexOf("\"", start);
  if (end < 0) return "";
  return json.substring(start, end);
}

void handleOtaWifiResponse(const String& responseBody) {
  int idx = responseBody.indexOf("\"wifi_update\"");
  if (idx < 0) return;

  String sub = responseBody.substring(idx);
  String newSsid = extractJsonField(sub, "ssid");
  String newPass = extractJsonField(sub, "password");
  if (newSsid.length() == 0) return;

  Serial.printf("[OTA Wi-Fi] Menerima konfigurasi Wi-Fi baru dari Dashboard: %s\n", newSsid.c_str());
  // Simpan sebagai cadangan terlebih dahulu, lalu coba konek jika jaringan sudah ada di sekitar
  saveBackupWifi(newSsid, newPass);
  String prevSsid = WiFi.SSID();
  if (newSsid != prevSsid) {
    if (tryConnectSingleNetwork(newSsid, newPass)) {
      savePrimaryWifi(newSsid, newPass);
    } else {
      Serial.println("[OTA Wi-Fi] Jaringan baru belum terjangkau di lokasi ini — tersimpan untuk rumah tujuan! Menyambung kembali ke Wi-Fi aktif...");
      tryConnectSingleNetwork(savedSsid1, savedPass1);
    }
  }
}

void checkBootButtonAndSerial() {
  // 1. Tahan tombol BOOT (GPIO 0) selama 3 detik untuk paksa buka Hotspot HP "SmartBox-Setup"
  if (digitalRead(BOOT_BTN_PIN) == LOW) {
    unsigned long pressedAt = millis();
    while (digitalRead(BOOT_BTN_PIN) == LOW) {
      if (millis() - pressedAt > 2800) {
        Serial.println("[TOMBOL BOOT] Membuka Hotspot SmartBox-Setup...");
        startCaptivePortal();
        ensureWiFiConnected();
        return;
      }
      delay(50);
    }
  }

  // 2. Perintah langsung dari Web Dashboard via Kabel USB (Web Serial 115200)
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\n');
    cmd.trim();
    if (cmd.startsWith("SETWIFI:")) {
      int sep = cmd.indexOf('|', 8);
      if (sep > 8) {
        String newSsid = cmd.substring(8, sep);
        String newPass = cmd.substring(sep + 1);
        savePrimaryWifi(newSsid, newPass);
        tryConnectSingleNetwork(newSsid, newPass);
      }
    } else if (cmd == "OPENPORTAL") {
      startCaptivePortal();
      ensureWiFiConnected();
    }
  }
}

// ============================================================================
// 5. PENGIRIMAN TELEMETRI HTTPS POST JSON KE VERCEL
// ============================================================================
void sendTelemetry(const char* timestamp, float tempC, float humidityPct,
                   int mq135Raw, float mq135Ppm, const char* alertStatus) {
  String curSsid = WiFi.SSID();
  int curRssi    = WiFi.RSSI();
  String curIp   = WiFi.localIP().toString();

  char jsonPayload[460];
  snprintf(jsonPayload, sizeof(jsonPayload),
           "{\"device_id\":\"%s\",\"commodity\":\"%s\",\"timestamp\":\"%s\","
           "\"temperature_c\":%.2f,\"humidity_pct\":%.2f,"
           "\"mq135_raw\":%d,\"mq135_ppm\":%.2f,\"alert_status\":\"%s\","
           "\"wifi_ssid\":\"%s\",\"wifi_rssi\":%d,\"local_ip\":\"%s\"}",
           DEVICE_ID, COMMODITY, timestamp, tempC, humidityPct,
           mq135Raw, mq135Ppm, alertStatus,
           curSsid.c_str(), curRssi, curIp.c_str());

  Serial.println("------------------------------------------------------------");
  Serial.printf("Wi-Fi   : %s (%d dBm) | IP: %s\n", curSsid.c_str(), curRssi, curIp.c_str());
  Serial.printf("Suhu    : %.2f °C | Kelembapan: %.2f %% | Gas: %.2f ppm (%s)\n",
                tempC, humidityPct, mq135Ppm, alertStatus);
  Serial.printf("Payload : %s\n", jsonPayload);

  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);

  bool isHttps = serverUrl.startsWith("https://");
  WiFiClient plainClient;
  WiFiClientSecure secureClient;

  bool began = false;
  if (isHttps) {
    secureClient.setInsecure();
    began = http.begin(secureClient, serverUrl);
  } else {
    began = http.begin(plainClient, serverUrl);
  }

  if (!began) return;

  http.addHeader("Content-Type", "application/json");
  int httpCode = http.POST(jsonPayload);
  if (httpCode > 0) {
    String responseBody = http.getString();
    Serial.printf("[TELEMETRI] HTTP Code: %d\n", httpCode);
    if (responseBody.length() > 0) {
      handleOtaWifiResponse(responseBody);
    }
  } else {
    Serial.printf("[TELEMETRI GAGAL] %s\n", http.errorToString(httpCode).c_str());
  }
  http.end();
}

// ============================================================================
// 6. SETUP & LOOP UTAMA
// ============================================================================
void setup() {
  Serial.begin(115200);
  delay(800);
  pinMode(BOOT_BTN_PIN, INPUT_PULLUP);

  Serial.println("\n============================================================");
  Serial.println("  Horticulture Smart Box v2.0 (Hotspot HP + Cloud Vercel)");
  Serial.println("============================================================");

  analogReadResolution(12);
  analogSetPinAttenuation(MQ135_PIN, ADC_11db);
  dht.begin();
  delay(1500);

  loadWifiCredentials();
  if (ensureWiFiConnected()) {
    syncNTP();
  }
}

void loop() {
  checkBootButtonAndSerial();

  unsigned long now = millis();
  if (!firstCycleDone || (now - lastSendMs >= SEND_INTERVAL_MS)) {
    lastSendMs = now;
    firstCycleDone = true;

    if (!ensureWiFiConnected()) return;

    char timestamp[24] = "2027-01-02 12:00:00";
    if (!getFormattedTimestamp(timestamp, sizeof(timestamp))) {
      syncNTP();
      getFormattedTimestamp(timestamp, sizeof(timestamp));
    }

    float tempC = 0.0f, humidityPct = 0.0f;
    if (!readDHT22WithRetry(tempC, humidityPct)) {
      Serial.println("[DHT22] Gagal membaca sensor pada GPIO4.");
      return;
    }

    int mq135Raw = 0;
    float mq135VoltageAo = 0.0f, mq135Ppm = 0.0f;
    readMQ135(mq135Raw, mq135VoltageAo, mq135Ppm);

    const char* alertStatus = evaluateAlertStatus(tempC, humidityPct, mq135Ppm);
    sendTelemetry(timestamp, tempC, humidityPct, mq135Raw, mq135Ppm, alertStatus);
  }
}
