#include <esp_heap_caps.h>
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>
#include <SPI.h>
#include <SD.h>
#include <Preferences.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ST7789.h>

#include "USB.h"
#include "USBHIDKeyboard.h"
#include "USBHIDConsumerControl.h"
#include "USBHIDSystemControl.h"

// =====================================
// WIFI, NTP & WEATHER CONFIGURATION
// =====================================
static const char* WIFI_SSID = "YOUR_WIFI_SSID";
static const char* WIFI_PASS = "YOUR_WIFI_PASS";
static const char* NTP_TZ_INFO = "ICT-7"; // Vietnam UTC+7
static const char* NTP_SERVER_1 = "pool.ntp.org";
static const char* NTP_SERVER_2 = "time.google.com";

float weatherLat = 10.8065f;
float weatherLon = 106.6075f;
uint32_t weatherIntervalMs = 15UL * 60UL * 1000UL;

// =====================================
// TFT, SD & INPUT PINS
// =====================================
#define TFT_SCK   38
#define TFT_MOSI  39
#define TFT_CS    42
#define TFT_DC    40
#define TFT_RST   41
#define TFT_LED   36

#define SD_MISO   37
#define SD_CS     35
#define SD_SPI_SPEED 4000000
#define SD_CONFIG_PATH "/config.json"

#define KEY_COUNT 6
static const int KEY_PINS[KEY_COUNT] = { 1, 2, 3, 4, 5, 6 };
#define ENC_CLK_PIN 7
#define ENC_DT_PIN  8
#define ENC_SW_PIN  9

#define SCREEN_W 320
#define SCREEN_H 240

#define SERIAL_BAUD 2000000
#define TFT_SPI_SPEED 40000000

#define COLOR_LIGHT_GREY 0xC618
#define COLOR_DIM_TEXT   0x7BEF
#define COLOR_LINE_DARK  0x2965
#define COLOR_BG_DARK    0x0841
#define COLOR_PANEL_DARK 0x18E3
#define COLOR_ACCENT_GRN 0x5FE9

static const uint16_t HEADER_BG      = COLOR_BG_DARK;
static const uint16_t CLOCK_CARD_BG  = COLOR_BG_DARK;
static const uint16_t CLOCK_FRAME_FG = COLOR_LINE_DARK;

Adafruit_ST7789 tft(TFT_CS, TFT_DC, TFT_RST);
Preferences prefs;
Preferences wifiPrefs;
bool sdReady = false;

USBHIDKeyboard Keyboard;
USBHIDConsumerControl Consumer;
USBHIDSystemControl SystemCtrl;
bool usbReady = false;

String activeWifiSsid = "";
String activeWifiPass = "";

enum WifiUiState {
  WIFI_UI_NO_SSID,
  WIFI_UI_CONNECTING,
  WIFI_UI_CONNECTED,
  WIFI_UI_FAILED
};

WifiUiState wifiUiState = WIFI_UI_NO_SSID;
uint32_t wifiConnectStartMs = 0;
const uint32_t WIFI_CONNECT_TIMEOUT_MS = 15000;

enum ActionKind {
  ACT_NONE,
  ACT_PASTE,
  ACT_COPY,
  ACT_VOL_UP,
  ACT_VOL_DOWN,
  ACT_MUTE,
  ACT_SHUTDOWN,
  ACT_PC_BRT_UP,
  ACT_PC_BRT_DOWN
};

struct KeyBinding {
  ActionKind action;
  String label;
};

KeyBinding keyBindings[KEY_COUNT] = {
  { ACT_PASTE,       "PASTE" },
  { ACT_COPY,        "COPY" },
  { ACT_MUTE,        "MUTE" },
  { ACT_SHUTDOWN,    "POWER" },
  { ACT_PC_BRT_UP,   "PC_BRT+" },
  { ACT_PC_BRT_DOWN, "PC_BRT-" }
};

ActionKind encCWAction  = ACT_VOL_UP;
ActionKind encCCWAction = ACT_VOL_DOWN;
ActionKind encSwAction  = ACT_MUTE;

#define BAND_HEIGHT 8
#define BAND_BUFFER_SIZE (SCREEN_W * BAND_HEIGHT)
uint16_t bandBuffer[BAND_BUFFER_SIZE];
#define FRAME_SIZE (SCREEN_W * SCREEN_H * 2)

enum DisplayMode {
  MODE_DASHBOARD,
  MODE_MEDIA
};

DisplayMode currentMode = MODE_DASHBOARD;

bool webConfigMode = false;
uint32_t lastWebActivityMs = 0;
const uint32_t WEB_MODE_TIMEOUT_MS = 60000;

uint8_t tftBrightness = 210;

char rxBuffer[256];
size_t rxIndex = 0;

String currentTime = "NO WIFI SSID";
String currentDate = "--/--/----";
String currentWeekday = "NO WIFI";

String displayTitle = "MACRO DECK";
String displayFooter = "CONTROL CENTER";

String weatherTemp = "--";
String weatherHumidity = "--";
String weatherCond = "NO DATA";
String weatherForecast = "WAIT FOR SYNC";
String weatherUnit = "C"; // "C" or "F"
bool hasWeather = false;
uint32_t lastWeatherFetchMs = 0;
uint32_t lastWeatherAttemptMs = 0;

// Weather visible elements
bool showWeatherTempFlag = true;
bool showWeatherHumidityFlag = true;
bool showWeatherForecastFlag = true;
bool showWeatherClockFlag = true;
bool showWeatherDateFlag = true;
bool showWeatherFooterFlag = true;

// Layouts: "dashboard", "minimal", "system", "weather"
String currentLayout = "dashboard";
String currentClockFormat = "24h";
String currentDateFormat = "DD/MM/YYYY";

// Time / Dashboard / System / Minimal visible elements (all 8 settings)
bool showClockFlag    = true;
bool showSecondsFlag  = true;
bool showDateFlag     = true;
bool showStatusFlag   = true;
bool showFooterFlag   = true;
bool showWifiFlag     = true;
bool showBatteryFlag  = true;
bool showKeyCountFlag = true;

bool dashboardFrameDirty = true;
bool clockOverlayOnly = false;

String lastRenderedLayout = "";
bool lastRenderedWebCfg = false;
WifiUiState lastRenderedWifiUiState = WIFI_UI_NO_SSID;
String lastDrawnHeaderTime = "";
String lastDrawnTime = "";
String lastDrawnDate = "";
String lastDrawnWeekday = "";
String lastDrawnWeather = "";
String lastDrawnWeatherCards = "";
String lastDrawnWeatherUnit = "";
String lastDrawnTitle = "";
String lastDrawnFooter = "";
uint32_t lastDrawnWeatherVisMask = 0xFFFFFFFF;
uint32_t lastDrawnUiMask = 0xFFFFFFFF;

bool hasSyncedClock = false;
bool ntpSynced = false;
uint32_t lastTimeSyncMillis = 0;
uint32_t lastLocalTickMillis = 0;
uint32_t lastNtpAttemptMs = 0;
uint32_t lastNtpPollMs = 0;
uint32_t lastHostTimeMs = 0;
uint32_t lastSdSaveMs = 0;

int clockHour = -1;
int clockMinute = -1;
int clockSecond = -1;
bool clockIs12h = false;
String clockPeriod = "";

bool keyLastState[KEY_COUNT];
uint32_t keyLastChangeMs[KEY_COUNT];
uint8_t encLastState = 0;
uint32_t encLastTickMs = 0;
bool encSwLastState = true;
uint32_t encSwLastChangeMs = 0;

void drawDashboard();
void drawDashboardBaseFrame();
void updateClock(String timeValue, String dateValue, String weekdayValue);
void drawWeatherLine();
void drawHeaderIcons(const String& timeStr, int yCenter, uint16_t bgColor);

uint32_t weatherVisMask() {
  uint32_t m = 0;
  if (showWeatherTempFlag)     m |= (1U << 0);
  if (showWeatherHumidityFlag) m |= (1U << 1);
  if (showWeatherForecastFlag) m |= (1U << 2);
  if (showWeatherClockFlag)    m |= (1U << 3);
  if (showWeatherDateFlag)     m |= (1U << 4);
  if (showWeatherFooterFlag)   m |= (1U << 5);
  return m;
}

uint32_t uiVisMask() {
  uint32_t m = 0;
  if (showClockFlag)    m |= (1U << 0);
  if (showSecondsFlag)  m |= (1U << 1);
  if (showDateFlag)     m |= (1U << 2);
  if (showStatusFlag)   m |= (1U << 3);
  if (showFooterFlag)   m |= (1U << 4);
  if (showWifiFlag)     m |= (1U << 5);
  if (showBatteryFlag)  m |= (1U << 6);
  if (showKeyCountFlag) m |= (1U << 7);
  return m;
}

void applyBacklightPwm() {
  ledcWrite(TFT_LED, tftBrightness);
}

void resetDrawCache() {
  lastRenderedLayout = "";
  lastRenderedWebCfg = webConfigMode;
  lastRenderedWifiUiState = wifiUiState;
  lastDrawnHeaderTime = "";
  lastDrawnTime = "";
  lastDrawnDate = "";
  lastDrawnWeekday = "";
  lastDrawnWeather = "";
  lastDrawnWeatherCards = "";
  lastDrawnWeatherUnit = "";
  lastDrawnTitle = "";
  lastDrawnFooter = "";
  lastDrawnWeatherVisMask = 0xFFFFFFFF;
  lastDrawnUiMask = 0xFFFFFFFF;
}

