#pragma once

#include <Arduino.h>
#include <SD.h>
#include <ArduinoJson.h>

// ===================== CHỖ CHỈNH PHẦN CỨNG =====================
// THÊM NÚT: (1) thêm 1 dòng {cột, hàng} vào KM_MAP, (2) tăng KM_KEYS.
// Thêm cột/hàng mới chỉ cần ghi GPIO mới vào KM_MAP (tránh 35-42, 47, 21 đang dùng).

#define KM_KEYS 7
#define KM_WEB_COLS 3

struct KmPos {
  uint8_t col;
  uint8_t row;
};

static const KmPos KM_MAP[KM_KEYS] = {
  {1, 5}, {1, 6}, {1, 7},      // SW1 SW2 SW3
  {2, 5}, {2, 6}, {2, 7},      // SW4 SW5 SW6
  {1, 4},                      // SW7
  // {2, 4},                   // SW8 (chưa hàn)
};

// ENCODER
// Nối VCC -> 3V3, GND -> GND.
// Xoay bị ngược thì đổi chỗ CLK/DT.

#define KM_HAS_ENCODER 1
#define KM_CLK 9
#define KM_DT  10
#define KM_SW  11

// ===============================================================

#define KM_PATH "/keymap_v1.json"
#define KM_TMP  "/keymap_v1.tmp"
#define KM_MAX_JSON 6144

extern bool sdReady;
extern bool webConfigMode;

static JsonDocument kmDoc;
static bool kmAlt = false;

// ===================== CẤU HÌNH MẶC ĐỊNH =====================

static const char* KM_DEFAULT = R"JSON({
  "v": 1,
  "keys": [
    {
      "label": "COPY",
      "tap": {
        "t": "combo",
        "v": "ctrl+c"
      }
    },
    {
      "label": "VOL+",
      "tap": {
        "t": "media",
        "v": "volup"
      }
    },
    {
      "label": "CHROME",
      "tap": {
        "t": "run",
        "v": "chrome"
      }
    },
    {
      "label": "PASTE",
      "tap": {
        "t": "combo",
        "v": "ctrl+v"
      }
    },
    {
      "label": "VOL-",
      "tap": {
        "t": "media",
        "v": "voldown"
      }
    },
    {
      "label": "MUTE",
      "tap": {
        "t": "media",
        "v": "mute"
      }
    },
    {
      "label": "UNDO",
      "tap": {
        "t": "combo",
        "v": "ctrl+z"
      }
    }
  ],
  "enc": {
    "cw": {
      "t": "media",
      "v": "volup"
    },
    "ccw": {
      "t": "media",
      "v": "voldown"
    },
    "tap": {
      "t": "media",
      "v": "mute"
    },
    "hold": {
      "t": "sys",
      "v": "altenc"
    },
    "holdMs": 800,
    "altCw": {
      "t": "media",
      "v": "tftup"
    },
    "altCcw": {
      "t": "media",
      "v": "tftdown"
    }
  }
})JSON";

// ===================== THỰC HIỆN LỆNH =====================

static void kmConsumer(uint16_t code) {
  Consumer.press(code);
  delay(15);
  Consumer.release();
}

static uint8_t kmKeyCode(const String& k) {
  if (k.length() == 1) {
    return (uint8_t)k[0];
  }

  static const struct {
    const char* n;
    uint8_t c;
  } T[] = {
    {"enter", KEY_RETURN},
    {"tab", KEY_TAB},
    {"esc", KEY_ESC},
    {"space", ' '},
    {"delete", KEY_DELETE},
    {"backspace", KEY_BACKSPACE},
    {"up", KEY_UP_ARROW},
    {"down", KEY_DOWN_ARROW},
    {"left", KEY_LEFT_ARROW},
    {"right", KEY_RIGHT_ARROW}
  };

  for (auto& e : T) {
    if (k == e.n) {
      return e.c;
    }
  }

  if (k[0] == 'f') {
    int n = k.substring(1).toInt();

    if (n >= 1 && n <= 12) {
      return KEY_F1 + n - 1;
    }
  }

  return 0;
}

