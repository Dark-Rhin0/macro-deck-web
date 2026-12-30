#include <esp_heap_caps.h>
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>
#include <SPI.h>
#include <SD.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <LovyanGFX.hpp>
#include <JPEGDEC.h>

#include "USB.h"
#include "USBCDC.h"
#include "USBHIDKeyboard.h"
#include "USBHIDConsumerControl.h"
#include "USBHIDSystemControl.h"
#include "USBHID.h"

#if !defined(ARDUINO_USB_MODE) || (ARDUINO_USB_MODE != 0)
#error "Select Tools > USB Mode > USB-OTG (TinyUSB) for native CDC + HID."
#endif
#if defined(ARDUINO_USB_CDC_ON_BOOT) && (ARDUINO_USB_CDC_ON_BOOT != 0)
#error "Set Tools > USB CDC On Boot > Disabled; this sketch registers its own USBCDC interface."
#endif

// =====================================
// WIFI, NTP & WEATHER CONFIGURATION
// =====================================
static const char* WIFI_SSID = "YOUR_WIFI_SSID";
static const char* WIFI_PASS = "YOUR_WIFI_PASS";
static const char* NTP_TZ_INFO = "ICT-7";
static const char* NTP_SERVER_1 = "pool.ntp.org";
static const char* NTP_SERVER_2 = "time.google.com";

float weatherLat = 10.8065f;
float weatherLon = 106.6075f;
uint32_t weatherIntervalMs = 15UL * 60UL * 1000UL;

// =====================================
// BUS 1: TFT 2.4" SPI (SPI2_HOST + DMA)
// =====================================
#define TFT_SCK       38
#define TFT_MOSI      39
#define TFT_CS        42
#define TFT_DC        40
#define TFT_RST       41
#define TFT_LED       36
#define TFT_SPI_SPEED 80000000  // Giong CYD: 80MHz. Neu day noi dai bi soc hat, ha xuong 60000000 hoac 40000000

// =====================================
// ONBOARD RGB LED (WS2812 - GPIO 48)
// =====================================
#define RGB_LED_PIN   48

// =====================================
// BUS 2: SD CARD (HSPI / SPI3_HOST)
// =====================================
#define SD_SCK        21
#define SD_MOSI       47
#define SD_MISO       37
#define SD_CS         35
#define SD_SPI_SPEED  20000000      // Giong CYD: 20MHz on dinh, tu fallback 16MHz/8MHz neu loi
#define ENABLE_SD_DIAGNOSTICS true  // Hoc tu CYD: kiem tra loai the, file .mjpeg (bo qua ._*), 4 byte dau va doc sau khi ghi TFT
#define SD_CONFIG_PATH "/config.json"
#define SD_BOOT_STATE_PATH "/boot_state.json"

// =====================================
// MJPEG PLAYER TUNING (HOC TU CYD)
// =====================================
// MJPEG_FORCE_FREE_RUN = false: ton trong fps tu lenh MEDIA_PLAY|<path>|<fps> (neu bo trong |fps thi mac dinh 0 = free-run)
// MJPEG_FORCE_FREE_RUN = true : luon chay het toc luc (free-run giong CYD) ke ca khi web gui |30
#define MJPEG_FORCE_FREE_RUN false
// true  = ping-pong DMA 2x10KB (chong CPU decode + SPI DMA, nhanh hon CYD)
// false = ve dong bo pushImage() truc tiep trong callback (y het draw16bitBeRGBBitmap cua CYD de doi chieu)
#define MJPEG_DEFAULT_USE_DMA false

// =====================================
// INPUT PINS & SCREEN CONSTANTS
// =====================================
#define KEY_COUNT 6
static const int KEY_PINS[KEY_COUNT] = { 1, 2, 3, 4, 5, 6 };
#define ENC_CLK_PIN 7
#define ENC_DT_PIN  8
#define ENC_SW_PIN  9

// Kich thuoc landscape (Dashboard mac dinh, rotation = 1)
#define SCREEN_W 320
#define SCREEN_H 240
#define RAW_FRAME_BYTES (SCREEN_W * SCREEN_H * 2)
#define SERIAL_BAUD 2000000

// RGB565 colors
#define ST77XX_BLACK     0x0000
#define ST77XX_RED       0xF800
#define ST77XX_YELLOW    0xFFE0
#define ST77XX_CYAN      0x07FF
#define COLOR_LIGHT_GREY 0xC618
#define COLOR_DIM_TEXT   0x7BEF
#define COLOR_LINE_DARK  0x2965
#define COLOR_BG_DARK    0x0841
#define COLOR_PANEL_DARK 0x18E3
#define COLOR_ACCENT_GRN 0x5FE9

static const uint16_t HEADER_BG      = COLOR_BG_DARK;
static const uint16_t CLOCK_CARD_BG  = COLOR_BG_DARK;
static const uint16_t CLOCK_FRAME_FG = COLOR_LINE_DARK;

// =====================================
// LOVYANGFX CUSTOM DRIVER
// =====================================
class StreamDeckLCD : public lgfx::LGFX_Device {
  lgfx::Panel_ST7789 _panel;
  // Neu man hinh dung chip ILI9341 thi doi dong tren thanh:
  // lgfx::Panel_ILI9341 _panel;
  lgfx::Bus_SPI _bus;

public:
  StreamDeckLCD() {
    {
      auto cfg = _bus.config();
      cfg.spi_host = SPI2_HOST;
      cfg.spi_mode = 0;
      cfg.freq_write = TFT_SPI_SPEED;
      cfg.freq_read = 16000000;
      cfg.spi_3wire = false;
      cfg.use_lock = false;
      cfg.dma_channel = SPI_DMA_CH_AUTO;
      cfg.pin_sclk = TFT_SCK;
      cfg.pin_mosi = TFT_MOSI;
      cfg.pin_miso = -1;
      cfg.pin_dc = TFT_DC;
      _bus.config(cfg);
      _panel.setBus(&_bus);
    }
    {
      auto cfg = _panel.config();
      cfg.pin_cs = TFT_CS;
      cfg.pin_rst = TFT_RST;
      cfg.pin_busy = -1;
      cfg.panel_width = 240;
      cfg.panel_height = 320;
      cfg.memory_width = 240;
      cfg.memory_height = 320;
      cfg.offset_x = 0;
      cfg.offset_y = 0;
      cfg.offset_rotation = 0;
      cfg.dummy_read_pixel = 8;
      cfg.dummy_read_bits = 1;
      cfg.readable = false;
      cfg.invert = false;      // Neu mau bi am ban -> doi thanh true
      cfg.rgb_order = false;   // Neu do/xanh dao nhau -> doi thanh true
      cfg.dlen_16bit = false;
      cfg.bus_shared = false;  // Bus rieng 100%, khong chia se voi SD
      _panel.config(cfg);
    }
    setPanel(&_panel);
  }
};

StreamDeckLCD tft;
SPIClass sdSPI(HSPI);
JPEGDEC jpeg;

Preferences prefs;
Preferences wifiPrefs;
bool sdReady = false;
bool psramReady = false;

// USB native composite: CDC + HID keyboard/consumer/system reports.
// HID manager reports the actual host-side HID readiness.
USBCDC USBSerial;
USBHID HID;
USBHIDKeyboard Keyboard;
USBHIDConsumerControl Consumer;
USBHIDSystemControl SystemCtrl;
volatile bool usbDeviceStarted = false;
volatile bool usbCdcConnected = false;
bool usbReady = false;

// Existing Macro Deck protocol is routed to native USB CDC.
#define DeckSerial USBSerial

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