bool isPlaceholderOrZeroClock(const String& t) {
  String s = t;
  s.trim();
  return s.length() == 0 ||
         s == "--:--" ||
         s == "--:--:--" ||
         s == "00:00" ||
         s == "00:00:00" ||
         s == "NOT CONNECTED" ||
         s == "WIFI DISCONNECTED" ||
         s == "NO WIFI SSID" ||
         s == "WIFI FAILED" ||
         s == "WIFI CONNECTING" ||
         s == "WIFI CONNECTED SUCCESSFULLY";
}

String wifiStatusClockLabel() {
  if (wifiUiState == WIFI_UI_CONNECTED) return "WIFI CONNECTED";
  if (wifiUiState == WIFI_UI_CONNECTING) return "CONNECTING...";
  if (wifiUiState == WIFI_UI_FAILED) return "WIFI FAILED";
  return "NO WIFI SSID";
}

String wifiStatusWeekdayLabel() {
  if (hasSyncedClock) return currentWeekday;
  if (wifiUiState == WIFI_UI_CONNECTED) return "SYNCING NTP";
  if (wifiUiState == WIFI_UI_CONNECTING) return "CONNECTING";
  if (wifiUiState == WIFI_UI_FAILED) return "WIFI FAILED";
  return "NO WIFI";
}

String formatWeatherTempValue() {
  if (!hasWeather) return "--";
  float cVal = weatherTemp.toFloat();
  if (weatherUnit == "F") {
    int fVal = (int)round((cVal * 9.0f) / 5.0f + 32.0f);
    return String(fVal);
  }
  return String((int)round(cVal));
}

static void drawTextCenteredInRect(
  const String& text, int y, uint8_t size,
  uint16_t fg, uint16_t bg, int boxX, int boxW
) {
  tft.setTextSize(size);
  tft.setTextColor(fg, bg);
  int16_t x1, y1;
  uint16_t w, h;
  tft.getTextBounds(text, 0, y, &x1, &y1, &w, &h);
  int x = boxX + (boxW - (int)w) / 2 - (int)x1;
  if (x < boxX + 2) x = boxX + 2;
  tft.setCursor(x, y);
  tft.print(text);
}

static void drawSunIcon(int cx, int cy, uint16_t color) {
  tft.drawCircle(cx, cy, 4, color);
  tft.drawFastVLine(cx, cy - 8, 3, color);
  tft.drawFastVLine(cx, cy + 6, 3, color);
  tft.drawFastHLine(cx - 8, cy, 3, color);
  tft.drawFastHLine(cx + 6, cy, 3, color);
  tft.drawLine(cx - 6, cy - 6, cx - 4, cy - 4, color);
  tft.drawLine(cx + 4, cy + 4, cx + 6, cy + 6, color);
  tft.drawLine(cx + 4, cy - 4, cx + 6, cy - 6, color);
  tft.drawLine(cx - 6, cy + 6, cx - 4, cy + 4, color);
}

static void drawCalendarIcon(int x, int y, uint16_t color) {
  tft.drawRoundRect(x, y, 10, 10, 2, color);
  tft.drawFastHLine(x, y + 3, 10, color);
}

static void drawDegreeUnit(int x, int y, uint8_t size, char unit, uint16_t fg, uint16_t bg) {
  int r = (size >= 3) ? 4 : 2;
  int degX = x + r + 1;
  int degY = y + r + 1;
  tft.drawCircle(degX, degY, r, fg);
  tft.drawCircle(degX, degY, r - 1, fg);

  tft.setTextSize(size);
  tft.setTextColor(fg, bg);
  tft.setCursor(degX + r + 4, y);
  tft.print(unit == 'F' ? "F" : "C");
}

void loadWifiPrefs() {
  wifiPrefs.begin("wifisec", true);
  activeWifiSsid = wifiPrefs.getString("ssid", "");
  activeWifiPass = wifiPrefs.getString("pass", "");
  wifiPrefs.end();

  if (
    activeWifiSsid.length() == 0 &&
    strlen(WIFI_SSID) > 0 &&
    strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0
  ) {
    activeWifiSsid = String(WIFI_SSID);
    activeWifiPass = String(WIFI_PASS);
  }
}

void saveWifiPrefs(const String& ssid, const String& pass) {
  wifiPrefs.begin("wifisec", false);
  wifiPrefs.putString("ssid", ssid);
  wifiPrefs.putString("pass", pass);
  wifiPrefs.end();
  activeWifiSsid = ssid;
  activeWifiPass = pass;
}

void clearWifiPrefs() {
  wifiPrefs.begin("wifisec", false);
  wifiPrefs.clear();
  wifiPrefs.end();
  activeWifiSsid = "";
  activeWifiPass = "";
  WiFi.disconnect(true);
  ntpSynced = false;
  hasSyncedClock = false;
  hasWeather = false;
  weatherForecast = "NO WIFI";
  wifiUiState = WIFI_UI_NO_SSID;
  currentTime = wifiStatusClockLabel();
  currentWeekday = wifiStatusWeekdayLabel();
  lastDrawnWeather = "";
  lastDrawnWeatherCards = "";
  if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) {
    dashboardFrameDirty = true;
    updateClock(currentTime, currentDate, currentWeekday);
  }
}

void reconnectWifiFromPrefs() {
  WiFi.mode(WIFI_STA);
  if (activeWifiSsid.length() == 0) {
    wifiUiState = WIFI_UI_NO_SSID;
    if (!hasSyncedClock) currentTime = wifiStatusClockLabel();
    lastDrawnWeather = "";
    lastDrawnWeatherCards = "";
    if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) {
      dashboardFrameDirty = true;
      updateClock(currentTime, currentDate, currentWeekday);
    }
    return;
  }
  WiFi.disconnect();
  WiFi.begin(activeWifiSsid.c_str(), activeWifiPass.c_str());
  configTzTime(NTP_TZ_INFO, NTP_SERVER_1, NTP_SERVER_2);
  lastNtpAttemptMs = millis();
  lastWeatherAttemptMs = 0;
  wifiConnectStartMs = millis();
  wifiUiState = WIFI_UI_CONNECTING;
  if (!hasSyncedClock) currentTime = wifiStatusClockLabel();
  lastDrawnWeather = "";
  lastDrawnWeatherCards = "";
  if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) {
    dashboardFrameDirty = true;
    updateClock(currentTime, currentDate, currentWeekday);
  }
}

void pollWifiStatusUi() {
  static WifiUiState candidateState = WIFI_UI_NO_SSID;
  static uint32_t candidateSinceMs = 0;

  WifiUiState rawState = WIFI_UI_NO_SSID;
  if (activeWifiSsid.length() == 0) rawState = WIFI_UI_NO_SSID;
  else if (WiFi.status() == WL_CONNECTED) rawState = WIFI_UI_CONNECTED;
  else if (millis() - wifiConnectStartMs >= WIFI_CONNECT_TIMEOUT_MS) rawState = WIFI_UI_FAILED;
  else rawState = WIFI_UI_CONNECTING;

  uint32_t now = millis();
  if (rawState != candidateState) {
    candidateState = rawState;
    candidateSinceMs = now;
  }

  uint32_t holdMs = (rawState == WIFI_UI_CONNECTED) ? 0 : 2500;
  WifiUiState nextState = wifiUiState;
  if (rawState == wifiUiState || (now - candidateSinceMs >= holdMs)) {
    nextState = rawState;
  }

  bool stateChanged = (nextState != wifiUiState);
  wifiUiState = nextState;

  if (stateChanged && nextState == WIFI_UI_CONNECTED) {
    lastWeatherAttemptMs = 0;
  }

  if (!hasSyncedClock) currentTime = wifiStatusClockLabel();

  if (stateChanged && currentMode == MODE_DASHBOARD && !clockOverlayOnly) {
    lastDrawnWeather = "";
    lastDrawnWeatherCards = "";
    dashboardFrameDirty = true;
    updateClock(currentTime, currentDate, currentWeekday);
  }
}

String extractJsonString(const String& json, const char* key, const String& fallback) {
  String pattern = String("\"") + key + "\"";
  int k = json.indexOf(pattern);
  if (k < 0) return fallback;
  int colon = json.indexOf(':', k + pattern.length());
  if (colon < 0) return fallback;
  int q1 = json.indexOf('"', colon + 1);
  if (q1 < 0) return fallback;
  int q2 = json.indexOf('"', q1 + 1);
  if (q2 < 0) return fallback;
  return json.substring(q1 + 1, q2);
}

bool extractJsonBool(const String& json, const char* key, bool fallback) {
  String pattern = String("\"") + key + "\"";
  int k = json.indexOf(pattern);
  if (k < 0) return fallback;
  int colon = json.indexOf(':', k + pattern.length());
  if (colon < 0) return fallback;
  String tail = json.substring(colon + 1);
  tail.trim();
  if (tail.startsWith("true")) return true;
  if (tail.startsWith("false")) return false;
  return fallback;
}