static void kmCombo(const char* text) {
  String s(text);

  s.toLowerCase();
  s.replace(" ", "");

  int from = 0;

  while (from < (int)s.length()) {
    int to = s.indexOf('+', from);

    if (to < 0) {
      to = s.length();
    }

    String p = s.substring(from, to);
    from = to + 1;

    uint8_t c =
      p == "ctrl"  ? KEY_LEFT_CTRL :
      p == "shift" ? KEY_LEFT_SHIFT :
      p == "alt"   ? KEY_LEFT_ALT :
      p == "win"   ? KEY_LEFT_GUI :
      kmKeyCode(p);

    if (c) {
      Keyboard.press(c);
    }
  }

  delay(30);
  Keyboard.releaseAll();
}

// Link web phải có https:// để window không nhầm thành app.
static String kmFixUrl(const char* v) {
  String s(v);
  s.trim();

  String low = s;
  low.toLowerCase();

  String scheme = "https://";
  bool isWeb = false;

  if (low.startsWith("https://")) {
    s.remove(0, 8);
    isWeb = true;
  }
  else if (low.startsWith("http://")) {
    s.remove(0, 7);
    isWeb = true;
    scheme = "http://";
  }

  low = s;
  low.toLowerCase();

  if (low.startsWith("www.")) {
    s.remove(0, 4);
    low.remove(0, 4);
    isWeb = true;
  }

  if (!isWeb) {
    if (
      s.indexOf("://") >= 0 ||
      s.indexOf(' ') >= 0 ||
      s.indexOf('\\') >= 0 ||
      s.indexOf('@') >= 0
    ) {
      return s;
    }

    int slash = low.indexOf('/');

    String host =
      slash < 0 ? low : low.substring(0, slash);

    if (host.indexOf('.') <= 0) {
      return s;
    }

    if (
      slash < 0 &&
      (
        host.endsWith(".exe") ||
        host.endsWith(".lnk") ||
        host.endsWith(".bat") ||
        host.endsWith(".cmd") ||
        host.endsWith(".msc") ||
        host.endsWith(".cpl")
      )
    ) {
      return s;
    }
  }

  return scheme + s;
}

static void kmRunDialog(const char* cmd) {
  // Mở app / web qua Win+R.
  kmCombo("win+r");

  delay(400);

  Keyboard.print(cmd);

  delay(50);

  Keyboard.write(KEY_RETURN);
}

// ===================== XỬ LÝ ACTION =====================

