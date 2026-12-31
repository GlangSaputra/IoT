/*
 * Horticulture Smart Box - ESP32 Firmware (Terintegrasi Web Smart Box Hortikultura)
 * =================================================================================
 * Project  : IoT-Based Microclimate & Spoilage Gas Monitoring and Remaining
 *            Shelf-Life Prediction of Napa Cabbage (Sawi Putih)
 * Hardware : ESP32 DevKit V1 (30-Pin)
 *            - DHT22 (3-Pin Module) -> GPIO 4 (D4), VCC 3V3, GND
 *            - MQ-135 Gas Sensor    -> AO to GPIO 34 (D34 / ADC1), VCC VIN (5V), GND
 *
 * Petunjuk Koneksi ke Web Smart Box Hortikultura:
 *   1. Jalankan server web di laptop: `node server.js`
 *   2. Pastikan laptop & ESP32 terhubung ke Wi-Fi 2.4 GHz yang sama.
 *   3. Salin URL dari tab "Simulator & ESP32" di web ke variabel SERVER_URL di bawah
 *      (contoh: "http://192.168.1.15:3000/api/telemetry").
 *   4. Jika menambah sensor baru, cukup tambahkan key baru pada jsonPayload di sendTelemetry()
 *      — web akan otomatis mendeteksi dan menampilkan sensor baru tersebut!
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <DHT.h>
#include <time.h>
#include <math.h>

// ============================================================================
// 1. KONFIGURASI PENGGUNA (UBAH SESUAI LINGKUNGAN KAMU)
// ============================================================================
const char* WIFI_SSID     = "Roby";  // Wajib Wi-Fi 2.4 GHz
const char* WIFI_PASSWORD = "20072005";

// URL Endpoint Cloud Vercel (aktif 24/7 via HTTPS):
const char* SERVER_URL = "https://smart-box-hortikultura.vercel.app/api/telemetry";

const char* DEVICE_ID     = "SMARTBOX-01";
const char* COMMODITY     = "Sawi Putih";
const unsigned long SEND_INTERVAL_MS = 5000UL; // 5 detik untuk monitoring responsif (ubah ke 60000UL untuk produksi)

// ============================================================================
// 2. KONFIGURASI PIN, KALIBRASI MQ-135, THRESHOLD, & NTP
// ============================================================================
#define DHTPIN    4
#define DHTTYPE   DHT22
#define MQ135_PIN 34

const float MQ135_DIVIDER_FACTOR = 2.0f;
const float MQ135_VCC_V          = 5.0f;
const float MQ135_RL_KOHM        = 1.0f;
const float MQ135_R0_KOHM        = 0.75f;   // Nilai R0 terkalibrasi udara bersih (~100 ppm pada Raw ~1568)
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
unsigned long lastSendMs = 0;
bool firstCycleDone      = false;

bool ensureWiFiConnected() {
  if (WiFi.status() == WL_CONNECTED) return true;

  Serial.print("[Wi-Fi] Menghubungkan ke ");
  Serial.print(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - startAttempt) < WIFI_TIMEOUT_MS) {
    delay(500);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[Wi-Fi] Terhubung! IP Address: ");
    Serial.println(WiFi.localIP());
    return true;
  }
  Serial.println("[Wi-Fi] Gagal terhubung (timeout).");
  return false;
}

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
    snprintf(outBuffer, bufferSize, "UPTIME-%lus", millis() / 1000UL);
    return true; // Tetap kirim data ke server meski NTP lokal belum sinkron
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

void sendTelemetry(const char* timestamp, float tempC, float humidityPct,
                   int mq135Raw, float mq135Ppm, const char* alertStatus) {
  char jsonPayload[380];
  snprintf(jsonPayload, sizeof(jsonPayload),
           "{\"device_id\":\"%s\",\"commodity\":\"%s\",\"timestamp\":\"%s\","
           "\"temperature_c\":%.2f,\"humidity_pct\":%.2f,"
           "\"mq135_raw\":%d,\"mq135_ppm\":%.2f,\"alert_status\":\"%s\"}",
           DEVICE_ID, COMMODITY, timestamp, tempC, humidityPct,
           mq135Raw, mq135Ppm, alertStatus);

  // Baris Payload ini juga bisa langsung dibaca oleh fitur USB Web Serial di Dashboard!
  Serial.printf("Payload : %s\n", jsonPayload);

  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  WiFiClient plainClient;
  WiFiClientSecure secureClient;

  bool isHttps = (strncmp(SERVER_URL, "https://", 8) == 0);
  bool began = isHttps ? (secureClient.setInsecure(), http.begin(secureClient, SERVER_URL))
                       : http.begin(plainClient, SERVER_URL);
  if (!began) return;

  http.addHeader("Content-Type", "application/json");
  int httpCode = http.POST(jsonPayload);
  Serial.printf("[TELEMETRI] HTTP Code: %d\n", httpCode);
  http.end();
}

void setup() {
  Serial.begin(115200);
  delay(1000);
  analogReadResolution(12);
  analogSetPinAttenuation(MQ135_PIN, ADC_11db);
  dht.begin();
  delay(2000);
  if (ensureWiFiConnected()) {
    syncNTP();
  }
}

void loop() {
  unsigned long now = millis();
  if (!firstCycleDone || (now - lastSendMs >= SEND_INTERVAL_MS)) {
    lastSendMs = now;
    firstCycleDone = true;

    ensureWiFiConnected();

    char timestamp[24];
    getFormattedTimestamp(timestamp, sizeof(timestamp));

    float tempC = 0.0f, humidityPct = 0.0f;
    if (!readDHT22WithRetry(tempC, humidityPct)) {
      Serial.println("[DHT22] Gagal membaca sensor.");
      return;
    }

    int mq135Raw = 0;
    float mq135VoltageAo = 0.0f, mq135Ppm = 0.0f;
    readMQ135(mq135Raw, mq135VoltageAo, mq135Ppm);

    const char* alertStatus = evaluateAlertStatus(tempC, humidityPct, mq135Ppm);
    sendTelemetry(timestamp, tempC, humidityPct, mq135Raw, mq135Ppm, alertStatus);
  }
}