bool loadConfigFromSd() {
  if (!sdReady) return false;
  digitalWrite(TFT_CS, HIGH);
  digitalWrite(SD_CS, HIGH);
  delayMicroseconds(10);

  File f = SD.open(SD_CONFIG_PATH, FILE_READ);
  if (!f) {
    digitalWrite(SD_CS, HIGH);
    digitalWrite(TFT_CS, LOW);
    return false;
  }
  String json = f.readString();
  f.close();
  digitalWrite(SD_CS, HIGH);
  digitalWrite(TFT_CS, LOW);

  if (json.length() == 0) return false;
  currentLayout           = extractJsonString(json, "layout", currentLayout);
  currentClockFormat      = extractJsonString(json, "clockFormat", currentClockFormat);
  currentDateFormat       = extractJsonString(json, "dateFormat", currentDateFormat);
  displayTitle            = extractJsonString(json, "title", displayTitle);
  displayFooter           = extractJsonString(json, "footer", displayFooter);
  weatherUnit             = extractJsonString(json, "temperatureUnit", weatherUnit);
  if (weatherUnit != "F") weatherUnit = "C";
  showClockFlag           = extractJsonBool(json, "showClock", showClockFlag);
  showSecondsFlag         = extractJsonBool(json, "showSeconds", showSecondsFlag);
  showDateFlag            = extractJsonBool(json, "showDate", showDateFlag);
  showStatusFlag          = extractJsonBool(json, "showStatus", showStatusFlag);
  showFooterFlag          = extractJsonBool(json, "showFooter", showFooterFlag);
  showWifiFlag            = extractJsonBool(json, "showWifi", showWifiFlag);
  showBatteryFlag         = extractJsonBool(json, "showBattery", showBatteryFlag);
  showKeyCountFlag        = extractJsonBool(json, "showKeyCount", showKeyCountFlag);
  showWeatherTempFlag     = extractJsonBool(json, "showWeatherTemp", showWeatherTempFlag);
  showWeatherHumidityFlag = extractJsonBool(json, "showWeatherHumidity", showWeatherHumidityFlag);
  showWeatherForecastFlag = extractJsonBool(json, "showWeatherForecast", showWeatherForecastFlag);
  showWeatherClockFlag    = extractJsonBool(json, "showWeatherClock", showWeatherClockFlag);
  showWeatherDateFlag     = extractJsonBool(json, "showWeatherDate", showWeatherDateFlag);
  showWeatherFooterFlag   = extractJsonBool(json, "showWeatherFooter", showWeatherFooterFlag);
  return true;
}

void saveConfigToSd() {
  if (!sdReady) return;
  digitalWrite(TFT_CS, HIGH);
  digitalWrite(SD_CS, HIGH);
  delayMicroseconds(10);

  if (SD.exists(SD_CONFIG_PATH)) SD.remove(SD_CONFIG_PATH);
  File f = SD.open(SD_CONFIG_PATH, FILE_WRITE);
  if (!f) {
    digitalWrite(SD_CS, HIGH);
    digitalWrite(TFT_CS, LOW);
    return;
  }

  f.printf(
    "{\n"
    "  \"layout\": \"%s\",\n"
    "  \"title\": \"%s\",\n"
    "  \"footer\": \"%s\",\n"
    "  \"clockFormat\": \"%s\",\n"
    "  \"dateFormat\": \"%s\",\n"
    "  \"temperatureUnit\": \"%s\",\n"
    "  \"showClock\": %s,\n"
    "  \"showSeconds\": %s,\n"
    "  \"showDate\": %s,\n"
    "  \"showStatus\": %s,\n"
    "  \"showFooter\": %s,\n"
    "  \"showWifi\": %s,\n"
    "  \"showBattery\": %s,\n"
    "  \"showKeyCount\": %s,\n"
    "  \"showWeatherTemp\": %s,\n"
    "  \"showWeatherHumidity\": %s,\n"
    "  \"showWeatherForecast\": %s,\n"
    "  \"showWeatherClock\": %s,\n"
    "  \"showWeatherDate\": %s,\n"
    "  \"showWeatherFooter\": %s,\n"
    "  \"tftBrightness\": %u\n"
    "}\n",
    currentLayout.c_str(),
    displayTitle.c_str(),
    displayFooter.c_str(),
    currentClockFormat.c_str(),
    currentDateFormat.c_str(),
    weatherUnit.c_str(),
    showClockFlag ? "true" : "false",
    showSecondsFlag ? "true" : "false",
    showDateFlag ? "true" : "false",
    showStatusFlag ? "true" : "false",
    showFooterFlag ? "true" : "false",
    showWifiFlag ? "true" : "false",
    showBatteryFlag ? "true" : "false",
    showKeyCountFlag ? "true" : "false",
    showWeatherTempFlag ? "true" : "false",
    showWeatherHumidityFlag ? "true" : "false",
    showWeatherForecastFlag ? "true" : "false",
    showWeatherClockFlag ? "true" : "false",
    showWeatherDateFlag ? "true" : "false",
    showWeatherFooterFlag ? "true" : "false",
    (unsigned int)tftBrightness
  );
  f.flush();
  f.close();
  digitalWrite(SD_CS, HIGH);
  digitalWrite(TFT_CS, LOW);
}

void loadPrefs() {
  prefs.begin("macrodeck", true);
  currentLayout           = prefs.getString("layout", "dashboard");
  displayTitle            = prefs.getString("title", "MACRO DECK");
  displayFooter           = prefs.getString("footer", "CONTROL CENTER");
  currentClockFormat      = prefs.getString("clockFmt", "24h");
  currentDateFormat       = prefs.getString("dateFmt", "DD/MM/YYYY");
  weatherUnit             = prefs.getString("tempUnit", "C");
  if (weatherUnit != "F") weatherUnit = "C";
  showClockFlag           = prefs.getBool("showClock", true);
  showSecondsFlag         = prefs.getBool("showSec", true);
  showDateFlag            = prefs.getBool("showDate", true);
  showStatusFlag          = prefs.getBool("showStat", true);
  showFooterFlag          = prefs.getBool("showFoot", true);
  showWifiFlag            = prefs.getBool("showWifi", true);
  showBatteryFlag         = prefs.getBool("showBat", true);
  showKeyCountFlag        = prefs.getBool("showKeys", true);
  showWeatherTempFlag     = prefs.getBool("wTemp", true);
  showWeatherHumidityFlag = prefs.getBool("wHum", true);
  showWeatherForecastFlag = prefs.getBool("wFcst", true);
  showWeatherClockFlag    = prefs.getBool("wClk", true);
  showWeatherDateFlag     = prefs.getBool("wDate", true);
  showWeatherFooterFlag   = prefs.getBool("wFoot", true);
  tftBrightness           = prefs.getUChar("bright", 210);
  weatherLat              = prefs.getFloat("wLat", weatherLat);
  weatherLon              = prefs.getFloat("wLon", weatherLon);

  for (int i = 0; i < KEY_COUNT; i++) {
    char k[16];
    snprintf(k, sizeof(k), "k%d", i);
    keyBindings[i].action = (ActionKind)prefs.getInt(k, (int)keyBindings[i].action);
  }
  encCWAction  = (ActionKind)prefs.getInt("encCW", (int)encCWAction);
  encCCWAction = (ActionKind)prefs.getInt("encCCW", (int)encCCWAction);
  encSwAction  = (ActionKind)prefs.getInt("encSW", (int)encSwAction);
  prefs.end();

  loadConfigFromSd();
  clockIs12h = (currentClockFormat == "12h");
  hasSyncedClock = false;
  currentTime = wifiStatusClockLabel();
}

void saveDisplayPrefsDebounced(bool forceSd) {
  prefs.begin("macrodeck", false);
  prefs.putString("layout", currentLayout);
  prefs.putString("title", displayTitle);
  prefs.putString("footer", displayFooter);
  prefs.putString("clockFmt", currentClockFormat);
  prefs.putString("dateFmt", currentDateFormat);
  prefs.putString("tempUnit", weatherUnit);
  prefs.putBool("showClock", showClockFlag);
  prefs.putBool("showSec", showSecondsFlag);
  prefs.putBool("showDate", showDateFlag);
  prefs.putBool("showStat", showStatusFlag);
  prefs.putBool("showFoot", showFooterFlag);
  prefs.putBool("showWifi", showWifiFlag);
  prefs.putBool("showBat", showBatteryFlag);
  prefs.putBool("showKeys", showKeyCountFlag);
  prefs.putBool("wTemp", showWeatherTempFlag);
  prefs.putBool("wHum", showWeatherHumidityFlag);
  prefs.putBool("wFcst", showWeatherForecastFlag);
  prefs.putBool("wClk", showWeatherClockFlag);
  prefs.putBool("wDate", showWeatherDateFlag);
  prefs.putBool("wFoot", showWeatherFooterFlag);
  prefs.putUChar("bright", tftBrightness);
  prefs.end();

  if (forceSd || (millis() - lastSdSaveMs > 5000)) {
    lastSdSaveMs = millis();
    saveConfigToSd();
  }
}

void saveKeyBindingsPrefs() {
  prefs.begin("macrodeck", false);
  for (int i = 0; i < KEY_COUNT; i++) {
    char k[16];
    snprintf(k, sizeof(k), "k%d", i);
    prefs.putInt(k, (int)keyBindings[i].action);
  }
  prefs.putInt("encCW", (int)encCWAction);
  prefs.putInt("encCCW", (int)encCCWAction);
  prefs.putInt("encSW", (int)encSwAction);
  prefs.end();
}