void kmRun(JsonVariantConst act) {
  const char* t = act["t"] | "none";
  const char* v = act["v"] | "";

  if (!strcmp(t, "none") || !v[0]) {
    return;
  }

  // Chuyển mode encoder.
  if (
    !strcmp(t, "sys") &&
    !strcmp(v, "altenc")
  ) {
    kmAlt = !kmAlt;
    return;
  }

  // Độ sáng màn hình TFT ST7789.
  if (
    !strcmp(t, "media") &&
    !strncmp(v, "tft", 3)
  ) {
    int b =
      tftBrightness +
      (!strcmp(v, "tftup") ? 16 : -16);

    tftBrightness = constrain(b, 15, 255);

    applyBacklightPwm();

    return;
  }

  if (!usbReady) {
    return;
  }

  // Phím tắt.
  if (!strcmp(t, "combo")) {
    kmCombo(v);
  }

  // Mở ứng dụng / website.
  else if (!strcmp(t, "run")) {
    String target = v;
    target.trim();

    String low = target;
    low.toLowerCase();

    bool isUrl =
      low.startsWith("http://") ||
      low.startsWith("https://") ||
      low.startsWith("www.") ||
      (
        low.indexOf('.') > 0 &&
        low.indexOf(' ') < 0 &&
        low.indexOf('\\') < 0
      );

    if (isUrl) {
      kmRunDialog(
        kmFixUrl(target.c_str()).c_str()
      );
    }
    else {
      // Tìm ứng dụng trong Windows Start Menu.
      kmCombo("win");

      delay(600);

      Keyboard.print(target);

      delay(800);

      Keyboard.write(KEY_RETURN);
    }
  }

  // Gõ văn bản.
  else if (!strcmp(t, "text")) {
    Keyboard.print(v);
  }

  // ===================== ÂM THANH / ĐỘ SÁNG =====================
  else if (!strcmp(t, "media")) {

    if (!strcmp(v, "volup")) {
      kmConsumer(CONSUMER_CONTROL_VOLUME_INCREMENT);
    }

    else if (!strcmp(v, "voldown")) {
      kmConsumer(CONSUMER_CONTROL_VOLUME_DECREMENT);
    }

    else if (!strcmp(v, "mute")) {
      kmConsumer(CONSUMER_CONTROL_MUTE);
    }

    // Giữ tương thích cấu hình cũ.
    else if (!strcmp(v, "play")) {
      kmConsumer(0x00CD);
    }

    else if (!strcmp(v, "next")) {
      kmConsumer(0x00B5);
    }

    else if (!strcmp(v, "prev")) {
      kmConsumer(0x00B6);
    }

    else if (!strcmp(v, "briup")) {
      kmConsumer(0x006F);
    }

    else if (!strcmp(v, "bridown")) {
      kmConsumer(0x0070);
    }
  }

  // ===================== CHUYỂN NHANH =====================
  else if (!strcmp(t, "quick")) {

    // Bài trước.
    if (!strcmp(v, "prev")) {
      kmConsumer(0x00B6);
    }

    // Bài tiếp theo.
    else if (!strcmp(v, "next")) {
      kmConsumer(0x00B5);
    }

    // Phát / Tạm dừng nhạc hoặc video.
    else if (!strcmp(v, "play")) {
      kmConsumer(0x00CD);
    }

    // Trang web trước.
    else if (!strcmp(v, "back")) {
      kmCombo("alt+left");
    }

    // Trang web sau.
    else if (!strcmp(v, "forward")) {
      kmCombo("alt+right");
    }
  }

  // ===================== HỆ THỐNG =====================
  else if (!strcmp(t, "sys")) {

    if (!strcmp(v, "lock")) {
      kmCombo("win+l");
    }

    else if (!strcmp(v, "restart")) {
      kmRunDialog("shutdown /r /t 0");
    }

    else if (!strcmp(v, "shutdown")) {
      SystemCtrl.press(SYSTEM_CONTROL_POWER_OFF);
      delay(50);
      SystemCtrl.release();
    }

    else if (!strcmp(v, "sleep")) {
      SystemCtrl.press(SYSTEM_CONTROL_STANDBY);
      delay(50);
      SystemCtrl.release();
    }
  }
}

// ===================== QUÉT NÚT =====================

struct KmButton {
  bool raw = false;
  bool down = false;
  bool held = false;
  bool locked = false;

  uint32_t since = 0;
  uint32_t lastFire = 0;
  uint32_t released = 0;

  uint8_t clicks = 0;
};

static KmButton kmBtn[KM_KEYS + 1];

// ===================== KÍCH HOẠT ACTION =====================

static void kmFire(
  int i,
  JsonVariantConst act,
  JsonObjectConst cfg
) {
  const char* t = act["t"] | "none";

  if (!strcmp(t, "none")) {
    return;
  }

  bool slow =
    !strcmp(t, "run") ||
    !strcmp(t, "sys") ||
    !strcmp(t, "text");

  uint32_t cd = cfg["cd"] | 0;

  if (!cd) {
    cd =
      (slow && strcmp(act["v"] | "", "altenc"))
        ? 1500
        : 60;
  }

  if (
    kmBtn[i].lastFire &&
    millis() - kmBtn[i].lastFire < cd
  ) {
    return;
  }

  kmBtn[i].lastFire = millis();

  kmRun(act);
}

static bool kmHas(
  JsonObjectConst cfg,
  const char* key
) {
  return strcmp(
    cfg[key]["t"] | "none",
    "none"
  ) != 0;
}

// ===================== NHẤN NHIỀU LẦN =====================

static void kmFireClicks(
  int i,
  JsonObjectConst cfg
) {
  uint8_t n = kmBtn[i].clicks;

  kmBtn[i].clicks = 0;

  const char* key =
    n >= 3 ? "triple" :
    n == 2 ? "double" :
    "tap";

  kmFire(i, cfg[key], cfg);
}