enum ActionKind : int {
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

ActionKind parseActionKind(const char* name);
void executeAction(ActionKind act);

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

// =====================================
// BUFFERS & SINGLE-BUFFER CYD-STYLE MJPEG PIPELINE
// (Khong dung task Core 0 + queue -> bo race condition close()/read(),
//  giam RAM tu 2x48KB+16KB xuong 1x60KB+8KB, khong block loop() cho HID/DeckSerial)
// =====================================
#define BAND_HEIGHT 8
#define BAND_BUFFER_SIZE (SCREEN_W * BAND_HEIGHT)
uint16_t* bandBuffer = nullptr;
#define FRAME_SIZE RAW_FRAME_BYTES

// fullFrameBuf (PSRAM) CHI dung cho anh/video RAW (.565 / .anim565 / FRAME|)
static uint16_t* fullFrameBuf = nullptr;

// Dung chung 1 cap ping-pong DMA buffer duy nhat (2x10KB trong Internal DMA SRAM)
#define STRIP_H 16
#define STRIP_BUF_PIXELS (SCREEN_W * STRIP_H)
static uint16_t* stripBuf[2] = { nullptr, nullptr };
static uint8_t stripIdx = 0;
static int curStripY = -1;
static int curStripH = 0;
static int jpegImgXOff = 0;
static int jpegImgW = SCREEN_W;
static int curScrW = SCREEN_W;
static int curScrH = SCREEN_H;


#define MJPEG_IO_BUF_SIZE 4096
#define MJPEG_BUF_INTERNAL_CYD (60 * 1024)

static uint8_t* mjpegBuf = nullptr;
static size_t mjpegBufCap = 0;
static bool mjpegBufInPsram = false;
static uint8_t* mjpegIoBuf = nullptr;
static size_t mjpegIoPos = 0;
static size_t mjpegIoLen = 0;

static bool mjpegUseDma = MJPEG_DEFAULT_USE_DMA;
static bool mjpegForceFreeRun = MJPEG_FORCE_FREE_RUN;
static bool mjpegSpiLocked = false;
static bool mjpegSwapSaved = false;
static bool mjpegPrevSwapBytes = true;
static bool mjpegFirstFrame = true;
static bool mjpegHadValidFrame = false;
static uint32_t mjpegOverflowStreak = 0;
static bool mediaFrameBusy = false;

// CYD-style profiling (nang cap len micro-giay: READ / DEC / SHOW / FPS / WxH / SCALE)
static uint32_t mjpegWinStartMs = 0;
static uint32_t mjpegWinFrames = 0;
static uint32_t mjpegDropCount = 0;
static uint32_t mjpegReadUs = 0;
static uint32_t mjpegDecUs = 0;
static uint32_t mjpegShowUs = 0;
static uint32_t jpegFrameShowUs = 0;
static uint64_t mjpegBytesSum = 0;
static int mjpegLastW = 0;
static int mjpegLastH = 0;
static int mjpegLastScale = 1;

enum DisplayMode {
  MODE_DASHBOARD,
  MODE_MEDIA
};

DisplayMode currentMode = MODE_DASHBOARD;

enum MediaPlayType {
  MEDIA_NONE = 0,
  MEDIA_RAW_STREAM,
  MEDIA_IMAGE_JPG,
  MEDIA_VIDEO_MJPEG,
  MEDIA_RAW_565,
  MEDIA_ANIM_565
};

MediaPlayType activeMediaType = MEDIA_NONE;
File mediaFile;
uint32_t lastMediaFrameUs = 0;
uint32_t mediaFrameIntervalUs = 0; // 0 = free-running y het CYD

// SD upload state
File sdUploadFile;
size_t sdUploadExpected = 0;
size_t sdUploadReceived = 0;
size_t sdUploadSinceFlush = 0;

#define SD_RX_CHUNK_MAX 4096
uint8_t* sdChunkBuf = nullptr;

struct __attribute__((packed)) RawAnimHeader {
  char magic[4];      // "RGB5"
  uint16_t width;     // 320 (ngang) hoac 240 (doc)
  uint16_t height;    // 240 (ngang) hoac 320 (doc)
  uint8_t fps;
  uint8_t reserved;
  uint32_t frames;
};

uint16_t animWidth = SCREEN_W;
uint16_t animHeight = SCREEN_H;
uint32_t animTotalFrames = 0;
uint32_t animCurrentFrame = 0;
uint32_t animDataOffset = sizeof(RawAnimHeader);
String activeMediaPath = "";

bool webConfigMode = false;
uint32_t lastWebActivityMs = 0;
const uint32_t WEB_MODE_TIMEOUT_MS = 60000;

uint8_t tftBrightness = 255;

char rxBuffer[384];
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
String weatherUnit = "C";
bool hasWeather = false;
uint32_t lastWeatherFetchMs = 0;
uint32_t lastWeatherAttemptMs = 0;

bool showWeatherTempFlag = true;
bool showWeatherHumidityFlag = true;
bool showWeatherForecastFlag = true;
bool showWeatherClockFlag = true;
bool showWeatherDateFlag = true;
bool showWeatherFooterFlag = true;

String currentLayout = "dashboard";
String currentClockFormat = "24h";
String currentDateFormat = "DD/MM/YYYY";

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
void stopMediaPlayback(bool redrawDash);
void saveBootStateToSd(const char* mode, const char* rawType, const String& rawPath, uint16_t fps);
bool startMjpegFromSd(const char* path, uint16_t fps, bool persistBootState = true);
void runSdDiagnostics(bool testDisplayWrite = true);

// Dat ham SAU toan bo enum/struct de Arduino IDE khong chen prototype len tren enum ActionKind
static void lockRgbLedOff() {
  rgbLedWrite(RGB_LED_PIN, 0, 0, 0);
  delay(2);
  rgbLedWrite(RGB_LED_PIN, 0, 0, 0);
}

static void mjpegEndSpiIfOpen() {
  if (mjpegSpiLocked) {
    tft.waitDMA();
    tft.endWrite();
    mjpegSpiLocked = false;
  }
}

static void mjpegRestoreSwapIfSaved() {
  if (mjpegSwapSaved) {
    tft.setSwapBytes(mjpegPrevSwapBytes);
    mjpegSwapSaved = false;
  }
}

static void setDisplayRotationSafe(uint8_t targetRot, bool clearIfChanged) {
  if (tft.getRotation() != targetRot) {
    mjpegEndSpiIfOpen();
    tft.setRotation(targetRot);
    if (clearIfChanged) {
      tft.fillScreen(ST77XX_BLACK);
    }
  }
}

static uint8_t* allocAligned(size_t len, bool preferPsram = true) {
  uint8_t* p = nullptr;
  if (preferPsram && psramReady) {
    p = (uint8_t*)heap_caps_aligned_calloc(16, 1, len, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  }
  if (!p) {
    p = (uint8_t*)heap_caps_aligned_calloc(16, 1, len, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  }
  if (!p) {
    p = (uint8_t*)heap_caps_aligned_calloc(16, 1, len, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  }
  return p;
}

static uint8_t* allocInternalNoDma(size_t len) {
  return (uint8_t*)heap_caps_aligned_calloc(16, 1, len, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
}

static void releaseMjpegResources() {
  if (mjpegBuf) {
    heap_caps_free(mjpegBuf);
    mjpegBuf = nullptr;
  }
  mjpegBufCap = 0;
  mjpegBufInPsram = false;
  if (mjpegIoBuf) {
    heap_caps_free(mjpegIoBuf);
    mjpegIoBuf = nullptr;
  }
  mjpegIoPos = 0;
  mjpegIoLen = 0;
}

static bool ensureMjpegResources() {
  if (!mjpegBuf) {
    size_t freeInt = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    size_t largestInt = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    const size_t capsSram[] = { MJPEG_BUF_INTERNAL_CYD, 48 * 1024, 36 * 1024, 28 * 1024, 20 * 1024, 16 * 1024 };
    for (int i = 0; i < 6; i++) {
      size_t cap = capsSram[i];
      if (freeInt > cap + 32000 && largestInt >= cap) {
        uint8_t* b = allocInternalNoDma(cap);
        if (b) {
          mjpegBuf = b;
          mjpegBufCap = cap;
          mjpegBufInPsram = false;
          break;
        }
      }
    }

    if (!mjpegBuf && psramReady) {
      const size_t capsPsram[] = { 128 * 1024, 96 * 1024, 64 * 1024 };
      for (int i = 0; i < 3; i++) {
        size_t cap = capsPsram[i];
        uint8_t* b = (uint8_t*)heap_caps_aligned_calloc(16, 1, cap, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (b) {
          mjpegBuf = b;
          mjpegBufCap = cap;
          mjpegBufInPsram = true;
          break;
        }
      }
    }
  }
  if (!mjpegIoBuf) {
    mjpegIoBuf = allocInternalNoDma(MJPEG_IO_BUF_SIZE);
    if (!mjpegIoBuf) {
      mjpegIoBuf = (uint8_t*)heap_caps_malloc(MJPEG_IO_BUF_SIZE, MALLOC_CAP_8BIT);
    }
  }
  if (!mjpegBuf || mjpegBufCap == 0 || !mjpegIoBuf) {
    DeckSerial.printf("MJPEG_RAM_FAIL|FREE_INT=%u|LARGEST=%u|MBUF=%u|IOBUF=%d\n",
                  (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
                  (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
                  (unsigned)mjpegBufCap,
                  mjpegIoBuf != nullptr ? 1 : 0);
    releaseMjpegResources();
    return false;
  }
  return true;
}

static inline void fastBlitBand(int x, int y, int w, int h, uint16_t* pixels) {
  tft.startWrite();
  tft.waitDMA();
  tft.pushImage(x, y, w, h, pixels);
  tft.waitDMA();
  tft.endWrite();
}

static void ensureParentDirsOnSd(const String& path) {
  int lastSlash = path.lastIndexOf('/');
  if (lastSlash <= 0) return;
  String dir = path.substring(0, lastSlash);
  if (!SD.exists(dir)) {
    SD.mkdir(dir);
  }
}

// =====================================
// SD DIAGNOSTICS (HOC TU TUTORIAL CYD)
// =====================================
static const char* sdCardTypeName(uint8_t cardType) {
  switch (cardType) {
    case CARD_NONE: return "NONE";
    case CARD_MMC:  return "MMC";
    case CARD_SD:   return "SDSC";
    case CARD_SDHC: return "SDHC";
    default:        return "UNKNOWN";
  }
}

static bool isPlayableMjpegName(const String& fileName) {
  int slashIdx = fileName.lastIndexOf('/');
  String base = (slashIdx >= 0) ? fileName.substring(slashIdx + 1) : fileName;
  String lower = base;
  lower.toLowerCase();
  return lower.endsWith(".mjpeg") && !base.startsWith("._");
}

static String buildSdPath(const char* folder, const String& fileName) {
  if (fileName.startsWith("/")) return fileName;
  if (fileName.indexOf('/') >= 0) return "/" + fileName;
  return String(folder) + "/" + fileName;
}

static void printFileReadTest(File& file) {
  uint8_t bytes[4] = { 0, 0, 0, 0 };
  int rd = file.read(bytes, sizeof(bytes));
  DeckSerial.printf("read=%d first bytes=%02X %02X %02X %02X\n",
                rd, bytes[0], bytes[1], bytes[2], bytes[3]);
}

static String scanDiagFolder(const char* folder) {
  File dir = SD.open(folder);
  if (!dir) {
    DeckSerial.printf("SD_DIAG: folder %s not found\n", folder);
    return "";
  }
  if (!dir.isDirectory()) {
    DeckSerial.printf("SD_DIAG: %s is not a folder\n", folder);
    dir.close();
    return "";
  }
  String firstMjpeg = "";
  while (true) {
    File entry = dir.openNextFile();
    if (!entry) break;
    String name = entry.name();
    DeckSerial.printf("SD_DIAG entry [%s]: '%s', size=%lu, dir=%d\n",
                  folder, name.c_str(), (unsigned long)entry.size(), entry.isDirectory() ? 1 : 0);
    if (firstMjpeg.length() == 0 && !entry.isDirectory() && isPlayableMjpegName(name)) {
      firstMjpeg = buildSdPath(folder, name);
      DeckSerial.print("SD_DIAG openNextFile test: ");
      printFileReadTest(entry);
    }
    entry.close();
  }
  dir.close();
  return firstMjpeg;
}

void runSdDiagnostics(bool testDisplayWrite) {
  if (!ENABLE_SD_DIAGNOSTICS && testDisplayWrite) {
    return;
  }
  DeckSerial.println("SD_DIAG start");
  if (!sdReady || SD.cardType() == CARD_NONE) {
    DeckSerial.println("SD_DIAG: SD not ready or CARD_NONE");
    DeckSerial.println("SD_DIAG end");
    return;
  }
  DeckSerial.printf("SD_DIAG Card type: %s, size: %llu MB\n",
                sdCardTypeName(SD.cardType()),
                SD.cardSize() / (1024ULL * 1024ULL));

  String sample = scanDiagFolder("/mjpeg");
  String sampleMedia = scanDiagFolder("/media");
  if (sample.length() == 0) sample = sampleMedia;

  if (sample.length() == 0) {
    DeckSerial.println("SD_DIAG: no .mjpeg file found in /mjpeg or /media");
    DeckSerial.println("SD_DIAG end");
    return;
  }

  if (testDisplayWrite) {
    mjpegEndSpiIfOpen();
    DeckSerial.println("SD_DIAG: writing to display before direct-open test");
    tft.fillScreen(ST77XX_BLACK);
  }
  File directFile = SD.open(sample.c_str(), FILE_READ);
  if (!directFile || directFile.isDirectory()) {
    DeckSerial.printf("SD_DIAG direct-open: FAIL for %s\n", sample.c_str());
  } else {
    DeckSerial.printf("SD_DIAG direct-open: OK (%s), size=%lu, ", sample.c_str(), (unsigned long)directFile.size());
    printFileReadTest(directFile);
  }
  if (directFile) directFile.close();
  DeckSerial.println("SD_DIAG end");
}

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
  if (hasSyncedClock) {
    String w = currentWeekday;
    w.trim();
    w.toUpperCase();
    return w;
  }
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
  int w = tft.textWidth(text);
  int x = boxX + (boxW - w) / 2;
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

static void drawMoonIcon(int cx, int cy, uint16_t color, uint16_t bgColor) {
  tft.fillCircle(cx, cy, 6, color);
  tft.fillCircle(cx + 3, cy - 2, 5, bgColor);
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

int extractJsonInt(const String& json, const char* key, int fallback) {
  String pattern = String("\"") + key + "\"";
  int k = json.indexOf(pattern);
  if (k < 0) return fallback;
  int colon = json.indexOf(':', k + pattern.length());
  if (colon < 0) return fallback;
  String tail = json.substring(colon + 1);
  tail.trim();
  return tail.toInt();
}

void saveBootStateToSd(const char* mode, const char* rawType, const String& rawPath, uint16_t fps) {
  if (!sdReady) return;
  if (SD.exists(SD_BOOT_STATE_PATH)) SD.remove(SD_BOOT_STATE_PATH);
  File f = SD.open(SD_BOOT_STATE_PATH, FILE_WRITE);
  if (!f) return;

  String safePath = rawPath;
  safePath.replace("\"", "");
  f.printf(
    "{\n"
    "  \"mode\": \"%s\",\n"
    "  \"layout\": \"%s\",\n"
    "  \"raw_type\": \"%s\",\n"
    "  \"raw_path\": \"%s\",\n"
    "  \"fps\": %u\n"
    "}\n",
    mode,
    currentLayout.c_str(),
    rawType,
    safePath.c_str(),
    (unsigned int)fps
  );
  f.flush();
  f.close();
}

bool loadConfigFromSd() {
  if (!sdReady) return false;
  File f = SD.open(SD_CONFIG_PATH, FILE_READ);
  if (!f) return false;
  String json = f.readString();
  f.close();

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
  if (SD.exists(SD_CONFIG_PATH)) SD.remove(SD_CONFIG_PATH);
  File f = SD.open(SD_CONFIG_PATH, FILE_WRITE);
  if (!f) return;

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
    currentLayout.c_str(), displayTitle.c_str(), displayFooter.c_str(),
    currentClockFormat.c_str(), currentDateFormat.c_str(), weatherUnit.c_str(),
    showClockFlag ? "true" : "false", showSecondsFlag ? "true" : "false",
    showDateFlag ? "true" : "false", showStatusFlag ? "true" : "false",
    showFooterFlag ? "true" : "false", showWifiFlag ? "true" : "false",
    showBatteryFlag ? "true" : "false", showKeyCountFlag ? "true" : "false",
    showWeatherTempFlag ? "true" : "false", showWeatherHumidityFlag ? "true" : "false",
    showWeatherForecastFlag ? "true" : "false", showWeatherClockFlag ? "true" : "false",
    showWeatherDateFlag ? "true" : "false", showWeatherFooterFlag ? "true" : "false",
    (unsigned int)tftBrightness
  );
  f.flush();
  f.close();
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
  tftBrightness           = prefs.getUChar("bright", 255);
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

  sdSPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);
  sdReady = SD.begin(SD_CS, sdSPI, SD_SPI_SPEED, "/sd") && (SD.cardType() != CARD_NONE);
  if (!sdReady) {
    sdReady = SD.begin(SD_CS, sdSPI, 16000000, "/sd") && (SD.cardType() != CARD_NONE);
  }
  if (!sdReady) {
    sdReady = SD.begin(SD_CS, sdSPI, 8000000, "/sd") && (SD.cardType() != CARD_NONE);
  }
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
  if (currentMode == MODE_MEDIA && (activeMediaType == MEDIA_VIDEO_MJPEG || activeMediaType == MEDIA_ANIM_565)) return;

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

  if (!http.begin(client, url)) return;
  http.setTimeout(8000);
  int code = http.GET();
  if (code != HTTP_CODE_OK) { http.end(); return; }

  String body = http.getString();
  http.end();

  int curPos = body.indexOf("\"current\"");
  String currentBlock = (curPos >= 0) ? body.substring(curPos) : body;

  String tStr, hStr, cStr;
  bool okTemp = extractJsonNumberAfter(currentBlock, "\"temperature_2m\"", tStr);
  bool okHum  = extractJsonNumberAfter(currentBlock, "\"relative_humidity_2m\"", hStr);
  bool okCode = extractJsonNumberAfter(currentBlock, "\"weather_code\"", cStr);

  if (!okTemp && !okHum) return;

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
      DeckSerial.println("PC_BRT|UP");
      break;
    case ACT_PC_BRT_DOWN:
      DeckSerial.println("PC_BRT|DOWN");
      break;
    default:
      break;
  }
}

void setWebConfigMode(bool enabled) {
  bool changed = webConfigMode != enabled;
  webConfigMode = enabled;
  if (enabled) { lastWebActivityMs = millis(); DeckSerial.println("CFG_MODE_ON"); }
  else { DeckSerial.println("CFG_MODE_OFF"); }
  if (changed && currentMode == MODE_DASHBOARD && !clockOverlayOnly) {
    dashboardFrameDirty = true;
    drawDashboard();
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
      int prevHour = clockHour;
      clockHour = (clockHour + 1) % (clockIs12h ? 13 : 24);
      if (clockIs12h) {
        if (clockHour == 0) clockHour = 1;
        if (prevHour == 11 && clockHour == 12) {
          if (clockPeriod == "AM") clockPeriod = "PM";
          else if (clockPeriod == "PM") clockPeriod = "AM";
        }
      }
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
  if (currentMode == MODE_MEDIA && (activeMediaType == MEDIA_VIDEO_MJPEG || activeMediaType == MEDIA_ANIM_565)) return;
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
    if (tag == "PM") {
      drawMoonIcon(pillX + 16, yCenter, COLOR_ACCENT_GRN, COLOR_PANEL_DARK);
    } else {
      drawSunIcon(pillX + 16, yCenter, COLOR_ACCENT_GRN);
    }
    tft.setTextSize(1);
    tft.setTextColor(COLOR_LIGHT_GREY, COLOR_PANEL_DARK);
    tft.setCursor(pillX + 31, yCenter - 3);
    tft.print(tag);
  }
}

void drawWeatherLine() {
  if (currentLayout != "weather") return;
  tft.fillRect(20, 190, 280, 20, COLOR_BG_DARK);
  if (!showWeatherForecastFlag) { lastDrawnWeather = ""; return; }

  String line;
  uint16_t color = COLOR_DIM_TEXT;
  if (wifiUiState == WIFI_UI_NO_SSID) { line = "NO WIFI SSID"; color = ST77XX_YELLOW; }
  else if (wifiUiState == WIFI_UI_FAILED) { line = "WIFI FAILED"; color = ST77XX_RED; }
  else if (wifiUiState == WIFI_UI_CONNECTING) { line = "CONNECTING..."; color = ST77XX_YELLOW; }
  else if (hasWeather) { line = weatherCond + " - " + weatherForecast; color = COLOR_LIGHT_GREY; }
  else if (!hasSyncedClock) { line = "SYNCING NTP..."; }
  else { line = "FETCHING WEATHER..."; }

  lastDrawnWeather = line;
  tft.setTextSize(1);
  tft.setTextColor(color, COLOR_BG_DARK);
  tft.setCursor(20, 196);
  tft.print(line);
}

void drawClockArea(const String& clockText) {
  uint16_t fg = currentClockFg();
  String core = clockCoreWithoutPeriod(clockText);
  String weekText = wifiStatusWeekdayLabel();

  if (currentLayout == "minimal") {
    tft.fillRect(24, 72, SCREEN_W - 48, 62, COLOR_BG_DARK);
    tft.fillRect(60, 124, SCREEN_W - 120, 20, COLOR_BG_DARK);
    if (showClockFlag) {
      uint8_t sz = hasSyncedClock ? ((core.length() > 6) ? 3 : 4) : 2;
      drawTextCenteredInRect(hasSyncedClock ? core : clockText, 88, sz, fg, COLOR_BG_DARK, 24, SCREEN_W - 48);
      if (weekText.length() > 0) drawTextCenteredInRect(weekText, 128, 1, COLOR_DIM_TEXT, COLOR_BG_DARK, 60, SCREEN_W - 120);
    }
    return;
  }

  if (currentLayout == "system") {
    tft.fillRect(18, 64, SCREEN_W - 36, 66, COLOR_BG_DARK);
    tft.fillRect(18, 112, 160, 18, COLOR_BG_DARK);
    if (showClockFlag) {
      uint8_t sz = hasSyncedClock ? ((core.length() > 6) ? 3 : 4) : 2;
      tft.setTextSize(sz); tft.setTextColor(fg, COLOR_BG_DARK); tft.setCursor(20, 72);
      tft.print(hasSyncedClock ? core : clockText);
      if (weekText.length() > 0) {
        tft.setTextSize(1); tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(20, 116); tft.print(weekText);
      }
    }
    return;
  }

  if (currentLayout == "weather") {
    tft.fillRect(180, 48, 128, 24, COLOR_BG_DARK);
    if (showWeatherClockFlag) {
      tft.setTextSize(1); tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(184, 56);
      tft.print(hasSyncedClock ? clockText : wifiStatusClockLabel());
    }
    return;
  }

  tft.fillRect(18, 54, SCREEN_W - 36, 60, COLOR_BG_DARK);
  tft.fillRect(18, 101, 160, 14, COLOR_BG_DARK);
  if (showClockFlag) {
    uint8_t sz = hasSyncedClock ? ((core.length() > 6) ? 3 : 4) : 2;
    tft.setTextSize(sz); tft.setTextColor(fg, COLOR_BG_DARK); tft.setCursor(20, 62);
    tft.print(hasSyncedClock ? core : clockText);
    if (weekText.length() > 0) {
      tft.setTextSize(1); tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(20, 103); tft.print(weekText);
    }
  }
}

void drawClockOnly() {
  if (!showClockFlag || currentMode != MODE_DASHBOARD) return;
  String clockText = hasSyncedClock ? currentTime : wifiStatusClockLabel();
  if (clockText == lastDrawnTime) return;
  drawClockArea(clockText);
  lastDrawnTime = clockText;
  if (clockText != lastDrawnHeaderTime) {
    drawHeaderIcons(clockText, 22, HEADER_BG);
    lastDrawnHeaderTime = clockText;
  }
}

void drawDashboardBaseFrame() {
  setDisplayRotationSafe(1, false);
  tft.fillScreen(COLOR_BG_DARK);
  tft.setTextWrap(false);
  tft.drawRoundRect(3, 3, SCREEN_W - 6, SCREEN_H - 6, 8, COLOR_LINE_DARK);
  String headerTitle = displayTitle;

  if (currentLayout == "minimal") {
    drawHeaderIcons(currentTime, 22, HEADER_BG);
    if (showStatusFlag) {
      tft.setTextSize(1);
      int titleW = tft.textWidth(headerTitle);
      int totalW = 6 + 7 + titleW;
      int startX = (SCREEN_W - totalW) / 2;
      if (startX < 12) startX = 12;
      tft.fillCircle(startX + 3, 54, 3, COLOR_ACCENT_GRN);
      tft.setTextColor(COLOR_LIGHT_GREY, COLOR_BG_DARK);
      tft.setCursor(startX + 13, 50);
      tft.print(headerTitle);
    }
    return;
  }

  tft.fillCircle(22, 22, 4, COLOR_ACCENT_GRN);
  tft.setTextSize(1); tft.setTextColor(COLOR_LIGHT_GREY, HEADER_BG); tft.setCursor(34, 18); tft.print(headerTitle);
  tft.drawFastHLine(16, 40, SCREEN_W - 32, COLOR_LINE_DARK);

  if (currentLayout == "system") {
    tft.setTextSize(1); tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK);
    if (showClockFlag) { tft.setCursor(20, 50); tft.print("LOCAL TIME"); }
    tft.drawFastHLine(16, 134, SCREEN_W - 32, COLOR_LINE_DARK);
    tft.drawFastHLine(16, 186, SCREEN_W - 32, COLOR_LINE_DARK);
    if (showStatusFlag) { tft.setCursor(20, 168); tft.print("CONNECTION"); }
    if (showKeyCountFlag) {
      tft.setCursor(20, 196); tft.print("INPUTS");
      tft.setTextColor(COLOR_LIGHT_GREY, COLOR_BG_DARK); tft.setCursor(SCREEN_W - 68, 196); tft.print("7 KEYS");
    }
    if (showFooterFlag) { tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(20, 218); tft.print(displayFooter); }
    return;
  }

  if (currentLayout == "weather") {
    tft.setTextSize(1); tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(20, 50); tft.print("WEATHER & FORECAST");
    tft.fillRect(17, 75, 286, 96, COLOR_BG_DARK);
    if (showWeatherTempFlag) {
      tft.fillRoundRect(18, 76, 136, 94, 6, COLOR_PANEL_DARK);
      tft.drawRoundRect(18, 76, 136, 94, 6, COLOR_LINE_DARK);
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_PANEL_DARK); tft.setCursor(28, 86);
      tft.print(weatherUnit == "F" ? "TEMP (F)" : "TEMP (C)");
    }
    if (showWeatherHumidityFlag) {
      tft.fillRoundRect(166, 76, 136, 94, 6, COLOR_PANEL_DARK);
      tft.drawRoundRect(166, 76, 136, 94, 6, COLOR_LINE_DARK);
      tft.setTextColor(COLOR_DIM_TEXT, COLOR_PANEL_DARK); tft.setCursor(176, 86); tft.print("HUMIDITY");
    }
    tft.drawFastHLine(16, 182, SCREEN_W - 32, COLOR_LINE_DARK);
    tft.fillRect(16, 212, 180, 22, COLOR_BG_DARK);
    if (showWeatherFooterFlag) { tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(20, 218); tft.print(displayFooter); }
    return;
  }

  if (showStatusFlag) {
    tft.fillRoundRect(18, 132, 136, 56, 6, COLOR_PANEL_DARK);
    tft.drawRoundRect(18, 132, 136, 56, 6, COLOR_LINE_DARK);
    tft.setTextSize(1); tft.setTextColor(COLOR_DIM_TEXT, COLOR_PANEL_DARK); tft.setCursor(28, 141); tft.print("DEVICE");
    tft.fillCircle(32, 169, 3, COLOR_ACCENT_GRN);
    tft.setTextColor(COLOR_ACCENT_GRN, COLOR_PANEL_DARK); tft.setCursor(42, 165);
    tft.print(webConfigMode ? "WEB LOCK" : "ONLINE");
  }
  if (showKeyCountFlag) {
    tft.fillRoundRect(166, 132, 136, 56, 6, COLOR_PANEL_DARK);
    tft.drawRoundRect(166, 132, 136, 56, 6, COLOR_LINE_DARK);
    tft.setTextColor(COLOR_DIM_TEXT, COLOR_PANEL_DARK); tft.setCursor(176, 141); tft.print("MACRO KEYS");
    tft.setTextColor(COLOR_LIGHT_GREY, COLOR_PANEL_DARK); tft.setCursor(176, 165); tft.print("07 ACTIVE");
  }
  tft.drawFastHLine(16, 202, SCREEN_W - 32, COLOR_LINE_DARK);
  if (showFooterFlag) { tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(20, 218); tft.print(displayFooter); }
  tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(SCREEN_W - 68, 218); tft.print("ESP32-S3");
}

void drawDashboard() {
  currentMode = MODE_DASHBOARD;
  clockOverlayOnly = false;
  setDisplayRotationSafe(1, false);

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

  if (needFullClear) { resetDrawCache(); drawDashboardBaseFrame(); }

  String clockText = hasSyncedClock ? currentTime : wifiStatusClockLabel();
  String weekText  = wifiStatusWeekdayLabel();

  if (needFullClear || wifiUiState != lastRenderedWifiUiState || clockText != lastDrawnHeaderTime) {
    drawHeaderIcons(clockText, 22, HEADER_BG);
    lastDrawnHeaderTime = clockText;
  }
  if (needFullClear || clockText != lastDrawnTime || weekText != lastDrawnWeekday || wifiUiState != lastRenderedWifiUiState) {
    drawClockArea(clockText);
    lastDrawnTime = clockText;
    lastDrawnWeekday = weekText;
  }

  if (currentLayout == "minimal") {
    if (needFullClear || currentDate != lastDrawnDate) {
      tft.fillRect(40, 144, SCREEN_W - 80, 18, COLOR_BG_DARK);
      if (showDateFlag) drawTextCenteredInRect(currentDate, 148, 1, COLOR_DIM_TEXT, COLOR_BG_DARK, 40, SCREEN_W - 80);
      lastDrawnDate = currentDate;
    }
    if (needFullClear || displayFooter != lastDrawnFooter) {
      tft.fillRect(24, 214, SCREEN_W - 48, 18, COLOR_BG_DARK);
      if (showFooterFlag) drawTextCenteredInRect(displayFooter, 218, 1, COLOR_DIM_TEXT, COLOR_BG_DARK, 24, SCREEN_W - 48);
    }
  } else if (currentLayout == "system") {
    if (needFullClear || currentDate != lastDrawnDate) {
      tft.fillRect(18, 142, 284, 20, COLOR_BG_DARK);
      if (showDateFlag) { tft.setTextSize(1); tft.setTextColor(COLOR_LIGHT_GREY, COLOR_BG_DARK); tft.setCursor(20, 148); tft.print(currentDate); }
      lastDrawnDate = currentDate;
    }
    if (needFullClear || wifiUiState != lastRenderedWifiUiState) {
      tft.fillRect(180, 162, 124, 20, COLOR_BG_DARK);
      if (showStatusFlag) {
        drawTextCenteredInRect(
          wifiUiState == WIFI_UI_CONNECTED ? "CONNECTED" : "OFFLINE", 168, 1,
          wifiUiState == WIFI_UI_CONNECTED ? COLOR_ACCENT_GRN : (wifiUiState == WIFI_UI_FAILED ? ST77XX_RED : ST77XX_YELLOW),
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
          tft.setTextSize(3); tft.setTextColor(COLOR_ACCENT_GRN, COLOR_PANEL_DARK); tft.setCursor(24, 118); tft.print(tempDisplay);
          int w = tft.textWidth(tempDisplay);
          drawDegreeUnit(min(24 + w + 4, 126), 118, 2, (weatherUnit == "F") ? 'F' : 'C', COLOR_ACCENT_GRN, COLOR_PANEL_DARK);
        } else {
          tft.setTextSize(3); tft.setTextColor(ST77XX_YELLOW, COLOR_PANEL_DARK); tft.setCursor(28, 118); tft.print("--");
        }
      }
      if (showWeatherHumidityFlag) {
        tft.fillRect(167, 106, 134, 58, COLOR_PANEL_DARK);
        tft.setTextSize(3); tft.setTextColor(hasWeather ? ST77XX_CYAN : ST77XX_YELLOW, COLOR_PANEL_DARK); tft.setCursor(176, 118);
        tft.print(hasWeather ? (weatherHumidity + "%") : "--");
      }
      lastDrawnWeatherCards = cardKey;
      lastDrawnWeatherUnit = weatherUnit;
    }
    drawWeatherLine();
    tft.fillRect(140, 214, 164, 18, COLOR_BG_DARK);
    if (showWeatherDateFlag) { tft.setTextSize(1); tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(SCREEN_W - 126, 218); tft.print(currentDate); }
    lastDrawnDate = currentDate;
  } else {
    if (needFullClear || currentDate != lastDrawnDate) {
      tft.fillRect(18, 115, 284, 15, COLOR_BG_DARK);
      if (showDateFlag) {
        drawCalendarIcon(20, 117, COLOR_DIM_TEXT);
        tft.setTextSize(1); tft.setTextColor(COLOR_DIM_TEXT, COLOR_BG_DARK); tft.setCursor(36, 119); tft.print(currentDate);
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

void patchClockOverlay() { drawClockOnly(); }

void updateClock(String timeValue, String dateValue, String weekdayValue) {
  String normTime = normalizeTimeForDisplay(timeValue, showSecondsFlag);
  if (!hasSyncedClock) normTime = wifiStatusClockLabel();

  bool onlyTimeChanged =
    !dashboardFrameDirty && currentMode == MODE_DASHBOARD &&
    currentLayout == lastRenderedLayout && webConfigMode == lastRenderedWebCfg &&
    wifiUiState == lastRenderedWifiUiState && dateValue == currentDate &&
    weekdayValue == currentWeekday && lastDrawnTime.length() > 0;

  currentTime = normTime; currentDate = dateValue; currentWeekday = weekdayValue;
  if (currentMode != MODE_DASHBOARD) return;
  clockOverlayOnly = false;
  if (onlyTimeChanged) { drawClockOnly(); return; }
  drawDashboard();
}

// =====================================
// JPEGDEC: CYD-STYLE BIG-ENDIAN + HYBRID PING-PONG DMA
//   - mjpegUseDma = true : giu startWrite() xuyen suot frame,
//     chong CPU decode + SD read voi SPI2 DMA (khong waitDMA o cuoi frame)
//   - mjpegUseDma = false: pushImage dong bo truc tiep y het draw16bitBeRGBBitmap cua CYD
// =====================================
static inline void flushJpegStrip() {
  if (curStripY < 0 || curStripH <= 0) return;
  uint32_t s = micros();
  tft.waitDMA();
  tft.pushImageDMA(jpegImgXOff, curStripY, jpegImgW, curStripH, (lgfx::swap565_t*)stripBuf[stripIdx]);
  stripIdx ^= 1;
  curStripY = -1;
  curStripH = 0;
  jpegFrameShowUs += (micros() - s);
}

static int jpegDrawCallback(JPEGDRAW* pDraw) {
  if (!pDraw || !pDraw->pPixels) return 0;

  // Che do sync y het CYD: ve thang vao TFT, khong copy qua stripBuf
  if (!mjpegUseDma) {
    if (pDraw->y < 0 || pDraw->y >= curScrH || pDraw->x >= curScrW) return 1;
    uint32_t s = micros();
    tft.pushImage(pDraw->x, pDraw->y, pDraw->iWidth, pDraw->iHeight, (lgfx::swap565_t*)pDraw->pPixels);
    jpegFrameShowUs += (micros() - s);
    return 1;
  }

  if (!stripBuf[0] || !stripBuf[1]) return 0;
  int x = pDraw->x;
  int y = pDraw->y;
  int w = pDraw->iWidth;
  int h = pDraw->iHeight;

  if (y < 0 || y >= curScrH || x >= curScrW) return 1;
  if (x < jpegImgXOff) {
    int skip = jpegImgXOff - x;
    if (skip >= w) return 1;
    w -= skip;
    x = jpegImgXOff;
  }
  int localX = x - jpegImgXOff;
  if (localX >= jpegImgW) return 1;
  if (localX + w > jpegImgW) w = jpegImgW - localX;
  if (y + h > curScrH) h = curScrH - y;
  if (h > STRIP_H) h = STRIP_H;
  if (w <= 0 || h <= 0) return 1;

  // Fast path: nguyen 1 dai ngang -> 1 lan memcpy + ban DMA ngay
  if (localX == 0 && w == jpegImgW && pDraw->iWidth == jpegImgW && x == pDraw->x) {
    flushJpegStrip();
    memcpy(stripBuf[stripIdx], pDraw->pPixels, (size_t)w * (size_t)h * sizeof(uint16_t));
    curStripY = y;
    curStripH = h;
    flushJpegStrip();
    return 1;
  }

  // Coalesce path: gop nhieu khoi cung toa do y thanh 1 dai ngang roi moi ban DMA
  if (y != curStripY) {
    flushJpegStrip();
    curStripY = y;
    curStripH = h;
  } else if (h > curStripH) {
    curStripH = h;
  }

  uint16_t* dst = stripBuf[stripIdx];
  uint16_t* src = pDraw->pPixels + (x - pDraw->x);
  for (int row = 0; row < h; row++) {
    memcpy(
      &dst[(size_t)row * jpegImgW + localX],
      &src[(size_t)row * pDraw->iWidth],
      (size_t)w * sizeof(uint16_t)
    );
  }
  return 1;
}

bool decodeAndDrawJpeg(uint8_t* jpgBuf, size_t jpgLen, bool autoOrient = false, bool clearBg = false, bool keepSpiOpen = false) {
  if (!jpgBuf || jpgLen == 0 || mediaFrameBusy) {
    DeckSerial.printf("ERROR:JPEG_PRECHECK buf=%d len=%u busy=%d\n",
                  jpgBuf != nullptr ? 1 : 0, (unsigned)jpgLen, mediaFrameBusy ? 1 : 0);
    return false;
  }
  if (mjpegUseDma && (!stripBuf[0] || !stripBuf[1])) {
    DeckSerial.println("ERROR:JPEG_NO_STRIP_BUF");
    return false;
  }
  mediaFrameBusy = true;
  jpegFrameShowUs = 0;

  if (!jpeg.openRAM(jpgBuf, (int)jpgLen, jpegDrawCallback)) {
    DeckSerial.printf("ERROR:JPEG_OPEN_RAM len=%u head=%02X %02X\n",
                  (unsigned)jpgLen, jpgBuf[0], jpgLen > 1 ? jpgBuf[1] : 0);
    mediaFrameBusy = false;
    return false;
  }
  jpeg.setPixelType(RGB565_BIG_ENDIAN);
  jpeg.setMaxOutputSize(16);

  int imgW = jpeg.getWidth();
  int imgH = jpeg.getHeight();
  if (imgW <= 0 || imgH <= 0) {
    DeckSerial.printf("ERROR:JPEG_BAD_SIZE w=%d h=%d\n", imgW, imgH);
    jpeg.close();
    mediaFrameBusy = false;
    return false;
  }

  // Tu dong chon chieu quet doc rotation(0) cho anh/video doc (giong CYD)
  bool didClear = false;
  if (autoOrient) {
    uint8_t targetRot = (imgH > imgW) ? 0 : 1;
    if (tft.getRotation() != targetRot) {
      mjpegEndSpiIfOpen();
      tft.setRotation(targetRot);
      tft.fillScreen(ST77XX_BLACK);
      didClear = true;
    }
  }

  if (clearBg && !didClear) {
    mjpegEndSpiIfOpen();
    tft.fillScreen(ST77XX_BLACK);
  }

  curScrW = tft.width();
  curScrH = tft.height();

  // Tu dong scale bang JPEGDEC neu anh lon hon man hinh (giong CYD)
  int div = 1;
  while ((imgW / div > curScrW || imgH / div > curScrH) && div < 8) {
    div *= 2;
  }
  int scaleOpt = 0;
  if (div == 2) scaleOpt = JPEG_SCALE_HALF;
  else if (div == 4) scaleOpt = JPEG_SCALE_QUARTER;
  else if (div == 8) scaleOpt = JPEG_SCALE_EIGHTH;

  int drawW = imgW / div;
  int drawH = imgH / div;

  jpegImgW = (drawW > 0 && drawW <= curScrW) ? drawW : curScrW;
  jpegImgXOff = (drawW < curScrW) ? (curScrW - drawW) / 2 : 0;
  int yOff = (drawH < curScrH) ? (curScrH - drawH) / 2 : 0;

  mjpegLastW = imgW;
  mjpegLastH = imgH;
  mjpegLastScale = div;

  curStripY = -1;
  curStripH = 0;

  if (!mjpegSwapSaved) {
    mjpegPrevSwapBytes = tft.getSwapBytes();
    tft.setSwapBytes(false); // JPEG dung RGB565_BIG_ENDIAN + lgfx::swap565_t*
    mjpegSwapSaved = true;
  }

  if (!mjpegSpiLocked) {
    tft.startWrite();
    mjpegSpiLocked = true;
  }

  bool ok = (jpeg.decode(jpegImgXOff, yOff, scaleOpt) == 1);
  if (mjpegUseDma) {
    flushJpegStrip(); // Dai cuoi cung chay nen DMA neu keepSpiOpen = true
  }
  jpeg.close();

  if (!keepSpiOpen) {
    mjpegEndSpiIfOpen();
    mjpegRestoreSwapIfSaved();
  }

  mediaFrameBusy = false;
  return ok;
}

// =====================================
// SINGLE-THREADED FAST MJPEG FRAME READER (memchr + memcpy)
// =====================================
static bool mjpegRefillIo() {
  if (!mediaFile) return false;
  int n = mediaFile.read(mjpegIoBuf, MJPEG_IO_BUF_SIZE);
  if (n <= 0) {
    mjpegIoPos = 0;
    mjpegIoLen = 0;
    return false;
  }
  mjpegIoPos = 0;
  mjpegIoLen = (size_t)n;
  return true;
}

static bool mjpegRewindFile() {
  mjpegIoPos = 0;
  mjpegIoLen = 0;
  if (mediaFile && mediaFile.seek(0)) {
    return true;
  }
  if (mediaFile) mediaFile.close();
  mediaFile = SD.open(activeMediaPath.c_str(), FILE_READ);
  return (mediaFile && !mediaFile.isDirectory());
}

static bool readNextMjpegFrame(size_t& outLen) {
  outLen = 0;

  bool sawFF = false;
  bool foundSoi = false;
  while (!foundSoi) {
    if (mjpegIoPos >= mjpegIoLen) {
      if (!mjpegRefillIo()) return false;
    }
    if (sawFF) {
      uint8_t b = mjpegIoBuf[mjpegIoPos++];
      if (b == 0xD8) {
        foundSoi = true;
        break;
      }
      sawFF = (b == 0xFF);
      continue;
    }
    uint8_t* ptr = mjpegIoBuf + mjpegIoPos;
    size_t avail = mjpegIoLen - mjpegIoPos;
    uint8_t* ff = (uint8_t*)memchr(ptr, 0xFF, avail);
    if (!ff) {
      mjpegIoPos = mjpegIoLen;
    } else {
      mjpegIoPos += (size_t)(ff - ptr) + 1;
      sawFF = true;
    }
  }

  if (mjpegBufCap < 2) return false;
  mjpegBuf[0] = 0xFF;
  mjpegBuf[1] = 0xD8;
  size_t len = 2;
  bool overflow = false;
  sawFF = false;

  while (true) {
    if (mjpegIoPos >= mjpegIoLen) {
      if (!mjpegRefillIo()) return false;
    }

    if (sawFF) {
      uint8_t b = mjpegIoBuf[mjpegIoPos++];
      if (!overflow && len < mjpegBufCap) {
        mjpegBuf[len++] = b;
      } else {
        overflow = true;
      }
      if (b == 0xD9) {
        outLen = (overflow || len <= 4) ? 0 : len;
        return true;
      }
      sawFF = (b == 0xFF);
      continue;
    }

    uint8_t* ptr = mjpegIoBuf + mjpegIoPos;
    size_t avail = mjpegIoLen - mjpegIoPos;
    uint8_t* ff = (uint8_t*)memchr(ptr, 0xFF, avail);
    size_t copyLen = ff ? (size_t)(ff - ptr) + 1 : avail;
    if (!overflow && len + copyLen <= mjpegBufCap) {
      memcpy(mjpegBuf + len, ptr, copyLen);
      len += copyLen;
    } else {
      overflow = true;
    }
    mjpegIoPos += copyLen;
    if (ff) sawFF = true;
  }
}

// =====================================
// RAW RGB565 SD PLAYBACK (.565 / .anim565 - HO TRO CA 320x240 & 240x320)
// =====================================
bool drawRaw565FrameFromFile(File& f, int frameW, int frameH) {
  size_t frameBytes = (size_t)frameW * (size_t)frameH * 2;
  if (fullFrameBuf && frameBytes <= RAW_FRAME_BYTES) {
    uint8_t* dst = (uint8_t*)fullFrameBuf;
    size_t remaining = frameBytes;
    while (remaining > 0) {
      size_t chunk = min(remaining, (size_t)16384);
      if (f.read(dst, chunk) != chunk) return false;
      dst += chunk;
      remaining -= chunk;
    }
    tft.startWrite();
    tft.waitDMA();
    tft.pushImage(0, 0, frameW, frameH, fullFrameBuf);
    tft.waitDMA();
    tft.endWrite();
    return true;
  }

  if (!bandBuffer || frameW > SCREEN_W) return false;
  for (int y = 0; y < frameH; y += BAND_HEIGHT) {
    int rows = min(BAND_HEIGHT, frameH - y);
    size_t bytes = (size_t)frameW * rows * 2;
    if (f.read((uint8_t*)bandBuffer, bytes) != bytes) return false;
    fastBlitBand(0, y, frameW, rows, bandBuffer);
  }
  return true;
}

bool playRaw565FromSd(const char* path, bool persistBootState = true) {
  if (!sdReady || (!fullFrameBuf && !bandBuffer)) return false;
  stopMediaPlayback(false);

  File f = SD.open(path, FILE_READ);
  if (!f) return false;
  if (f.size() != RAW_FRAME_BYTES) {
    f.close();
    return false;
  }

  setDisplayRotationSafe(1, false);
  currentMode = MODE_MEDIA;
  activeMediaType = MEDIA_RAW_565;
  activeMediaPath = String(path);
  clockOverlayOnly = false;
  resetDrawCache();

  mediaFrameBusy = true;
  bool ok = drawRaw565FrameFromFile(f, SCREEN_W, SCREEN_H);
  mediaFrameBusy = false;
  f.close();

  if (ok && persistBootState) {
    saveBootStateToSd("media", "rgb565", activeMediaPath, 0);
  }
  return ok;
}

bool startAnim565FromSd(const char* path, uint16_t overrideFps = 0, bool persistBootState = true) {
  if (!sdReady || (!fullFrameBuf && !bandBuffer)) return false;
  stopMediaPlayback(false);

  File f = SD.open(path, FILE_READ);
  if (!f) return false;

  RawAnimHeader hdr;
  if (f.read((uint8_t*)&hdr, sizeof(hdr)) != sizeof(hdr)) {
    f.close();
    return false;
  }

  bool isLandscape = (hdr.width == SCREEN_W && hdr.height == SCREEN_H);
  bool isPortrait  = (hdr.width == SCREEN_H && hdr.height == SCREEN_W);
  if (memcmp(hdr.magic, "RGB5", 4) != 0 || (!isLandscape && !isPortrait) || hdr.frames == 0) {
    f.close();
    return false;
  }

  uint16_t fps = (overrideFps > 0 && overrideFps <= 60)
    ? overrideFps
    : ((hdr.fps > 0 && hdr.fps <= 60) ? hdr.fps : 30);

  setDisplayRotationSafe(isPortrait ? 0 : 1, true);

  mediaFile = f;
  activeMediaType = MEDIA_ANIM_565;
  activeMediaPath = String(path);
  currentMode = MODE_MEDIA;
  clockOverlayOnly = false;
  animWidth = hdr.width;
  animHeight = hdr.height;
  animTotalFrames = hdr.frames;
  animCurrentFrame = 0;
  animDataOffset = sizeof(hdr);
  mediaFrameIntervalUs = (fps >= 60) ? 0 : (1000000UL / max<uint16_t>(1, fps));
  lastMediaFrameUs = 0;
  resetDrawCache();

  mediaFrameBusy = true;
  bool ok = drawRaw565FrameFromFile(mediaFile, animWidth, animHeight);
  mediaFrameBusy = false;
  if (!ok) {
    stopMediaPlayback(false);
    return false;
  }
  animCurrentFrame = 1;
  lastMediaFrameUs = micros();

  if (persistBootState) {
    saveBootStateToSd("media", "anim565", activeMediaPath, fps);
  }
  return true;
}

void stopMediaPlayback(bool redrawDash) {
  mjpegEndSpiIfOpen();
  mjpegRestoreSwapIfSaved();

  while (mediaFrameBusy) {
    delay(1);
  }

  if (mediaFile) {
    mediaFile.close();
  }

  activeMediaType = MEDIA_NONE;
  activeMediaPath = "";
  animTotalFrames = 0;
  animCurrentFrame = 0;
  mjpegFirstFrame = true;
  mjpegHadValidFrame = false;
  mjpegOverflowStreak = 0;
  mjpegIoPos = 0;
  mjpegIoLen = 0;

  if (redrawDash) {
    releaseMjpegResources();
    setDisplayRotationSafe(1, false);
    currentMode = MODE_DASHBOARD;
    clockOverlayOnly = false;
    dashboardFrameDirty = true;
    resetDrawCache();
    saveBootStateToSd(currentLayout == "weather" ? "weather" : "time", "none", "", 0);
    drawDashboard();
  }
}

bool playJpegFromSd(const char* path) {
  if (!sdReady) return false;
  stopMediaPlayback(false);

  File f = SD.open(path, FILE_READ);
  if (!f || f.isDirectory()) {
    if (f) f.close();
    return false;
  }

  size_t sz = f.size();
  if (sz == 0 || sz > (1024UL * 1024UL)) {
    f.close();
    return false;
  }

  uint8_t* jpgBuf = nullptr;
  bool tempAlloc = false;
  if (ensureMjpegResources() && sz <= mjpegBufCap) {
    jpgBuf = mjpegBuf;
  } else {
    jpgBuf = allocAligned(sz, true);
    tempAlloc = (jpgBuf != nullptr);
  }

  if (!jpgBuf) {
    f.close();
    return false;
  }

  size_t rd = f.read(jpgBuf, sz);
  f.close();
  if (rd != sz) {
    if (tempAlloc) heap_caps_free(jpgBuf);
    return false;
  }

  currentMode = MODE_MEDIA;
  activeMediaType = MEDIA_IMAGE_JPG;
  activeMediaPath = String(path);
  clockOverlayOnly = false;
  resetDrawCache();

  bool ok = decodeAndDrawJpeg(jpgBuf, sz, true /* autoOrient */, true /* clearBg */, false /* keepSpiOpen */);
  if (tempAlloc) heap_caps_free(jpgBuf);

  if (!ok) {
    setDisplayRotationSafe(1, false);
    tft.fillScreen(ST77XX_BLACK);
    tft.setTextSize(1); tft.setTextColor(ST77XX_RED, ST77XX_BLACK);
    tft.setCursor(16, 110);
    tft.print("JPG DECODE FAIL");
  }
  return ok;
}

bool startMjpegFromSd(const char* path, uint16_t fps, bool persistBootState) {
  if (!sdReady || !path || path[0] == '\0') return false;
  stopMediaPlayback(false);

  if (mjpegUseDma && (!stripBuf[0] || !stripBuf[1])) {
    DeckSerial.println("ERROR:MJPEG_NO_STRIP_BUF");
    return false;
  }

  if (!ensureMjpegResources()) {
    DeckSerial.println("ERROR:MJPEG_NO_RAM");
    return false;
  }

  String normalized = String(path);
  normalized.trim();
  if (!normalized.startsWith("/")) normalized = "/" + normalized;

  mediaFile = SD.open(normalized.c_str(), FILE_READ);
  if (!mediaFile || mediaFile.isDirectory()) {
    DeckSerial.printf("ERROR: Failed to open %s (valid=%d, dir=%d)\n",
                  normalized.c_str(), (bool)mediaFile, mediaFile ? (mediaFile.isDirectory() ? 1 : 0) : 0);
    if (mediaFile) mediaFile.close();
    return false;
  }

  size_t fSize = mediaFile.size();
  if (fSize == 0) {
    DeckSerial.printf("ERROR: Empty MJPEG file %s\n", normalized.c_str());
    mediaFile.close();
    return false;
  }

  uint16_t effectiveFps = mjpegForceFreeRun ? 0 : ((fps > 0 && fps <= 60) ? fps : 15);
  mediaFrameIntervalUs = (effectiveFps == 0 || effectiveFps >= 60) ? 0 : (1000000UL / effectiveFps);
  lastMediaFrameUs = 0;

  mjpegIoPos = 0;
  mjpegIoLen = 0;
  mjpegFirstFrame = true;
  mjpegHadValidFrame = false;
  mjpegOverflowStreak = 0;

  mjpegWinStartMs = millis();
  mjpegWinFrames = 0;
  mjpegDropCount = 0;
  mjpegReadUs = 0;
  mjpegDecUs = 0;
  mjpegShowUs = 0;
  mjpegBytesSum = 0;
  mjpegLastW = 0;
  mjpegLastH = 0;
  mjpegLastScale = 1;

  activeMediaType = MEDIA_VIDEO_MJPEG;
  activeMediaPath = normalized;
  currentMode = MODE_MEDIA;
  clockOverlayOnly = false;
  resetDrawCache();

  DeckSerial.printf("MJPEG_START|%s|SIZE=%lu|BUF=%uKB(%s)|DMA=%d|FPS_CAP=%u|MODE=%s\n",
                normalized.c_str(), (unsigned long)fSize,
                (unsigned)(mjpegBufCap / 1024),
                mjpegBufInPsram ? "PSRAM" : "SRAM",
                mjpegUseDma ? 1 : 0,
                (unsigned)effectiveFps,
                mediaFrameIntervalUs == 0 ? "FREE" : "PACED");

  if (persistBootState) {
    saveBootStateToSd("media", "mjpeg", activeMediaPath, effectiveFps);
  }
  return true;
}

void pollMediaPlayback() {
  if (currentMode != MODE_MEDIA) return;

  if (activeMediaType == MEDIA_VIDEO_MJPEG) {
    if (mediaFrameBusy || !mediaFile) return;

    uint32_t nowUs = micros();
    if (mediaFrameIntervalUs > 0 && !mjpegFirstFrame && (uint32_t)(nowUs - lastMediaFrameUs) < mediaFrameIntervalUs) {
      return;
    }
    lastMediaFrameUs = nowUs;

    uint32_t tRead0 = micros();
    size_t jpgLen = 0;
    bool gotFrame = readNextMjpegFrame(jpgLen);
    if (!gotFrame) {
      if (!mjpegHadValidFrame) {
        DeckSerial.printf("ERROR: No complete JPEG frame read from %s (position=%lu, size=%lu)\n",
                      activeMediaPath.c_str(),
                      (unsigned long)mediaFile.position(),
                      (unsigned long)mediaFile.size());
        stopMediaPlayback(false);
        return;
      }
      if (!mjpegRewindFile()) {
        DeckSerial.printf("ERROR: Rewind failed for %s\n", activeMediaPath.c_str());
        stopMediaPlayback(false);
        return;
      }
      gotFrame = readNextMjpegFrame(jpgLen);
      if (!gotFrame) {
        DeckSerial.printf("ERROR: MJPEG read failed after rewind for %s\n", activeMediaPath.c_str());
        stopMediaPlayback(false);
        return;
      }
    }
    uint32_t readUs = micros() - tRead0;

    if (jpgLen == 0) {
      mjpegReadUs += readUs;
      mjpegDropCount++;
      mjpegOverflowStreak++;
      if (mjpegOverflowStreak >= 30 && !mjpegHadValidFrame) {
        DeckSerial.printf("ERROR: MJPEG frames exceed buffer (%u B) for %s\n",
                      (unsigned)mjpegBufCap, activeMediaPath.c_str());
        stopMediaPlayback(false);
      }
      return;
    }
    mjpegOverflowStreak = 0;

    uint32_t tDec0 = micros();
    bool clearNow = mjpegFirstFrame;
    bool ok = decodeAndDrawJpeg(mjpegBuf, jpgLen, mjpegFirstFrame, clearNow, true /* keepSpiOpen */);
    uint32_t decTotalUs = micros() - tDec0;
    if (ok) {
      mjpegFirstFrame = false;
    }

    uint32_t pureDecUs = (decTotalUs > jpegFrameShowUs) ? (decTotalUs - jpegFrameShowUs) : 0;
    mjpegReadUs += readUs;
    mjpegDecUs += pureDecUs;
    mjpegShowUs += jpegFrameShowUs;
    mjpegBytesSum += jpgLen;

    if (ok) {
      mjpegWinFrames++;
      mjpegHadValidFrame = true;
    } else {
      mjpegDropCount++;
    }

    uint32_t elapsedMs = millis() - mjpegWinStartMs;
    if (elapsedMs >= 2000) {
      float fps = (1000.0f * mjpegWinFrames) / (float)elapsedMs;
      float denom = (mjpegWinFrames > 0) ? (float)mjpegWinFrames : 1.0f;
      float totalUs = (float)(mjpegReadUs + mjpegDecUs + mjpegShowUs);
      float readMs = (mjpegReadUs / denom) / 1000.0f;
      float decMs  = (mjpegDecUs / denom) / 1000.0f;
      float showMs = (mjpegShowUs / denom) / 1000.0f;
      float avgKb  = (mjpegBytesSum / denom) / 1024.0f;
      int readPct  = (totalUs > 0.0f) ? (int)(100.0f * mjpegReadUs / totalUs + 0.5f) : 0;
      int decPct   = (totalUs > 0.0f) ? (int)(100.0f * mjpegDecUs / totalUs + 0.5f) : 0;
      int showPct  = (totalUs > 0.0f) ? (int)(100.0f * mjpegShowUs / totalUs + 0.5f) : 0;

      DeckSerial.printf(
        "MJPEG_STATS|FPS=%.1f|FRAMES=%u|DROP=%u|READ=%.1fms(%d%%)|DEC=%.1fms(%d%%)|SHOW=%.1fms(%d%%)|AVG=%.1fKB|%dx%d|SCALE=%d|ROT=%u|DMA=%d|BUF=%uKB(%s)|MODE=%s\n",
        fps, (unsigned)mjpegWinFrames, (unsigned)mjpegDropCount,
        readMs, readPct, decMs, decPct, showMs, showPct,
        avgKb, mjpegLastW, mjpegLastH, mjpegLastScale,
        (unsigned)tft.getRotation(),
        mjpegUseDma ? 1 : 0,
        (unsigned)(mjpegBufCap / 1024),
        mjpegBufInPsram ? "PSRAM" : "SRAM",
        mediaFrameIntervalUs == 0 ? "FREE" : "PACED"
      );

      mjpegWinStartMs = millis();
      mjpegWinFrames = 0;
      mjpegDropCount = 0;
      mjpegReadUs = 0;
      mjpegDecUs = 0;
      mjpegShowUs = 0;
      mjpegBytesSum = 0;
    }
    return;
  }

  if (activeMediaType == MEDIA_ANIM_565 && mediaFile) {
    if (mediaFrameBusy) return;
    uint32_t nowUs = micros();
    if (mediaFrameIntervalUs > 0 && (nowUs - lastMediaFrameUs < mediaFrameIntervalUs)) return;

    if (animCurrentFrame >= animTotalFrames) {
      mediaFile.seek(animDataOffset);
      animCurrentFrame = 0;
    }
    mediaFrameBusy = true;
    bool ok = drawRaw565FrameFromFile(mediaFile, animWidth, animHeight);
    mediaFrameBusy = false;
    if (ok) {
      animCurrentFrame++;
      lastMediaFrameUs = micros();
    } else {
      mediaFile.seek(animDataOffset);
      animCurrentFrame = 0;
    }
  }
}

void restoreBootStateFromSd() {
  if (!sdReady) {
    drawDashboard();
    return;
  }

  File f = SD.open(SD_BOOT_STATE_PATH, FILE_READ);
  if (!f) {
    drawDashboard();
    return;
  }
  String json = f.readString();
  f.close();

  String mode = extractJsonString(json, "mode", "time");
  String layout = extractJsonString(json, "layout", currentLayout);
  String rawType = extractJsonString(json, "raw_type", "none");
  String rawPath = extractJsonString(json, "raw_path", "");
  int fps = extractJsonInt(json, "fps", 0);

  if (layout.length() > 0) currentLayout = layout;

  if (mode == "media" && rawPath.length() > 0) {
    bool ok = false;
    if (rawType == "anim565") ok = startAnim565FromSd(rawPath.c_str(), (uint16_t)max(1, fps), false);
    else if (rawType == "mjpeg") ok = startMjpegFromSd(rawPath.c_str(), (uint16_t)max(0, fps), false);
    else ok = playRaw565FromSd(rawPath.c_str(), false);

    if (ok) {
      DeckSerial.printf("BOOT_MEDIA_OK:%s|%s\n", rawType.c_str(), rawPath.c_str());
      return;
    }
  }

  if (mode == "weather") currentLayout = "weather";
  else if (mode == "time" && currentLayout == "weather") currentLayout = "dashboard";

  dashboardFrameDirty = true;
  resetDrawCache();
  drawDashboard();
}

bool downloadMediaToSd(const char* url, const char* sdPath) {
  if (WiFi.status() != WL_CONNECTED || !sdReady) return false;
  stopMediaPlayback(false);
  releaseMjpegResources();

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  if (!http.begin(client, url)) return false;
  http.setTimeout(15000);
  int code = http.GET();
  if (code != HTTP_CODE_OK) { http.end(); return false; }

  ensureParentDirsOnSd(String(sdPath));
  if (SD.exists(sdPath)) SD.remove(sdPath);
  File f = SD.open(sdPath, FILE_WRITE);
  if (!f) { http.end(); return false; }

  WiFiClient* stream = http.getStreamPtr();
  uint8_t* ioBuf = allocInternalNoDma(4096);
  if (!ioBuf) { f.close(); http.end(); return false; }

  int total = http.getSize();
  int remaining = total;
  uint32_t lastRx = millis();

  while (http.connected() && (remaining > 0 || total < 0)) {
    size_t avail = stream->available();
    if (avail > 0) {
      size_t n = stream->readBytes(ioBuf, min(avail, (size_t)4096));
      f.write(ioBuf, n);
      if (remaining > 0) remaining -= (int)n;
      lastRx = millis();
    } else if (millis() - lastRx > 10000) {
      break;
    }
    yield();
  }

  f.flush();
  f.close();
  heap_caps_free(ioBuf);
  http.end();
  return true;
}

bool receiveExactBytes(uint8_t* destination, size_t length, uint32_t timeoutMs = 15000, size_t* outReceived = nullptr) {
  size_t received = 0;
  uint32_t lastReceiveTime = millis();
  while (received < length) {
    int avail = DeckSerial.available();
    if (avail > 0) {
      size_t wanted = min((size_t)avail, length - received);
      size_t count = DeckSerial.read(destination + received, wanted);
      if (count > 0) {
        received += count;
        lastReceiveTime = millis();
      }
    } else {
      if (millis() - lastReceiveTime > timeoutMs) {
        if (outReceived) *outReceived = received;
        return false;
      }
      delay(0);
    }
  }
  if (outReceived) *outReceived = received;
  return true;
}

bool discardExactBytes(size_t length, uint32_t timeoutMs = 5000) {
  uint8_t scratch[1024];
  size_t discarded = 0;
  uint32_t lastReceiveTime = millis();
  while (discarded < length) {
    int avail = DeckSerial.available();
    if (avail > 0) {
      size_t wanted = min((size_t)avail, min(sizeof(scratch), length - discarded));
      size_t count = DeckSerial.read(scratch, wanted);
      if (count > 0) {
        discarded += count;
        lastReceiveTime = millis();
      }
    } else {
      if (millis() - lastReceiveTime > timeoutMs) return false;
      delay(0);
    }
  }
  return true;
}

void receiveFrame(size_t length) {
  lastWebActivityMs = millis();
  if (length != FRAME_SIZE || (!fullFrameBuf && !bandBuffer)) {
    DeckSerial.println("ERROR:INVALID_FRAME_SIZE");
    return;
  }

  if (activeMediaType != MEDIA_RAW_STREAM) {
    stopMediaPlayback(false);
    currentMode = MODE_MEDIA;
    activeMediaType = MEDIA_RAW_STREAM;
    clockOverlayOnly = false;
    resetDrawCache();
  }
  setDisplayRotationSafe(1, false);

  mediaFrameBusy = true;
  if (fullFrameBuf) {
    if (!receiveExactBytes((uint8_t*)fullFrameBuf, FRAME_SIZE, 15000)) {
      mediaFrameBusy = false;
      DeckSerial.println("ERROR:INCOMPLETE_FRAME");
      return;
    }
    tft.startWrite();
    tft.waitDMA();
    tft.pushImage(0, 0, SCREEN_W, SCREEN_H, fullFrameBuf);
    tft.waitDMA();
    tft.endWrite();
  } else {
    for (int y = 0; y < SCREEN_H; y += BAND_HEIGHT) {
      int rows = min(BAND_HEIGHT, SCREEN_H - y);
      if (!receiveExactBytes((uint8_t*)bandBuffer, (size_t)SCREEN_W * rows * 2, 15000)) {
        mediaFrameBusy = false;
        DeckSerial.println("ERROR:INCOMPLETE_FRAME");
        return;
      }
      fastBlitBand(0, y, SCREEN_W, rows, bandBuffer);
    }
  }
  mediaFrameBusy = false;
  DeckSerial.println("FRAME_OK");
}

void receiveJpegFrame(size_t length) {
  lastWebActivityMs = millis();
  if (!ensureMjpegResources()) {
    discardExactBytes(length, 5000);
    DeckSerial.println("ERROR:JPG_NO_MEMORY");
    return;
  }

  if (length == 0 || length > mjpegBufCap) {
    discardExactBytes(length, 5000);
    DeckSerial.println("ERROR:JPG_SIZE");
    return;
  }

  if (activeMediaType != MEDIA_RAW_STREAM) {
    stopMediaPlayback(false);
    currentMode = MODE_MEDIA;
    activeMediaType = MEDIA_RAW_STREAM;
    clockOverlayOnly = false;
    resetDrawCache();
  } else {
    currentMode = MODE_MEDIA;
  }
  setDisplayRotationSafe(1, false);

  if (!receiveExactBytes(mjpegBuf, length, 8000)) {
    DeckSerial.println("ERROR:JPG_RX_TIMEOUT");
    return;
  }

  if (!decodeAndDrawJpeg(mjpegBuf, length, false, false, false /* keepSpiOpen */)) {
    DeckSerial.println("ERROR:JPG_DECODE");
    return;
  }
  DeckSerial.println("JPG_OK");
}

#include "keymap.h"

void processCommand(char* command) {
  // Explicit end-to-end test: this sends a real HID keystroke and Consumer Control report.
  if (strcmp(command, "USB_STATUS") == 0) {
    DeckSerial.printf("USB_STATUS|OTG_STARTED=%d|CDC_CONNECTED=%d|HID_READY=%d\n",
                      usbDeviceStarted ? 1 : 0, usbCdcConnected ? 1 : 0, HID.ready() ? 1 : 0);
    return;
  }
  if (strcmp(command, "USB_TEST") == 0) {
    if (!HID.ready()) {
      DeckSerial.println("ERROR:USB_HID_NOT_READY");
      return;
    }
    size_t keySent = Keyboard.write((uint8_t)'a');
    delay(60);
    Consumer.press(CONSUMER_CONTROL_VOLUME_INCREMENT);
    delay(60);
    Consumer.release();
    DeckSerial.printf("USB_TEST_OK|KEY_BYTES=%u|HID_READY=%d\n",
                      (unsigned)keySent, HID.ready() ? 1 : 0);
    return;
  }
  if (kmCommand(command)) return;
  if (strcmp(command, "HELLO") == 0) {
    DeckSerial.println("DEVICE|ESP32S3|ESP32S3_ST7789_7KEY|3.3.0|ST7789|320|240|7");
    return;
  }
  if (strcmp(command, "PING") == 0) { lastWebActivityMs = millis(); DeckSerial.println("PONG"); return; }
  if (strcmp(command, "SD_DIAG") == 0) {
    lastWebActivityMs = millis();
    stopMediaPlayback(false);
    runSdDiagnostics(true);
    return;
  }
  if (strncmp(command, "MJPEG_CFG|", 10) == 0) {
    lastWebActivityMs = millis();
    char* p = command + 10;
    char* sep = strchr(p, '|');
    bool nextDma = (atoi(p) != 0);
    bool nextFree = sep ? (atoi(sep + 1) != 0) : mjpegForceFreeRun;
    if (nextDma != mjpegUseDma) {
      mjpegEndSpiIfOpen();
      mjpegUseDma = nextDma;
    }
    mjpegForceFreeRun = nextFree;
    if (mjpegForceFreeRun && activeMediaType == MEDIA_VIDEO_MJPEG) {
      mediaFrameIntervalUs = 0;
    }
    DeckSerial.printf("MJPEG_CFG_OK|DMA=%d|FORCE_FREE=%d\n", mjpegUseDma ? 1 : 0, mjpegForceFreeRun ? 1 : 0);
    return;
  }
  if (strncmp(command, "CFG_MODE|", 9) == 0) { setWebConfigMode(atoi(command + 9) != 0); return; }
  if (strcmp(command, "CLEAR_WIFI") == 0) { clearWifiPrefs(); DeckSerial.println("CLEAR_WIFI_OK"); return; }
  if (strncmp(command, "WIFI|", 5) == 0) {
    char* sep = strchr(command + 5, '|');
    if (!sep) { DeckSerial.println("ERROR:INVALID_WIFI"); return; }
    *sep = '\0';
    String ssid(command + 5), pass(sep + 1);
    ssid.trim(); pass.trim();
    if (ssid.length() == 0) { DeckSerial.println("ERROR:INVALID_WIFI"); return; }
    saveWifiPrefs(ssid, pass);
    reconnectWifiFromPrefs();
    DeckSerial.println("WIFI_OK");
    return;
  }
  if (strncmp(command, "SET_WEATHER|", 12) == 0) {
    char* sep = strchr(command + 12, '|');
    if (sep) {
      *sep = '\0';
      weatherLat = atof(command + 12); weatherLon = atof(sep + 1);
      prefs.begin("macrodeck", false); prefs.putFloat("wLat", weatherLat); prefs.putFloat("wLon", weatherLon); prefs.end();
      lastWeatherFetchMs = 0; lastWeatherAttemptMs = 0; hasWeather = false;
      DeckSerial.println("WEATHER_CFG_OK");
    }
    return;
  }
  if (strncmp(command, "TEMP_UNIT|", 10) == 0) {
    String u(command + 10); u.trim(); u.toUpperCase();
    weatherUnit = (u == "F") ? "F" : "C";
    dashboardFrameDirty = true; resetDrawCache(); saveDisplayPrefsDebounced(true);
    if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) drawDashboard();
    DeckSerial.printf("TEMP_UNIT_OK:%s\n", weatherUnit.c_str());
    return;
  }
  if (strncmp(command, "TITLE|", 6) == 0) {
    lastWebActivityMs = millis();
    char* sep = strchr(command + 6, '|');
    if (sep) { *sep = '\0'; displayTitle = String(command + 6); displayFooter = String(sep + 1); }
    else { displayTitle = String(command + 6); }
    displayTitle.trim(); displayFooter.trim();
    if (displayTitle.length() == 0) displayTitle = "MACRO DECK";
    if (displayFooter.length() == 0) displayFooter = "CONTROL CENTER";
    dashboardFrameDirty = true; resetDrawCache(); saveDisplayPrefsDebounced(true);
    if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) drawDashboard();
    DeckSerial.println("TITLE_OK");
    return;
  }
  if (strncmp(command, "WCFG|", 5) == 0) {
    lastWebActivityMs = millis();
    int vals[6] = {1, 1, 1, 1, 1, 1};
    char* p = command + 5;
    for (int i = 0; i < 6 && p != nullptr; i++) { vals[i] = atoi(p); char* sep = strchr(p, '|'); p = sep ? (sep + 1) : nullptr; }
    showWeatherTempFlag = (vals[0] != 0); showWeatherHumidityFlag = (vals[1] != 0); showWeatherForecastFlag = (vals[2] != 0);
    showWeatherClockFlag = (vals[3] != 0); showWeatherDateFlag = (vals[4] != 0); showWeatherFooterFlag = (vals[5] != 0);
    dashboardFrameDirty = true; resetDrawCache(); saveDisplayPrefsDebounced(true);
    if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) drawDashboard();
    DeckSerial.printf("WCFG_OK:%d|%d|%d|%d|%d|%d\n", vals[0], vals[1], vals[2], vals[3], vals[4], vals[5]);
    return;
  }
  if (strncmp(command, "SET_KEY|", 8) == 0) {
    char* p1 = command + 8; char* p2 = strchr(p1, '|');
    if (!p2) return; *p2 = '\0';
    int idx = atoi(p1);
    if (idx >= 0 && idx < KEY_COUNT) { keyBindings[idx].action = parseActionKind(p2 + 1); saveKeyBindingsPrefs(); DeckSerial.println("SET_KEY_OK"); }
    return;
  }
  if (strncmp(command, "SET_ENC|", 8) == 0) {
    char* p1 = command + 8; char* p2 = strchr(p1, '|'); char* p3 = p2 ? strchr(p2 + 1, '|') : nullptr;
    if (p2 && p3) {
      *p2 = '\0'; *p3 = '\0';
      encCWAction = parseActionKind(p1); encCCWAction = parseActionKind(p2 + 1); encSwAction = parseActionKind(p3 + 1);
      saveKeyBindingsPrefs(); DeckSerial.println("SET_ENC_OK");
    }
    return;
  }
  if (strncmp(command, "SD_PUT_BEGIN|", 13) == 0) {
    lastWebActivityMs = millis();
    if (!sdReady) { DeckSerial.println("ERROR:SD_NOT_READY"); DeckSerial.flush(); return; }
    stopMediaPlayback(false);
    char* p = command + 13;
    char* sep = strchr(p, '|');
    if (!sep) { DeckSerial.println("ERROR:SD_PUT_ARGS"); DeckSerial.flush(); return; }
    *sep = '\0';
    String sdPath(p);
    sdUploadExpected = strtoul(sep + 1, nullptr, 10);
    sdUploadReceived = 0;
    sdUploadSinceFlush = 0;

    if (sdUploadFile) sdUploadFile.close();
    ensureParentDirsOnSd(sdPath);
    if (SD.exists(sdPath.c_str())) SD.remove(sdPath.c_str());
    sdUploadFile = SD.open(sdPath.c_str(), FILE_WRITE);

    if (!sdUploadFile) { DeckSerial.println("ERROR:SD_OPEN"); DeckSerial.flush(); return; }
    DeckSerial.println("SD_PUT_READY");
    DeckSerial.flush();
    return;
  }
  if (strncmp(command, "SD_PUT_CHUNK|", 13) == 0) {
    lastWebActivityMs = millis();
    size_t len = strtoul(command + 13, nullptr, 10);
    if (!sdUploadFile || len == 0 || len > SD_RX_CHUNK_MAX || !sdChunkBuf) {
      DeckSerial.println("ERROR:SD_CHUNK_STATE");
      DeckSerial.flush();
      return;
    }
    size_t got = 0;
    if (!receiveExactBytes(sdChunkBuf, len, 25000, &got)) {
      if (sdUploadFile) sdUploadFile.close();
      sdUploadExpected = 0;
      sdUploadReceived = 0;
      sdUploadSinceFlush = 0;
      DeckSerial.printf("ERROR:SD_CHUNK_TIMEOUT:%u/%u\n", (unsigned)got, (unsigned)len);
      DeckSerial.flush();
      return;
    }
    size_t w = sdUploadFile.write(sdChunkBuf, len);
    sdUploadSinceFlush += w;
    if (sdUploadSinceFlush >= 65536) {
      sdUploadFile.flush();
      sdUploadSinceFlush = 0;
    }
    if (w != len) {
      if (sdUploadFile) sdUploadFile.close();
      sdUploadExpected = 0;
      sdUploadReceived = 0;
      sdUploadSinceFlush = 0;
      DeckSerial.println("ERROR:SD_WRITE");
      DeckSerial.flush();
      return;
    }
    sdUploadReceived += w;
    DeckSerial.println("SD_CHUNK_OK");
    DeckSerial.flush();
    return;
  }
  if (strcmp(command, "SD_PUT_END") == 0) {
    lastWebActivityMs = millis();
    if (sdUploadFile) {
      sdUploadFile.flush();
      sdUploadFile.close();
    }
    DeckSerial.printf("SD_PUT_OK:%u/%u\n", (unsigned)sdUploadReceived, (unsigned)sdUploadExpected);
    DeckSerial.flush();
    sdUploadExpected = 0;
    sdUploadReceived = 0;
    sdUploadSinceFlush = 0;
    return;
  }
  if (strcmp(command, "DASH") == 0) {
    lastWebActivityMs = millis();
    lastHostTimeMs = 0;
    stopMediaPlayback(true);
    DeckSerial.println("DASH_OK");
    return;
  }
  if (strcmp(command, "MEDIA") == 0) {
    lastWebActivityMs = millis();
    stopMediaPlayback(false);
    setDisplayRotationSafe(1, false);
    currentMode = MODE_MEDIA;
    activeMediaType = MEDIA_RAW_STREAM;
    clockOverlayOnly = false;
    tft.fillScreen(ST77XX_BLACK);
    resetDrawCache();
    DeckSerial.println("MEDIA_OK");
    return;
  }
  if (strcmp(command, "MEDIA_STOP") == 0) {
    lastWebActivityMs = millis();
    lastHostTimeMs = 0;
    stopMediaPlayback(true);
    DeckSerial.println("MEDIA_STOP_OK");
    return;
  }
  if (strncmp(command, "MEDIA_RAW|", 10) == 0) {
    lastWebActivityMs = millis();
    bool ok = playRaw565FromSd(command + 10, true);
    DeckSerial.println(ok ? "MEDIA_RAW_OK" : "ERROR:MEDIA_RAW");
    return;
  }
  if (strncmp(command, "MEDIA_ANIM|", 11) == 0) {
    lastWebActivityMs = millis();
    char* p = command + 11;
    char* sep = strchr(p, '|');
    uint16_t fps = 0;
    if (sep) { *sep = '\0'; fps = (uint16_t)atoi(sep + 1); }
    bool ok = startAnim565FromSd(p, fps, true);
    DeckSerial.println(ok ? "MEDIA_ANIM_OK" : "ERROR:MEDIA_ANIM");
    return;
  }
  if (strncmp(command, "MEDIA_IMG|", 10) == 0) {
    lastWebActivityMs = millis();
    bool ok = playJpegFromSd(command + 10);
    DeckSerial.println(ok ? "MEDIA_IMG_OK" : "ERROR:MEDIA_IMG");
    return;
  }
  if (strncmp(command, "MEDIA_PLAY|", 11) == 0) {
    lastWebActivityMs = millis();
    char* p = command + 11;
    char* sep = strchr(p, '|');
    uint16_t fps = 0; // Mac dinh 0 = free-run y het CYD khi khong truyen |fps
    if (sep) { *sep = '\0'; fps = (uint16_t)atoi(sep + 1); }
    bool ok = startMjpegFromSd(p, fps, true);
    DeckSerial.println(ok ? "MEDIA_PLAY_OK" : "ERROR:MEDIA_PLAY");
    return;
  }
  if (strncmp(command, "MEDIA_DL|", 9) == 0) {
    lastWebActivityMs = millis();
    char* url = command + 9;
    char* sep = strchr(url, '|');
    if (!sep) { DeckSerial.println("ERROR:MEDIA_DL_ARGS"); return; }
    *sep = '\0';
    bool ok = downloadMediaToSd(url, sep + 1);
    DeckSerial.println(ok ? "MEDIA_DL_OK" : "ERROR:MEDIA_DL");
    return;
  }
  if (strcmp(command, "CLOCK_OVERLAY") == 0) {
    stopMediaPlayback(false);
    currentMode = MODE_DASHBOARD;
    clockOverlayOnly = true;
    patchClockOverlay();
    DeckSerial.println("CLOCK_OVERLAY_OK");
    return;
  }
  if (strncmp(command, "CFG|", 4) == 0) {
    lastWebActivityMs = millis();
    stopMediaPlayback(false);
    const char* fields[13] = {nullptr};
    char* p = command + 4;
    for (int i = 0; i < 13 && p != nullptr; i++) { fields[i] = p; char* sep = strchr(p, '|'); if (sep) { *sep = '\0'; p = sep + 1; } else { p = nullptr; } }
    if (fields[0] && strlen(fields[0])) currentLayout = String(fields[0]);
    if (fields[1] && strlen(fields[1])) { currentClockFormat = String(fields[1]); clockIs12h = (currentClockFormat == "12h"); }
    if (fields[2] && strlen(fields[2])) currentDateFormat = String(fields[2]);
    if (fields[3]) showClockFlag = (atoi(fields[3]) != 0);
    if (fields[4]) showSecondsFlag = (atoi(fields[4]) != 0);
    if (fields[5]) showWifiFlag = (atoi(fields[5]) != 0);
    if (fields[6]) showBatteryFlag = (atoi(fields[6]) != 0);
    if (fields[7] && strlen(fields[7])) { String u(fields[7]); u.trim(); u.toUpperCase(); weatherUnit = (u == "F") ? "F" : "C"; }
    if (fields[8])  showKeyCountFlag = (atoi(fields[8]) != 0);
    if (fields[9])  showDateFlag     = (atoi(fields[9]) != 0);
    if (fields[10]) showStatusFlag   = (atoi(fields[10]) != 0);
    if (fields[11]) showFooterFlag   = (atoi(fields[11]) != 0);
    dashboardFrameDirty = true; resetDrawCache(); saveDisplayPrefsDebounced(true);
    saveBootStateToSd(currentLayout == "weather" ? "weather" : "time", "none", "", 0);
    drawDashboard();
    DeckSerial.printf("CFG_OK:%s|%s\n", currentLayout.c_str(), weatherUnit.c_str());
    return;
  }
  if (strncmp(command, "TIME|", 5) == 0) {
    lastHostTimeMs = millis(); lastWebActivityMs = millis();
    const char* fields[9] = {nullptr};
    char* p = command + 5;
    for (int i = 0; i < 9 && p != nullptr; i++) { fields[i] = p; char* sep = strchr(p, '|'); if (sep) { *sep = '\0'; p = sep + 1; } else { p = nullptr; } }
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
      DeckSerial.println("TIME_OK");
    }
    return;
  }
  if (strncmp(command, "FRAME|", 6) == 0) { receiveFrame(strtoul(command + 6, nullptr, 10)); return; }
  if (strncmp(command, "JPG|", 4) == 0) { receiveJpegFrame(strtoul(command + 4, nullptr, 10)); return; }
}

void receiveSerialCommands() {
  while (DeckSerial.available() > 0) {
    char c = DeckSerial.read();
    if (c == '\n') { rxBuffer[rxIndex] = '\0'; if (rxIndex > 0) processCommand(rxBuffer); rxIndex = 0; }
    else if (c != '\r') { if (rxIndex < sizeof(rxBuffer) - 1) rxBuffer[rxIndex++] = c; else rxIndex = 0; }
  }
}

static void usbEventCallback(void *arg, esp_event_base_t event_base, int32_t event_id, void *event_data) {
  if (event_base == ARDUINO_USB_EVENTS) {
    switch (event_id) {
      case ARDUINO_USB_STARTED_EVENT:
        usbDeviceStarted = true;
        Serial.println("USB_OTG_STARTED");
        break;
      case ARDUINO_USB_STOPPED_EVENT:
        usbDeviceStarted = false;
        usbReady = false;
        usbCdcConnected = false;
        webConfigMode = false;
        Serial.println("USB_OTG_STOPPED");
        break;
      case ARDUINO_USB_SUSPEND_EVENT: Serial.println("USB_OTG_SUSPENDED"); break;
      case ARDUINO_USB_RESUME_EVENT: Serial.println("USB_OTG_RESUMED"); break;
      default: break;
    }
  } else if (event_base == ARDUINO_USB_CDC_EVENTS) {
    switch (event_id) {
      case ARDUINO_USB_CDC_CONNECTED_EVENT:
        usbCdcConnected = true;
        Serial.println("USB_CDC_CONNECTED");
        break;
      case ARDUINO_USB_CDC_DISCONNECTED_EVENT:
        usbCdcConnected = false;
        if (webConfigMode) {
          webConfigMode = false;
          if (currentMode == MODE_DASHBOARD && !clockOverlayOnly) {
            dashboardFrameDirty = true;
            drawDashboard();
          }
        }
        Serial.println("USB_CDC_DISCONNECTED");
        break;
      case ARDUINO_USB_CDC_LINE_STATE_EVENT: {
        arduino_usb_cdc_event_data_t *data = (arduino_usb_cdc_event_data_t *)event_data;
        Serial.printf("USB_CDC_LINE_STATE|DTR=%u|RTS=%u\n", data->line_state.dtr, data->line_state.rts);
        break;
      }
      default: break;
    }
  }
}

void setup() {
  // Keep UART0 available for diagnostics. Native USB carries CDC + HID.
  Serial.begin(115200);
  Serial.setDebugOutput(true);
  delay(250);
  Serial.println("MACRO_DECK_BOOT");

  lockRgbLedOff();

  // Register CDC and HID interfaces before starting the native USB device.
  USB.onEvent(usbEventCallback);
  USBSerial.onEvent(usbEventCallback);
  USBSerial.setRxBufferSize(8192);
  USBSerial.setTimeout(20);
  USBSerial.begin(SERIAL_BAUD);

  HID.begin();
  Keyboard.begin();
  Consumer.begin();
  SystemCtrl.begin();
  USB.begin();
  delay(100);
  Serial.printf("USB_INIT_DONE|OTG=%d|CDC_BOOT=%d\n", ARDUINO_USB_MODE, ARDUINO_USB_CDC_ON_BOOT);

  psramReady = psramFound();
  if (psramReady) {
    fullFrameBuf = (uint16_t*)heap_caps_aligned_calloc(16, 1, RAW_FRAME_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  }
  bandBuffer = (uint16_t*)allocAligned(BAND_BUFFER_SIZE * sizeof(uint16_t), false);
  sdChunkBuf = allocInternalNoDma(SD_RX_CHUNK_MAX);
  if (MJPEG_DEFAULT_USE_DMA) {
    stripBuf[0] = (uint16_t*)allocAligned(STRIP_BUF_PIXELS * sizeof(uint16_t), false);
    stripBuf[1] = (uint16_t*)allocAligned(STRIP_BUF_PIXELS * sizeof(uint16_t), false);
  }

  ledcAttach(TFT_LED, 20000, 8);
  applyBacklightPwm();

  // Bus 1: LovyanGFX TFT (SPI2_HOST + DMA)
  tft.init();
  if (fullFrameBuf) {
    tft.startWrite();
    uint32_t t0 = micros();
    tft.pushImageDMA(0, 0, tft.width(), tft.height(), (lgfx::swap565_t*)fullFrameBuf);
    tft.waitDMA();
    tft.endWrite();
    uint32_t dt = micros() - t0;
    DeckSerial.printf("RAW_SPI_FULL_FRAME=%lu us (%.2f ms, max %.1f FPS)\n",
                  (unsigned long)dt, dt / 1000.0f, 1000000.0f / (dt > 0 ? dt : 1));
  }
  tft.setRotation(1);
  tft.setSwapBytes(true); // Cho du lieu .565/.anim565 little-endian; JPEG tu luu/tat va dung lgfx::swap565_t*

  // Neu video ngang (rotation=1) van xe nhe, bat lai 39Hz (0x1F). Mac dinh 0x0F (~60Hz chuan, khong chop trang)
  tft.startWrite();
  tft.writeCommand(0xC6);
  tft.writeData(0x0F);
  // Neu doi sang Panel_ILI9341 thi xoa 2 dong tren
  tft.endWrite();

  // Bus 2: SD Card (HSPI / SPI3_HOST - 20MHz on dinh giong CYD)
  initSdCard();
  if (sdReady && ENABLE_SD_DIAGNOSTICS) {
    runSdDiagnostics(true);
  }
  loadPrefs();
  applyBacklightPwm();
  initNtpTime();


  lockRgbLedOff();

  dashboardFrameDirty = true;
  kmBegin();
  restoreBootStateFromSd();
  DeckSerial.printf(
    "MACRO_DECK_READY|SD=%d|PSRAM=%d|FULLBUF=%d|STRIP=%d|FREE_RAM=%u|TFT_MHZ=%u|SD_MHZ=%u|MJPEG_DMA=%d|MJPEG_MODE=CYD_SINGLE\n",
    sdReady ? 1 : 0,
    psramReady ? 1 : 0,
    fullFrameBuf ? 1 : 0,
    (stripBuf[0] && stripBuf[1]) ? 1 : 0,
    (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
    (unsigned)(TFT_SPI_SPEED / 1000000UL),
    (unsigned)(SD_SPI_SPEED / 1000000UL),
    mjpegUseDma ? 1 : 0
  );
}

void loop() {
  bool hidNowReady = HID.ready();
  if (hidNowReady != usbReady) {
    usbReady = hidNowReady;
    Serial.printf("USB_HID_%s\n", usbReady ? "READY" : "NOT_READY");
  }

  receiveSerialCommands();


  if (sdUploadFile) {
    kmPoll();
    return;
  }
  if (currentMode == MODE_MEDIA && activeMediaType == MEDIA_VIDEO_MJPEG) {
    pollMediaPlayback();
    kmPoll();
    return;
  }
  pollMediaPlayback();
  kmPoll();
  pollWifiStatusUi();
  pollNtpTime();
  tickStandaloneClock();
  pollWeatherWifi();
}