bool initSdCard() {
  pinMode(SD_CS, OUTPUT);
  digitalWrite(SD_CS, HIGH);
  pinMode(TFT_CS, OUTPUT);
  digitalWrite(TFT_CS, HIGH);

  sdReady = SD.begin(SD_CS, SPI, SD_SPI_SPEED);
  digitalWrite(SD_CS, HIGH);
  digitalWrite(TFT_CS, LOW);
  return sdReady;
}

bool extractJsonNumberAfter(const String& body, const char* key, String& out) {
  int pos = body.indexOf(key);
  if (pos < 0) return false;
  int colon = body.indexOf(':', pos);
  if (colon < 0) return false;
  int i = colon + 1;
  while (i < (int)body.length() && (body[i] == ' ' || body[i] == '\t')) i++;
  int start = i;
  while (i < (int)body.length() && (isdigit(body[i]) || body[i] == '-' || body[i] == '.')) i++;
  if (i == start) return false;
  out = body.substring(start, i);
  return true;
}

const char* weatherCodeToLabel(int code) {
  if (code == 0) return "CLEAR";
  if (code <= 2) return "PARTLY";
  if (code == 3) return "CLOUDY";
  if (code == 45 || code == 48) return "FOG";
  if (code >= 51 && code <= 67) return "RAIN";
  if (code >= 71 && code <= 77) return "SNOW";
  if (code >= 80) return "STORM";
  return "WEATHER";
}

const char* weatherCodeToForecast(int code) {
  if (code == 0) return "SUNNY ALL DAY";
  if (code <= 2) return "BRIGHT & MILD";
  if (code == 3) return "OVERCAST";
  if (code == 45 || code == 48) return "LOW VISIBILITY";
  if (code >= 51 && code <= 67) return "LIGHT SHOWERS";
  if (code >= 71 && code <= 77) return "SNOW FLURRIES";
  if (code >= 80) return "THUNDER RISK";
  return "MONITORING";
}

void pollWeatherWifi() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (webConfigMode && (millis() - lastWebActivityMs < 5000)) return;

  uint32_t now = millis();
  if (hasWeather && (now - lastWeatherFetchMs < weatherIntervalMs)) return;
  if (!hasWeather && lastWeatherAttemptMs != 0 && (now - lastWeatherAttemptMs < 30000)) return;
  if (lastWeatherAttemptMs != 0 && (now - lastWeatherAttemptMs < 15000)) return;
  lastWeatherAttemptMs = now;

  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  String url = "https://api.open-meteo.com/v1/forecast?latitude=" +
               String(weatherLat, 4) + "&longitude=" + String(weatherLon, 4) +
               "&current=temperature_2m,relative_humidity_2m,weather_code&timezone=auto";

  if (!http.begin(client, url)) {
    Serial.println("[WEATHER] http.begin failed");
    return;
  }

  http.setTimeout(8000);
  int code = http.GET();
  if (code != HTTP_CODE_OK) {
    Serial.printf("[WEATHER] HTTP %d (%s)\n", code, http.errorToString(code).c_str());
    http.end();
    return;
  }

  String body = http.getString();
  http.end();

  int curPos = body.indexOf("\"current\"");
  String currentBlock = (curPos >= 0) ? body.substring(curPos) : body;

  String tStr, hStr, cStr;
  bool okTemp = extractJsonNumberAfter(currentBlock, "\"temperature_2m\"", tStr);
  bool okHum  = extractJsonNumberAfter(currentBlock, "\"relative_humidity_2m\"", hStr);
  bool okCode = extractJsonNumberAfter(currentBlock, "\"weather_code\"", cStr);

  if (!okTemp && !okHum) {
    Serial.println("[WEATHER] Parse failed");
    return;
  }

  if (okTemp) weatherTemp = String((int)round(tStr.toFloat()));
  if (okHum)  weatherHumidity = String((int)round(hStr.toFloat()));
  if (okCode) {
    int wCode = cStr.toInt();
    weatherCond = String(weatherCodeToLabel(wCode));
    weatherForecast = String(weatherCodeToForecast(wCode));
  }

  hasWeather = okTemp && (weatherTemp != "--");
  lastWeatherFetchMs = now;
  lastDrawnWeather = "";
  lastDrawnWeatherCards = "";

  Serial.printf(
    "[WEATHER] OK: %sC, %s%%, %s\n",
    weatherTemp.c_str(),
    weatherHumidity.c_str(),
    weatherCond.c_str()
  );

  if (currentMode == MODE_DASHBOARD && !clockOverlayOnly && currentLayout == "weather") {
    dashboardFrameDirty = true;
    drawDashboard();
  }
}

ActionKind parseActionKind(const char* name) {
  if (strcmp(name, "PASTE") == 0 || strcmp(name, "CTRL+V") == 0) return ACT_PASTE;
  if (strcmp(name, "COPY") == 0 || strcmp(name, "CTRL+C") == 0) return ACT_COPY;
  if (strcmp(name, "VOL_UP") == 0) return ACT_VOL_UP;
  if (strcmp(name, "VOL_DOWN") == 0) return ACT_VOL_DOWN;
  if (strcmp(name, "MUTE") == 0) return ACT_MUTE;
  if (strcmp(name, "SHUTDOWN") == 0 || strcmp(name, "POWER_OFF") == 0) return ACT_SHUTDOWN;
  if (strcmp(name, "PC_BRT_UP") == 0 || strcmp(name, "BRT_UP") == 0) return ACT_PC_BRT_UP;
  if (strcmp(name, "PC_BRT_DOWN") == 0 || strcmp(name, "BRT_DOWN") == 0) return ACT_PC_BRT_DOWN;
  return ACT_NONE;
}

void executeAction(ActionKind act) {
  switch (act) {
    case ACT_PASTE:
      if (usbReady) { Keyboard.press(KEY_LEFT_CTRL); Keyboard.press('v'); delay(20); Keyboard.releaseAll(); }
      break;
    case ACT_COPY:
      if (usbReady) { Keyboard.press(KEY_LEFT_CTRL); Keyboard.press('c'); delay(20); Keyboard.releaseAll(); }
      break;
    case ACT_VOL_UP:
      if (usbReady) { Consumer.press(CONSUMER_CONTROL_VOLUME_INCREMENT); delay(15); Consumer.release(); }
      break;
    case ACT_VOL_DOWN:
      if (usbReady) { Consumer.press(CONSUMER_CONTROL_VOLUME_DECREMENT); delay(15); Consumer.release(); }
      break;
    case ACT_MUTE:
      if (usbReady) { Consumer.press(CONSUMER_CONTROL_MUTE); delay(15); Consumer.release(); }
      break;
    case ACT_SHUTDOWN:
      if (usbReady) { SystemCtrl.press(SYSTEM_CONTROL_POWER_OFF); delay(50); SystemCtrl.release(); }
      break;
    case ACT_PC_BRT_UP:
      Serial.println("PC_BRT|UP");
      break;
    case ACT_PC_BRT_DOWN:
      Serial.println("PC_BRT|DOWN");
      break;
    default:
      break;
  }
}

void setWebConfigMode(bool enabled) {
  webConfigMode = enabled;
  if (enabled) { lastWebActivityMs = millis(); Serial.println("CFG_MODE_ON"); }
  else { Serial.println("CFG_MODE_OFF"); }
  if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) {
    dashboardFrameDirty = true;
    drawDashboard();
  }
}

void pollPhysicalInputs() {
  if (webConfigMode) {
    if (millis() - lastWebActivityMs > WEB_MODE_TIMEOUT_MS) setWebConfigMode(false);
    return;
  }

  uint32_t now = millis();
  for (int i = 0; i < KEY_COUNT; i++) {
    bool pressed = (digitalRead(KEY_PINS[i]) == LOW);
    if (pressed != keyLastState[i] && (now - keyLastChangeMs[i] > 35)) {
      keyLastChangeMs[i] = now;
      keyLastState[i] = pressed;
      if (pressed) executeAction(keyBindings[i].action);
    }
  }

  uint8_t clk = digitalRead(ENC_CLK_PIN) ? 1 : 0;
  uint8_t dt  = digitalRead(ENC_DT_PIN) ? 1 : 0;
  uint8_t state = (clk << 1) | dt;
  if (state != encLastState) {
    if (encLastState == 0b00 && state == 0b01 && (now - encLastTickMs > 20)) {
      encLastTickMs = now;
      executeAction(encCWAction);
    } else if (encLastState == 0b00 && state == 0b10 && (now - encLastTickMs > 20)) {
      encLastTickMs = now;
      executeAction(encCCWAction);
    }
    encLastState = state;
  }

  bool swPressed = (digitalRead(ENC_SW_PIN) == LOW);
  if (swPressed != encSwLastState && (now - encSwLastChangeMs > 45)) {
    encSwLastChangeMs = now;
    encSwLastState = swPressed;
    if (swPressed) executeAction(encSwAction);
  }
}

String normalizeTimeForDisplay(const String& rawTime, bool withSeconds) {
  String s = rawTime;
  s.trim();
  if (isPlaceholderOrZeroClock(s)) return wifiStatusClockLabel();
  if (withSeconds) return s;

  int sp = s.indexOf(' ');
  String suffix = (sp > 0) ? s.substring(sp) : "";
  String core = (sp > 0) ? s.substring(0, sp) : s;
  int c1 = core.indexOf(':');
  int c2 = core.indexOf(':', c1 + 1);
  if (c1 > 0 && c2 > c1) core = core.substring(0, c2);
  return core + suffix;
}