static void kmButton(
  int i,
  bool pressed,
  JsonObjectConst cfg
) {
  KmButton& b = kmBtn[i];

  uint32_t now = millis();

  if (pressed != b.raw) {
    b.raw = pressed;
    b.since = now;
    return;
  }

  if (!b.down && now - b.since < 25) {
    return;
  }

  if (b.down && !pressed && now - b.since < 25) {
    return;
  }

  bool hasHold = kmHas(cfg, "hold");

  uint8_t maxClicks =
    kmHas(cfg, "triple") ? 3 :
    kmHas(cfg, "double") ? 2 :
    1;

  if (webConfigMode) {
    b.clicks = 0;
  }

  if (pressed && !b.down) {
    b.down = true;
    b.held = false;
    b.since = now;

    b.locked = webConfigMode;

    if (b.locked) {
      DeckSerial.printf("KMKEY|%d\n", i);
    }
    else if (!hasHold && maxClicks == 1) {
      kmFire(i, cfg["tap"], cfg);
    }
  }

  else if (pressed && b.down) {
    if (
      hasHold &&
      !b.held &&
      !b.locked &&
      !webConfigMode &&
      now - b.since >= (cfg["holdMs"] | 2000U)
    ) {
      b.held = true;
      b.clicks = 0;

      kmFire(i, cfg["hold"], cfg);
    }
  }

  else if (!pressed && b.down) {
    b.down = false;

    if (b.locked || webConfigMode) {
      DeckSerial.printf("KMKEY_UP|%d\n", i);
    }

    else if (!b.held) {
      if (maxClicks > 1) {
        b.released = now;

        if (++b.clicks >= maxClicks) {
          kmFireClicks(i, cfg);
        }
      }

      else if (hasHold) {
        kmFire(i, cfg["tap"], cfg);
      }
    }
  }

  else if (b.clicks) {
    // Đang nhả: chờ xem còn bấm tiếp không.
    uint32_t gap = constrain(
      (int)(cfg["gapMs"] | 350),
      150,
      1000
    );

    if (now - b.released >= gap) {
      kmFireClicks(i, cfg);
    }
  }
}

// ===================== ENCODER =====================

#if KM_HAS_ENCODER

static volatile int kmSteps = 0;
static volatile uint8_t kmPrev = 0;

static const int8_t KM_QUAD[16] = {
  0, -1, 1, 0,
  1, 0, 0, -1,
  -1, 0, 0, 1,
  0, 1, -1, 0
};

static uint8_t kmEncRead() {
  return
    (digitalRead(KM_CLK) << 1) |
    digitalRead(KM_DT);
}

void IRAM_ATTR kmIsr() {
  uint8_t s = kmEncRead();

  kmSteps += KM_QUAD[
    (kmPrev << 2) | s
  ];

  kmPrev = s;
}

#endif

// ===================== KIỂM TRA JSON =====================

static bool kmValid(JsonDocument& d) {
  return
    d["v"] == 1 &&
    d["keys"].is<JsonArray>() &&
    d["enc"].is<JsonObject>();
}

static bool kmLoad(const char* path) {
  if (!sdReady) {
    return false;
  }

  File f = SD.open(path, FILE_READ);

  if (!f) {
    return false;
  }

  bool ok =
    !deserializeJson(kmDoc, f) &&
    kmValid(kmDoc);

  f.close();

  return ok;
}

// ===================== KHỞI TẠO =====================

void kmBegin() {
  for (int i = 0; i < KM_KEYS; i++) {
    pinMode(KM_MAP[i].col, INPUT_PULLUP);
    pinMode(KM_MAP[i].row, INPUT);
  }

#if KM_HAS_ENCODER

  pinMode(KM_CLK, INPUT_PULLUP);
  pinMode(KM_DT, INPUT_PULLUP);
  pinMode(KM_SW, INPUT_PULLUP);

  kmPrev = kmEncRead();

  attachInterrupt(
    digitalPinToInterrupt(KM_CLK),
    kmIsr,
    CHANGE
  );

  attachInterrupt(
    digitalPinToInterrupt(KM_DT),
    kmIsr,
    CHANGE
  );

#endif

  if (
    !kmLoad(KM_PATH) &&
    !kmLoad(KM_TMP)
  ) {
    deserializeJson(kmDoc, KM_DEFAULT);
  }
}