void parseAndStoreClock(const String& rawTime) {
  String s = rawTime;
  s.trim();
  if (isPlaceholderOrZeroClock(s)) { hasSyncedClock = false; return; }

  clockPeriod = "";
  clockIs12h = false;

  int sp = s.indexOf(' ');
  String core = s;
  if (sp > 0) {
    core = s.substring(0, sp);
    clockPeriod = s.substring(sp + 1);
    clockPeriod.trim();
    clockIs12h = (clockPeriod == "AM" || clockPeriod == "PM");
  }
  currentClockFormat = clockIs12h ? "12h" : "24h";

  int c1 = core.indexOf(':');
  if (c1 < 0) return;
  int c2 = core.indexOf(':', c1 + 1);
  clockHour = core.substring(0, c1).toInt();
  if (c2 > c1) {
    clockMinute = core.substring(c1 + 1, c2).toInt();
    clockSecond = core.substring(c2 + 1).toInt();
  } else {
    clockMinute = core.substring(c1 + 1).toInt();
    clockSecond = 0;
  }

  hasSyncedClock = true;
  lastTimeSyncMillis = millis();
  lastLocalTickMillis = millis();
}

String formatStoredClock() {
  if (!hasSyncedClock || clockHour < 0) return wifiStatusClockLabel();
  char buf[16];
  if (showSecondsFlag) snprintf(buf, sizeof(buf), "%02d:%02d:%02d", clockHour, clockMinute, clockSecond);
  else snprintf(buf, sizeof(buf), "%02d:%02d", clockHour, clockMinute);
  String out(buf);
  if (clockIs12h && clockPeriod.length() > 0) out += " " + clockPeriod;
  return out;
}

String clockCoreWithoutPeriod(const String& clockText) {
  int sp = clockText.indexOf(' ');
  if (sp > 0) return clockText.substring(0, sp);
  return clockText;
}

String clockPeriodTag(const String& clockText) {
  if (clockText.indexOf("PM") >= 0) return "PM";
  if (clockText.indexOf("AM") >= 0) return "AM";
  return "";
}

void tickStandaloneClock() {
  if (!hasSyncedClock) return;
  if (lastTimeSyncMillis != 0 && millis() - lastTimeSyncMillis < 1800) return;
  if (millis() - lastLocalTickMillis < 1000) return;

  lastLocalTickMillis += 1000;
  int prevMinute = clockMinute;
  clockSecond++;
  if (clockSecond >= 60) {
    clockSecond = 0;
    clockMinute++;
    if (clockMinute >= 60) {
      clockMinute = 0;
      clockHour = (clockHour + 1) % (clockIs12h ? 13 : 24);
      if (clockIs12h && clockHour == 0) clockHour = 1;
    }
  }
  if (showSecondsFlag || clockMinute != prevMinute) {
    updateClock(formatStoredClock(), currentDate, currentWeekday);
  }
}

void initNtpTime() {
  loadWifiPrefs();
  reconnectWifiFromPrefs();
}

void pollNtpTime() {
  if (millis() - lastNtpPollMs < 1000) return;
  lastNtpPollMs = millis();

  if (lastHostTimeMs != 0 && (millis() - lastHostTimeMs < 5000)) return;

  struct tm timeinfo;
  if (getLocalTime(&timeinfo, 15)) {
    ntpSynced = true;
    char tBuf[16], dBuf[16], wBuf[16];
    if (currentClockFormat == "12h") {
      strftime(tBuf, sizeof(tBuf), showSecondsFlag ? "%I:%M:%S %p" : "%I:%M %p", &timeinfo);
    } else {
      strftime(tBuf, sizeof(tBuf), showSecondsFlag ? "%H:%M:%S" : "%H:%M", &timeinfo);
    }

    if (currentDateFormat == "YYYY-MM-DD") strftime(dBuf, sizeof(dBuf), "%Y-%m-%d", &timeinfo);
    else if (currentDateFormat == "MM/DD/YYYY") strftime(dBuf, sizeof(dBuf), "%m/%d/%Y", &timeinfo);
    else strftime(dBuf, sizeof(dBuf), "%d/%m/%Y", &timeinfo);

    strftime(wBuf, sizeof(wBuf), "%a", &timeinfo);
    String nextTime(tBuf), nextDate(dBuf), nextWeek(wBuf);

    if (nextTime != currentTime || nextDate != currentDate || nextWeek != currentWeekday) {
      parseAndStoreClock(nextTime);
      updateClock(nextTime, nextDate, nextWeek);
    }
    return;
  }

  if (activeWifiSsid.length() > 0 && WiFi.status() != WL_CONNECTED && (millis() - lastNtpAttemptMs > 15000)) {
    reconnectWifiFromPrefs();
  }
}

uint16_t currentClockFg() {
  if (hasSyncedClock || wifiUiState == WIFI_UI_CONNECTED) return COLOR_ACCENT_GRN;
  if (wifiUiState == WIFI_UI_FAILED) return ST77XX_RED;
  return ST77XX_YELLOW;
}

void drawHeaderIcons(const String& timeStr, int yCenter, uint16_t bgColor) {
  tft.fillRect(175, 0, SCREEN_W - 175, 38, bgColor);
  int rightX = SCREEN_W - 12;

  if (showBatteryFlag) {
    tft.fillTriangle(rightX - 5, yCenter - 6, rightX - 10, yCenter + 1, rightX - 6, yCenter + 1, COLOR_DIM_TEXT);
    tft.fillTriangle(rightX - 4, yCenter - 1, rightX - 8, yCenter + 6, rightX - 3, yCenter + 1, COLOR_DIM_TEXT);
    rightX -= 18;
  }

  if (showWifiFlag) {
    const bool isConnected = (wifiUiState == WIFI_UI_CONNECTED);
    int cx = rightX - 8;
    int cy = yCenter + 5;
    uint16_t c = isConnected ? COLOR_DIM_TEXT : (wifiUiState == WIFI_UI_FAILED ? ST77XX_RED : ST77XX_YELLOW);
    tft.drawCircle(cx, cy, 8, c);
    tft.drawCircle(cx, cy, 5, c);
    tft.fillCircle(cx, cy, 2, c);
    tft.fillRect(cx - 10, cy + 1, 20, 12, bgColor);
    if (!isConnected) tft.drawLine(cx - 9, cy - 8, cx + 9, cy + 4, ST77XX_RED);
    rightX -= 24;
  }

  String tag = clockPeriodTag(timeStr);
  if (tag.length() > 0) {
    int pillW = 58, pillH = 24;
    int pillX = rightX - pillW;
    int pillY = yCenter - pillH / 2;
    tft.fillRoundRect(pillX, pillY, pillW, pillH, 12, COLOR_PANEL_DARK);
    tft.drawRoundRect(pillX, pillY, pillW, pillH, 12, COLOR_LINE_DARK);
    drawSunIcon(pillX + 16, yCenter, COLOR_ACCENT_GRN);
    tft.setTextSize(1);
    tft.setTextColor(COLOR_LIGHT_GREY, COLOR_PANEL_DARK);
    tft.setCursor(pillX + 31, yCenter - 3);
    tft.print(tag);
  }
}

void drawWeatherLine() {
  if (currentLayout != "weather") return;

  tft.fillRect(20, 190, 280, 20, COLOR_BG_DARK);
  if (!showWeatherForecastFlag) {
    lastDrawnWeather = "";
    return;
  }

  String line;
  uint16_t color = COLOR_DIM_TEXT;

  if (wifiUiState == WIFI_UI_NO_SSID) {
    line = "NO WIFI SSID";
    color = ST77XX_YELLOW;
  } else if (wifiUiState == WIFI_UI_FAILED) {
    line = "WIFI FAILED";
    color = ST77XX_RED;
  } else if (wifiUiState == WIFI_UI_CONNECTING) {
    line = "CONNECTING...";
    color = ST77XX_YELLOW;
  } else if (hasWeather) {
    line = weatherCond + " - " + weatherForecast;
    color = COLOR_LIGHT_GREY;
  } else if (!hasSyncedClock) {
    line = "SYNCING NTP...";
  } else {
    line = "FETCHING WEATHER...";
  }

  lastDrawnWeather = line;

  tft.setTextSize(1);
  tft.setTextColor(color, COLOR_BG_DARK);
  tft.setCursor(20, 196);
  tft.print(line);
}

void drawClockArea(const String& clockText) {
  uint16_t fg = currentClockFg();
  String core = clockCoreWithoutPeriod(clockText);
  String tag  = clockPeriodTag(clockText);

  if (currentLayout == "minimal") {
    tft.fillRect(24, 72, SCREEN_W - 48, 62, COLOR_BG_DARK);
    tft.fillRect(100, 124, 120, 20, COLOR_BG_DARK);
    if (showClockFlag) {
      uint8_t sz = hasSyncedClock ? ((core.length() > 6) ? 3 : 4) : 2;
      drawTextCenteredInRect(hasSyncedClock ? core : clockText, 88, sz, fg, COLOR_BG_DARK, 24, SCREEN_W - 48);
      if (tag.length() > 0) {
        drawTextCenteredInRect(tag, 128, 1, COLOR_DIM_TEXT, COLOR_BG_DARK, 100, 120);
      }
    }
    return;
  }

  if (currentLayout == "system") {
    tft.fillRect(18, 64, SCREEN_W - 36, 66, COLOR_BG_DARK);
    tft.fillRect(18, 112, 120, 18, COLOR_BG_DARK);
    if (showClockFlag) {
      uint8_t sz = hasSyncedClock ? ((core.length() > 6) ? 3 : 4) : 2;
      tft.setTextSize(sz);
      tft.setTextColor(fg, COLOR_BG_DARK);
      tft.setCursor(20, 72);
      tft.print(hasSyncedClock ? core : clockText);

      if (tag.length() > 0) {
        tft.setTextSize(1);
        tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
        tft.setCursor(20, 116);
        tft.print(tag);
      }
    }
    return;
  }

  if (currentLayout == "weather") {
    tft.fillRect(180, 48, 128, 24, COLOR_BG_DARK);
    if (showWeatherClockFlag) {
      tft.setTextSize(1);
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
      tft.setCursor(184, 56);
      tft.print(hasSyncedClock ? clockText : wifiStatusClockLabel());
    }
    return;
  }

  // Default: dashboard layout
  tft.fillRect(18, 54, SCREEN_W - 36, 60, COLOR_BG_DARK);
  tft.fillRect(18, 101, 100, 14, COLOR_BG_DARK);
  if (showClockFlag) {
    uint8_t sz = hasSyncedClock ? ((core.length() > 6) ? 3 : 4) : 2;
    tft.setTextSize(sz);
    tft.setTextColor(fg, COLOR_BG_DARK);
    tft.setCursor(20, 62);
    tft.print(hasSyncedClock ? core : clockText);

    if (tag.length() > 0) {
      tft.setTextSize(1);
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
      tft.setCursor(20, 103);
      tft.print(tag);
    }
  }
}

void drawClockOnly() {
  if (!showClockFlag || currentMode != MODE_DASHBOARD) return;
  String clockText = hasSyncedClock ? currentTime : wifiStatusClockLabel();
  if (clockText == lastDrawnTime) return;

  drawClockArea(clockText);
  lastDrawnTime = clockText;

  if (clockText != lastDrawnHeaderTime && currentLayout != "minimal") {
    drawHeaderIcons(clockText, 22, HEADER_BG);
    lastDrawnHeaderTime = clockText;
  }
}

void drawDashboardBaseFrame() {
  tft.fillScreen(COLOR_BG_DARK);
  tft.setTextWrap(false);
  tft.drawRoundRect(3, 3, SCREEN_W - 6, SCREEN_H - 6, 8, COLOR_LINE_DARK);

  String headerTitle = webConfigMode ? "WEB LOCK" : displayTitle;

  if (currentLayout == "minimal") {
    drawHeaderIcons(currentTime, 22, HEADER_BG);
    if (showStatusFlag) {
      tft.fillCircle(104, 54, 3, COLOR_ACCENT_GRN);
      tft.setTextSize(1);
      tft.setTextColor(COLOR_LIGHT_GREY, COLOR_BG_DARK);
      tft.setCursor(114, 50);
      tft.print(headerTitle);
    }
    return;
  }

  tft.fillCircle(22, 22, 4, COLOR_ACCENT_GRN);
  tft.setTextSize(1);
  tft.setTextColor(COLOR_LIGHT_GREY, HEADER_BG);
  tft.setCursor(34, 18);
  tft.print(headerTitle);
  tft.drawFastHLine(16, 40, SCREEN_W - 32, COLOR_LINE_DARK);

  if (currentLayout == "system") {
    tft.setTextSize(1);
    tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
    if (showClockFlag) {
      tft.setCursor(20, 50);
      tft.print("LOCAL TIME");
    }
    tft.drawFastHLine(16, 134, SCREEN_W - 32, COLOR_LINE_DARK);
    tft.drawFastHLine(16, 186, SCREEN_W - 32, COLOR_LINE_DARK);

    if (showStatusFlag) {
      tft.setCursor(20, 168);
      tft.print("CONNECTION");
    }

    if (showKeyCountFlag) {
      tft.setCursor(20, 196);
      tft.print("INPUTS");
      tft.setTextColor(COLOR_LIGHT_GREY, COLOR_BG_DARK);
      tft.setCursor(SCREEN_W - 68, 196);
      tft.print("6 KEYS");
    }

    if (showFooterFlag) {
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
      tft.setCursor(20, 218);
      tft.print(displayFooter);
    }
    return;
  }

  if (currentLayout == "weather") {
    tft.setTextSize(1);
    tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
    tft.setCursor(20, 50);
    tft.print("WEATHER & FORECAST");

    tft.fillRect(17, 75, 286, 96, COLOR_BG_DARK);

    if (showWeatherTempFlag) {
      tft.fillRoundRect(18, 76, 136, 94, 6, COLOR_PANEL_DARK);
      tft.drawRoundRect(18, 76, 136, 94, 6, COLOR_LINE_DARK);
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_PANEL_DARK);
      tft.setCursor(28, 86);
      tft.print(weatherUnit == "F" ? "TEMP (F)" : "TEMP (C)");
    }

    if (showWeatherHumidityFlag) {
      tft.fillRoundRect(166, 76, 136, 94, 6, COLOR_PANEL_DARK);
      tft.drawRoundRect(166, 76, 136, 94, 6, COLOR_LINE_DARK);
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_PANEL_DARK);
      tft.setCursor(176, 86);
      tft.print("HUMIDITY");
    }

    tft.drawFastHLine(16, 182, SCREEN_W - 32, COLOR_LINE_DARK);
    tft.fillRect(16, 212, 180, 22, COLOR_BG_DARK);
    if (showWeatherFooterFlag) {
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
      tft.setCursor(20, 218);
      tft.print(displayFooter);
    }
    return;
  }

  // Default: dashboard layout
  if (showStatusFlag) {
    tft.fillRoundRect(18, 132, 136, 56, 6, COLOR_PANEL_DARK);
    tft.drawRoundRect(18, 132, 136, 56, 6, COLOR_LINE_DARK);
    tft.setTextSize(1);
    tft.setTextColor(COLOR_DIM_TEXT, COLOR_PANEL_DARK);
    tft.setCursor(28, 141);
    tft.print("DEVICE");
    tft.fillCircle(32, 169, 3, COLOR_ACCENT_GRN);
    tft.setTextColor(COLOR_ACCENT_GRN, COLOR_PANEL_DARK);
    tft.setCursor(42, 165);
    tft.print(webConfigMode ? "WEB LOCK" : "ONLINE");
  }

  if (showKeyCountFlag) {
    tft.fillRoundRect(166, 132, 136, 56, 6, COLOR_PANEL_DARK);
    tft.drawRoundRect(166, 132, 136, 56, 6, COLOR_LINE_DARK);
    tft.setTextColor(COLOR_DIM_TEXT, COLOR_PANEL_DARK);
    tft.setCursor(176, 141);
    tft.print("MACRO KEYS");
    tft.setTextColor(COLOR_LIGHT_GREY, COLOR_PANEL_DARK);
    tft.setCursor(176, 165);
    tft.print("06 ACTIVE");
  }

  tft.drawFastHLine(16, 202, SCREEN_W - 32, COLOR_LINE_DARK);
  if (showFooterFlag) {
    tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
    tft.setCursor(20, 218);
    tft.print(displayFooter);
  }
  tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
  tft.setCursor(SCREEN_W - 68, 218);
  tft.print("ESP32-S3");
}