// ===================== VÒNG LẶP QUÉT =====================

void kmPoll() {
  for (int i = 0; i < KM_KEYS; i++) {
    digitalWrite(KM_MAP[i].row, LOW);

    pinMode(KM_MAP[i].row, OUTPUT);

    delayMicroseconds(10);

    bool pressed =
      digitalRead(KM_MAP[i].col) == LOW;

    pinMode(KM_MAP[i].row, INPUT);

    delayMicroseconds(30);

    kmButton(
      i,
      pressed,
      kmDoc["keys"][i].as<JsonObjectConst>()
    );
  }

#if KM_HAS_ENCODER

  JsonObjectConst enc =
    kmDoc["enc"].as<JsonObjectConst>();

  kmButton(
    KM_KEYS,
    digitalRead(KM_SW) == LOW,
    enc
  );

  noInterrupts();

  int n = kmSteps / 4;

  kmSteps -= n * 4;

  interrupts();

  n = constrain(n, -5, 5);

  if (n && webConfigMode) {
    DeckSerial.printf("KMKEY|%d\n", KM_KEYS);
    return;
  }

  for (; n > 0; n--) {
    kmRun(
      enc[kmAlt ? "altCw" : "cw"]
    );
  }

  for (; n < 0; n++) {
    kmRun(
      enc[kmAlt ? "altCcw" : "ccw"]
    );
  }

#endif
}

// ===================== LƯU CẤU HÌNH =====================

static bool kmSave() {
  if (!sdReady) {
    return false;
  }

  SD.remove(KM_TMP);

  File f = SD.open(KM_TMP, FILE_WRITE);

  if (!f) {
    return false;
  }

  bool ok =
    serializeJson(kmDoc, f) ==
    measureJson(kmDoc);

  f.close();

  if (!ok) {
    return false;
  }

  SD.remove(KM_PATH);

  return SD.rename(KM_TMP, KM_PATH);
}

// ===================== LỆNH TỪ WEB =====================

bool kmCommand(const char* cmd) {
  if (strncmp(cmd, "KM_", 3)) {
    return false;
  }

  lastWebActivityMs = millis();

  if (!strcmp(cmd, "KM_INFO")) {
    DeckSerial.printf(
      "KMINFO|{\"keys\":%d,\"cols\":%d,\"model\":\"ESP32-S3\",\"sd\":%s}\n",
      KM_KEYS,
      KM_WEB_COLS,
      sdReady ? "true" : "false"
    );
  }

  else if (!strcmp(cmd, "KM_GET")) {
    DeckSerial.print("KM|");

    serializeJson(kmDoc, DeckSerial);

    DeckSerial.println();
  }

  else if (!strncmp(cmd, "KM_PUT|", 7)) {
    size_t len = strtoul(
      cmd + 7,
      nullptr,
      10
    );

    static uint8_t buf[KM_MAX_JSON];

    if (!len || len > KM_MAX_JSON) {
      DeckSerial.println("KM_ERR|size");
      return true;
    }

    DeckSerial.println("KM_READY");

    DeckSerial.flush();

    size_t got = 0;

    if (
      !receiveExactBytes(
        buf,
        len,
        5000,
        &got
      )
    ) {
      DeckSerial.println("KM_ERR|timeout");
      return true;
    }

    JsonDocument next;

    if (
      deserializeJson(next, (const char*)buf, len) ||
      !kmValid(next)
    ) {
      DeckSerial.println("KM_ERR|json");
      return true;
    }

    kmDoc = next;

    bool saved = kmSave();

    // Giữ nguyên khóa phím cho đến khi hủy kết nối COM.
    webConfigMode = true;

    DeckSerial.println(
      saved ? "KM_OK" : "KM_ERR|sd"
    );
  }

  else {
    DeckSerial.println("KM_ERR|cmd");
  }

  return true;
}