void drawDashboard() {
  currentMode = MODE_DASHBOARD;
  clockOverlayOnly = false;

  uint32_t curVisMask = weatherVisMask();
  uint32_t curUiMask = uiVisMask();
  bool needFullClear =
    dashboardFrameDirty ||
    currentLayout != lastRenderedLayout ||
    webConfigMode != lastRenderedWebCfg ||
    displayTitle != lastDrawnTitle ||
    displayFooter != lastDrawnFooter ||
    curUiMask != lastDrawnUiMask ||
    (currentLayout == "weather" && (weatherUnit != lastDrawnWeatherUnit || curVisMask != lastDrawnWeatherVisMask));

  if (needFullClear) {
    resetDrawCache();
    drawDashboardBaseFrame();
  }

  String clockText = hasSyncedClock ? currentTime : wifiStatusClockLabel();
  String weekText  = wifiStatusWeekdayLabel();

  if (needFullClear || wifiUiState != lastRenderedWifiUiState || clockText != lastDrawnHeaderTime) {
    if (currentLayout != "minimal") {
      drawHeaderIcons(clockText, 22, HEADER_BG);
    }
    lastDrawnHeaderTime = clockText;
  }

  if (needFullClear || clockText != lastDrawnTime || wifiUiState != lastRenderedWifiUiState) {
    drawClockArea(clockText);
    lastDrawnTime = clockText;
  }

  if (currentLayout == "minimal") {
    if (needFullClear || currentDate != lastDrawnDate) {
      tft.fillRect(40, 144, SCREEN_W - 80, 18, COLOR_BG_DARK);
      if (showDateFlag) {
        drawTextCenteredInRect(currentDate, 148, 1, COLOR_DIM_TEXT, COLOR_BG_DARK, 40, SCREEN_W - 80);
      }
      lastDrawnDate = currentDate;
    }
    if (needFullClear || weekText != lastDrawnWeekday) {
      tft.fillRect(40, 214, SCREEN_W - 80, 18, COLOR_BG_DARK);
      if (showFooterFlag) {
        drawTextCenteredInRect(weekText, 218, 1, COLOR_DIM_TEXT, COLOR_BG_DARK, 40, SCREEN_W - 80);
      }
      lastDrawnWeekday = weekText;
    }
  } else if (currentLayout == "system") {
    if (needFullClear || currentDate != lastDrawnDate) {
      tft.fillRect(18, 142, 284, 20, COLOR_BG_DARK);
      if (showDateFlag) {
        tft.setTextSize(1);
        tft.setTextColor(COLOR_LIGHT_GREY, COLOR_BG_DARK);
        tft.setCursor(20, 148);
        tft.print(currentDate);
      }
      lastDrawnDate = currentDate;
    }
    if (needFullClear || wifiUiState != lastRenderedWifiUiState) {
      tft.fillRect(180, 162, 124, 20, COLOR_BG_DARK);
      if (showStatusFlag) {
        drawTextCenteredInRect(
          wifiUiState == WIFI_UI_CONNECTED ? "CONNECTED" : "OFFLINE",
          168, 1,
          wifiUiState == WIFI_UI_CONNECTED ? COLOR_ACCENT_GRN :
          (wifiUiState == WIFI_UI_FAILED ? ST77XX_RED : ST77XX_YELLOW),
          COLOR_BG_DARK, 180, 124
        );
      }
    }
  } else if (currentLayout == "weather") {
    String tempDisplay = formatWeatherTempValue();
    String cardKey = String(hasWeather ? "1" : "0") + "|" + weatherUnit + "|" + tempDisplay + "|" + weatherHumidity + "|" + String(curVisMask);
    if (needFullClear || cardKey != lastDrawnWeatherCards || weatherUnit != lastDrawnWeatherUnit) {
      if (showWeatherTempFlag) {
        tft.fillRect(19, 106, 134, 58, COLOR_PANEL_DARK);
        if (hasWeather) {
          tft.setTextSize(3);
          tft.setTextColor(COLOR_ACCENT_GRN, COLOR_PANEL_DARK);
          tft.setCursor(24, 118);
          tft.print(tempDisplay);

          int16_t x1, y1;
          uint16_t w, h;
          tft.getTextBounds(tempDisplay, 24, 118, &x1, &y1, &w, &h);
          int degX = min(24 + (int)w + 4, 126);
          char unitChar = (weatherUnit == "F") ? 'F' : 'C';
          drawDegreeUnit(degX, 118, 2, unitChar, COLOR_ACCENT_GRN, COLOR_PANEL_DARK);
        } else {
          tft.setTextSize(3);
          tft.setTextColor(ST77XX_YELLOW, COLOR_PANEL_DARK);
          tft.setCursor(28, 118);
          tft.print("--");
        }
      }

      if (showWeatherHumidityFlag) {
        tft.fillRect(167, 106, 134, 58, COLOR_PANEL_DARK);
        tft.setTextSize(3);
        tft.setTextColor(hasWeather ? ST77XX_CYAN : ST77XX_YELLOW, COLOR_PANEL_DARK);
        tft.setCursor(176, 118);
        tft.print(hasWeather ? (weatherHumidity + "%") : "--");
      }

      lastDrawnWeatherCards = cardKey;
      lastDrawnWeatherUnit = weatherUnit;
    }

    drawWeatherLine();

    tft.fillRect(140, 214, 164, 18, COLOR_BG_DARK);
    if (showWeatherDateFlag) {
      tft.setTextSize(1);
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
      tft.setCursor(SCREEN_W - 126, 218);
      tft.print(currentDate);
    }
    lastDrawnDate = currentDate;
  } else {
    if (needFullClear || currentDate != lastDrawnDate) {
      tft.fillRect(18, 115, 284, 15, COLOR_BG_DARK);
      if (showDateFlag) {
        drawCalendarIcon(20, 117, COLOR_DIM_TEXT);
        tft.setTextSize(1);
        tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
        tft.setCursor(36, 119);
        tft.print(currentDate);
      }
      lastDrawnDate = currentDate;
    }
  }

  dashboardFrameDirty = false;
  lastRenderedLayout = currentLayout;
  lastRenderedWebCfg = webConfigMode;
  lastRenderedWifiUiState = wifiUiState;
  lastDrawnTitle = displayTitle;
  lastDrawnFooter = displayFooter;
  lastDrawnWeatherVisMask = curVisMask;
  lastDrawnUiMask = curUiMask;
}

void patchClockOverlay() {
  drawClockOnly();
}

void updateClock(String timeValue, String dateValue, String weekdayValue) {
  String normTime = normalizeTimeForDisplay(timeValue, showSecondsFlag);
  if (!hasSyncedClock) normTime = wifiStatusClockLabel();

  bool onlyTimeChanged =
    !dashboardFrameDirty &&
    currentMode == MODE_DASHBOARD &&
    currentLayout == lastRenderedLayout &&
    webConfigMode == lastRenderedWebCfg &&
    wifiUiState == lastRenderedWifiUiState &&
    dateValue == currentDate &&
    weekdayValue == currentWeekday &&
    lastDrawnTime.length() > 0;

  currentTime = normTime;
  currentDate = dateValue;
  currentWeekday = weekdayValue;

  if (currentMode != MODE_DASHBOARD) return;
  clockOverlayOnly = false;

  if (onlyTimeChanged) {
    drawClockOnly();
    return;
  }
  drawDashboard();
}

bool receiveExactBytes(uint8_t* destination, size_t length, uint32_t timeoutMs = 15000) {
  size_t received = 0;
  uint32_t lastReceiveTime = millis();
  while (received < length) {
    int avail = Serial.available();
    if (avail > 0) {
      size_t count = Serial.readBytes(destination + received, min((size_t)avail, length - received));
      if (count > 0) { received += count; lastReceiveTime = millis(); }
    }
    if (millis() - lastReceiveTime > timeoutMs) return false;
    yield();
  }
  return true;
}

void receiveFrame(size_t length) {
  lastWebActivityMs = millis();
  if (length != FRAME_SIZE) { Serial.println("ERROR:INVALID_FRAME_SIZE"); return; }
  currentMode = MODE_MEDIA;
  clockOverlayOnly = false;
  tft.fillScreen(ST77XX_BLACK);
  resetDrawCache();
  for (int y = 0; y < SCREEN_H; y += BAND_HEIGHT) {
    int rows = min(BAND_HEIGHT, SCREEN_H - y);
    if (!receiveExactBytes((uint8_t*)bandBuffer, (size_t)SCREEN_W * rows * 2, 15000)) {
      Serial.println("ERROR:INCOMPLETE_FRAME");
      return;
    }
    tft.drawRGBBitmap(0, y, bandBuffer, SCREEN_W, rows);
    yield();
  }
  Serial.println("FRAME_OK");
}

void processCommand(char* command) {
  if (strcmp(command, "HELLO") == 0) {
    Serial.println("DEVICE|ESP32S3|ESP32S3_ST7789_6KEY|2.2.3|ST7789|320|240|6");
    return;
  }
  if (strcmp(command, "PING") == 0) { lastWebActivityMs = millis(); Serial.println("PONG"); return; }
  if (strncmp(command, "CFG_MODE|", 9) == 0) { setWebConfigMode(atoi(command + 9) != 0); return; }
  if (strcmp(command, "CLEAR_WIFI") == 0) { clearWifiPrefs(); Serial.println("CLEAR_WIFI_OK"); return; }
  if (strncmp(command, "WIFI|", 5) == 0) {
    char* sep = strchr(command + 5, '|');
    if (!sep) { Serial.println("ERROR:INVALID_WIFI"); return; }
    *sep = '\0';
    String ssid(command + 5), pass(sep + 1);
    ssid.trim(); pass.trim();
    if (ssid.length() == 0) { Serial.println("ERROR:INVALID_WIFI"); return; }
    saveWifiPrefs(ssid, pass);
    reconnectWifiFromPrefs();
    Serial.println("WIFI_OK");
    return;
  }
  if (strncmp(command, "SET_WEATHER|", 12) == 0) {
    char* sep = strchr(command + 12, '|');
    if (sep) {
      *sep = '\0';
      weatherLat = atof(command + 12);
      weatherLon = atof(sep + 1);
      prefs.begin("macrodeck", false);
      prefs.putFloat("wLat", weatherLat);
      prefs.putFloat("wLon", weatherLon);
      prefs.end();
      lastWeatherFetchMs = 0;
      lastWeatherAttemptMs = 0;
      hasWeather = false;
      Serial.println("WEATHER_CFG_OK");
    }
    return;
  }
  if (strncmp(command, "TEMP_UNIT|", 10) == 0) {
    String u(command + 10);
    u.trim();
    u.toUpperCase();
    weatherUnit = (u == "F") ? "F" : "C";
    dashboardFrameDirty = true;
    resetDrawCache();
    saveDisplayPrefsDebounced(true);
    if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) drawDashboard();
    Serial.printf("TEMP_UNIT_OK:%s\n", weatherUnit.c_str());
    return;
  }
  if (strncmp(command, "TITLE|", 6) == 0) {
    lastWebActivityMs = millis();
    char* sep = strchr(command + 6, '|');
    if (sep) {
      *sep = '\0';
      displayTitle = String(command + 6);
      displayFooter = String(sep + 1);
    } else {
      displayTitle = String(command + 6);
    }
    displayTitle.trim();
    displayFooter.trim();
    if (displayTitle.length() == 0) displayTitle = "MACRO DECK";
    if (displayFooter.length() == 0) displayFooter = "CONTROL CENTER";
    dashboardFrameDirty = true;
    resetDrawCache();
    saveDisplayPrefsDebounced(true);
    if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) drawDashboard();
    Serial.println("TITLE_OK");
    return;
  }
  if (strncmp(command, "WCFG|", 5) == 0) {
    lastWebActivityMs = millis();
    int vals[6] = {1, 1, 1, 1, 1, 1};
    char* p = command + 5;
    for (int i = 0; i < 6 && p != nullptr; i++) {
      vals[i] = atoi(p);
      char* sep = strchr(p, '|');
      p = sep ? (sep + 1) : nullptr;
    }
    showWeatherTempFlag     = (vals[0] != 0);
    showWeatherHumidityFlag = (vals[1] != 0);
    showWeatherForecastFlag = (vals[2] != 0);
    showWeatherClockFlag    = (vals[3] != 0);
    showWeatherDateFlag     = (vals[4] != 0);
    showWeatherFooterFlag   = (vals[5] != 0);
    dashboardFrameDirty = true;
    resetDrawCache();
    saveDisplayPrefsDebounced(true);
    if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) drawDashboard();
    Serial.printf("WCFG_OK:%d|%d|%d|%d|%d|%d\n",
      vals[0], vals[1], vals[2], vals[3], vals[4], vals[5]);
    return;
  }
  if (strncmp(command, "SET_KEY|", 8) == 0) {
    char* p1 = command + 8; char* p2 = strchr(p1, '|');
    if (!p2) return; *p2 = '\0';
    int idx = atoi(p1);
    if (idx >= 0 && idx < KEY_COUNT) { keyBindings[idx].action = parseActionKind(p2 + 1); saveKeyBindingsPrefs(); Serial.println("SET_KEY_OK"); }
    return;
  }
  if (strncmp(command, "SET_ENC|", 8) == 0) {
    char* p1 = command + 8; char* p2 = strchr(p1, '|'); char* p3 = p2 ? strchr(p2 + 1, '|') : nullptr;
    if (p2 && p3) {
      *p2 = '\0'; *p3 = '\0';
      encCWAction = parseActionKind(p1); encCCWAction = parseActionKind(p2 + 1); encSwAction = parseActionKind(p3 + 1);
      saveKeyBindingsPrefs(); Serial.println("SET_ENC_OK");
    }
    return;
  }
  if (strcmp(command, "DASH") == 0) { lastWebActivityMs = millis(); dashboardFrameDirty = true; resetDrawCache(); drawDashboard(); Serial.println("DASH_OK"); return; }
  if (strcmp(command, "MEDIA") == 0) { lastWebActivityMs = millis(); currentMode = MODE_MEDIA; clockOverlayOnly = false; tft.fillScreen(ST77XX_BLACK); resetDrawCache(); Serial.println("MEDIA_OK"); return; }
  if (strcmp(command, "CLOCK_OVERLAY") == 0) { currentMode = MODE_DASHBOARD; clockOverlayOnly = true; patchClockOverlay(); Serial.println("CLOCK_OVERLAY_OK"); return; }
  if (strncmp(command, "CFG|", 4) == 0) {
    lastWebActivityMs = millis();
    const char* fields[13] = {nullptr};
    char* p = command + 4;
    for (int i = 0; i < 13 && p != nullptr; i++) {
      fields[i] = p;
      char* sep = strchr(p, '|');
      if (sep) { *sep = '\0'; p = sep + 1; } else { p = nullptr; }
    }
    if (fields[0] && strlen(fields[0])) currentLayout = String(fields[0]);
    if (fields[1] && strlen(fields[1])) { currentClockFormat = String(fields[1]); clockIs12h = (currentClockFormat == "12h"); }
    if (fields[2] && strlen(fields[2])) currentDateFormat = String(fields[2]);
    if (fields[3]) showClockFlag = (atoi(fields[3]) != 0);
    if (fields[4]) showSecondsFlag = (atoi(fields[4]) != 0);
    if (fields[5]) showWifiFlag = (atoi(fields[5]) != 0);
    if (fields[6]) showBatteryFlag = (atoi(fields[6]) != 0);
    if (fields[7] && strlen(fields[7])) {
      String u(fields[7]);
      u.trim();
      u.toUpperCase();
      weatherUnit = (u == "F") ? "F" : "C";
    }
    if (fields[8])  showKeyCountFlag = (atoi(fields[8]) != 0);
    if (fields[9])  showDateFlag     = (atoi(fields[9]) != 0);
    if (fields[10]) showStatusFlag   = (atoi(fields[10]) != 0);
    if (fields[11]) showFooterFlag   = (atoi(fields[11]) != 0);

    dashboardFrameDirty = true;
    resetDrawCache();
    saveDisplayPrefsDebounced(true);
    drawDashboard();
    Serial.printf("CFG_OK:%s|%s|CLK=%d|SEC=%d|DATE=%d|STAT=%d|FOOT=%d|WIFI=%d|BAT=%d|KEYS=%d\n",
      currentLayout.c_str(), weatherUnit.c_str(),
      showClockFlag ? 1 : 0, showSecondsFlag ? 1 : 0,
      showDateFlag ? 1 : 0, showStatusFlag ? 1 : 0,
      showFooterFlag ? 1 : 0, showWifiFlag ? 1 : 0,
      showBatteryFlag ? 1 : 0, showKeyCountFlag ? 1 : 0);
    return;
  }
  if (strncmp(command, "TIME|", 5) == 0) {
    lastHostTimeMs = millis(); lastWebActivityMs = millis();
    const char* fields[9] = {nullptr};
    char* p = command + 5;
    for (int i = 0; i < 9 && p != nullptr; i++) {
      fields[i] = p;
      char* sep = strchr(p, '|');
      if (sep) { *sep = '\0'; p = sep + 1; } else { p = nullptr; }
    }
    if (fields[0] && fields[1] && fields[2]) {
      bool cfgChanged = false;
      if (fields[3] && strlen(fields[3]) && String(fields[3]) != currentLayout) { currentLayout = String(fields[3]); cfgChanged = true; }
      if (fields[4] && (atoi(fields[4]) != 0) != showClockFlag) { showClockFlag = (atoi(fields[4]) != 0); cfgChanged = true; }
      if (fields[5] && (atoi(fields[5]) != 0) != showSecondsFlag) { showSecondsFlag = (atoi(fields[5]) != 0); cfgChanged = true; }
      if (fields[6] && (atoi(fields[6]) != 0) != showWifiFlag) { showWifiFlag = (atoi(fields[6]) != 0); cfgChanged = true; }
      if (fields[7] && (atoi(fields[7]) != 0) != showBatteryFlag) { showBatteryFlag = (atoi(fields[7]) != 0); cfgChanged = true; }
      parseAndStoreClock(String(fields[0]));
      if (cfgChanged) saveDisplayPrefsDebounced(false);
      updateClock(String(fields[0]), String(fields[1]), String(fields[2]));
      Serial.println("TIME_OK");
    }
    return;
  }
  if (strncmp(command, "FRAME|", 6) == 0) { receiveFrame(strtoul(command + 6, nullptr, 10)); return; }
}

void receiveSerialCommands() {
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\n') { rxBuffer[rxIndex] = '\0'; if (rxIndex > 0) processCommand(rxBuffer); rxIndex = 0; }
    else if (c != '\r') { if (rxIndex < sizeof(rxBuffer) - 1) rxBuffer[rxIndex++] = c; else rxIndex = 0; }
  }
}

void setup() {
  Serial.setRxBufferSize(8192);
  Serial.begin(SERIAL_BAUD);
  Serial.setTimeout(20);
  delay(1200);

  for (int i = 0; i < KEY_COUNT; i++) { pinMode(KEY_PINS[i], INPUT_PULLUP); keyLastState[i] = false; }
  pinMode(ENC_CLK_PIN, INPUT_PULLUP); pinMode(ENC_DT_PIN, INPUT_PULLUP); pinMode(ENC_SW_PIN, INPUT_PULLUP);
  encLastState = ((digitalRead(ENC_CLK_PIN) ? 1 : 0) << 1) | (digitalRead(ENC_DT_PIN) ? 1 : 0);

  ledcAttach(TFT_LED, 5000, 8);
  applyBacklightPwm();

  SPI.begin(TFT_SCK, SD_MISO, TFT_MOSI, -1);
  tft.setSPISpeed(TFT_SPI_SPEED);
  tft.init(240, 320);
  tft.setRotation(1);
  tft.invertDisplay(false);

  initSdCard();
  loadPrefs();
  applyBacklightPwm();
  initNtpTime();

  Keyboard.begin(); Consumer.begin(); SystemCtrl.begin(); USB.begin(); usbReady = true;

  dashboardFrameDirty = true;
  drawDashboard();
  Serial.println("MACRO_DECK_READY");
}

void loop() {
  receiveSerialCommands();
  pollPhysicalInputs();
  pollWifiStatusUi();
  pollNtpTime();
  tickStandaloneClock();
  pollWeatherWifi();
}