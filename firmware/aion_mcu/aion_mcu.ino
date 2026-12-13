// AION rover I/O firmware for ESP32 (Arduino-ESP32 core 3.x).
//
// Role: real-time I/O only. The ESP32 reads the LiDAR, the wheel encoders, the
// motor-supply sense line and the e-stop contact, closes the wheel speed loop,
// and reports everything to aion_controller (QNX, Raspberry Pi) at 50 Hz.
// It never decides whether the robot may move: it only drives the target the
// controller sends, and zeroes the motors on its own if those commands stop.
//
// Protocol: contracts/mcu_protocol.md (ASCII, CRC-16/CCITT-FALSE).
//
// Safety chain (outermost first):
//   1. Hardware e-stop contactor removes motor power. Independent of software.
//   2. This firmware: no valid $C for 100 ms -> motors off, latched until the
//      controller sends a disarmed command. Loop task watchdog resets a hung MCU.
//   3. aion_controller + aion_supervisor policy: revokes motion when any
//      required component is stale, invalid or missing.
//
// Wiring (ESP32-DevKitC; change the pins below to match your board):
//   UART2 TX GPIO17 -> Raspberry Pi GPIO15/RXD (pin 10)   3.3 V logic, common GND
//   UART2 RX GPIO16 <- Raspberry Pi GPIO14/TXD (pin 8)
//   LD06/LD19 TX    -> GPIO4 (UART1 RX, 230400 baud). LiDAR on 5 V, PWM pin to GND.
//   Left encoder  A/B -> GPIO34 / GPIO35 (input-only pins: encoder needs pull-ups)
//   Right encoder A/B -> GPIO36 / GPIO39
//   TB6612FNG: PWMA 25, AIN1 26, AIN2 27, PWMB 32, BIN1 33, BIN2 18, STBY 19
//   Motor supply sense (after the e-stop contactor, divided to <= 3.3 V) -> GPIO21
//   E-stop auxiliary NC contact between GPIO22 and GND (open = pressed or cable cut)

#include <Arduino.h>

// ----------------------------------------------------------------------------
// configuration
// ----------------------------------------------------------------------------
static const char* FIRMWARE = "aion-mcu-1.0.0";
static const char* BOARD = "esp32-devkitc";

static const int PIN_HOST_RX = 16, PIN_HOST_TX = 17;
static const uint32_t HOST_BAUD = 115200;
static const int PIN_LIDAR_RX = 4;
static const uint32_t LIDAR_BAUD = 230400;
static const int PIN_ENC_LA = 34, PIN_ENC_LB = 35, PIN_ENC_RA = 36, PIN_ENC_RB = 39;
static const int PIN_PWMA = 25, PIN_AIN1 = 26, PIN_AIN2 = 27;
static const int PIN_PWMB = 32, PIN_BIN1 = 33, PIN_BIN2 = 18, PIN_STBY = 19;
static const int PIN_MOTOR_POWER = 21;
static const int PIN_ESTOP = 22;

static const bool INVERT_LEFT_MOTOR = false, INVERT_RIGHT_MOTOR = true;  // mirrored mounting
static const bool INVERT_LEFT_ENC = false, INVERT_RIGHT_ENC = true;

static const uint32_t PWM_FREQ = 20000;
static const uint8_t PWM_BITS = 10;
static const int PWM_MAX = (1 << PWM_BITS) - 1;

static const uint32_t TELEMETRY_PERIOD_MS = 20;
static const uint32_t CONTROL_PERIOD_MS = 10;
static const uint32_t COMMAND_TIMEOUT_MS = 100;
static const uint32_t LIDAR_TIMEOUT_MS = 200;

// LiDAR front sector (LD06 angles grow clockwise; 0 deg = cable side on most units)
static const int32_t FRONT_CENTER_CDEG = 0;     // centi-degrees
static const int32_t FRONT_HALF_CDEG = 1500;     // +/- 15 deg
static const uint8_t MIN_INTENSITY = 50;
static const uint16_t MIN_RANGE_MM = 30, MAX_RANGE_MM = 12000;

// wheel speed loop (per wheel, counts per second -> PWM)
static const float KFF = 0.30f;   // PWM per count/s (tune: PWM_MAX / max counts/s)
static const float KP = 0.20f;
static const float KI = 1.50f;
static const int32_t MAX_COUNTS_PER_TICK = 400;  // per 10 ms: anything larger is an encoder fault
static const uint32_t STALL_MS = 500;             // full PWM with no motion = motor fault

// ----------------------------------------------------------------------------
// protocol helpers
// ----------------------------------------------------------------------------
enum : uint8_t {
  F_MOTOR_POWER = 1 << 0,
  F_ESTOP = 1 << 1,
  F_WATCHDOG = 1 << 2,
  F_LIDAR_OK = 1 << 3,
  F_ENC_OK = 1 << 4,
  F_MOTOR_FAULT = 1 << 5,
  F_ARMED = 1 << 6,
};

static uint16_t crc16(const char* d, size_t n) {
  uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < n; ++i) {
    crc ^= (uint16_t)((uint8_t)d[i]) << 8;
    for (int b = 0; b < 8; ++b) crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
  }
  return crc;
}

static void send_frame(const char* body) {
  char out[140];
  int n = snprintf(out, sizeof(out), "$%s*%04X\n", body, (unsigned)crc16(body, strlen(body)));
  if (n > 0 && n < (int)sizeof(out)) Serial2.write((const uint8_t*)out, n);
}

// strict decimal: optional '-', no leading zeros
static bool parse_long(const char* s, long lo, long hi, long* out) {
  const char* p = s;
  bool neg = false;
  if (*p == '-') { neg = true; ++p; }
  if (!*p || (p[0] == '0' && p[1])) return false;
  long v = 0;
  for (; *p; ++p) {
    if (*p < '0' || *p > '9') return false;
    v = v * 10 + (*p - '0');
    if (v > 100000000L) return false;
  }
  if (neg) v = -v;
  if (v < lo || v > hi) return false;
  *out = v;
  return true;
}

// ----------------------------------------------------------------------------
// encoders
// ----------------------------------------------------------------------------
static volatile int32_t enc_left = 0, enc_right = 0;
static portMUX_TYPE enc_mux = portMUX_INITIALIZER_UNLOCKED;

static void IRAM_ATTR isr_left() {
  const bool a = digitalRead(PIN_ENC_LA), b = digitalRead(PIN_ENC_LB);
  portENTER_CRITICAL_ISR(&enc_mux);
  enc_left += ((a == b) ^ INVERT_LEFT_ENC) ? 1 : -1;
  portEXIT_CRITICAL_ISR(&enc_mux);
}

static void IRAM_ATTR isr_right() {
  const bool a = digitalRead(PIN_ENC_RA), b = digitalRead(PIN_ENC_RB);
  portENTER_CRITICAL_ISR(&enc_mux);
  enc_right += ((a == b) ^ INVERT_RIGHT_ENC) ? 1 : -1;
  portEXIT_CRITICAL_ISR(&enc_mux);
}

static void read_encoders(int32_t* l, int32_t* r) {
  portENTER_CRITICAL(&enc_mux);
  *l = enc_left;
  *r = enc_right;
  portEXIT_CRITICAL(&enc_mux);
}

// ----------------------------------------------------------------------------
// LD06 / LD19 LiDAR: 47-byte packets, CRC-8 (poly 0x4D)
// ----------------------------------------------------------------------------
static uint8_t lidar_buf[47];
static size_t lidar_len = 0;
static uint32_t lidar_last_ok_ms = 0;
static uint32_t lidar_seq = 0;
static int32_t front_mm = -1;
static int32_t sector_min = -1;
static bool was_in_sector = false;

static uint8_t crc8_ld(const uint8_t* d, size_t n) {
  uint8_t crc = 0;
  for (size_t i = 0; i < n; ++i) {
    crc ^= d[i];
    for (int b = 0; b < 8; ++b) crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0x4D) : (uint8_t)(crc << 1);
  }
  return crc;
}

static int32_t angle_diff(int32_t a, int32_t b) {
  int32_t d = (a - b) % 36000;
  if (d < -18000) d += 36000;
  if (d > 18000) d -= 36000;
  return d < 0 ? -d : d;
}

static void lidar_point(int32_t angle_cdeg, uint16_t dist, uint8_t intensity) {
  const bool in_sector = angle_diff(angle_cdeg, FRONT_CENTER_CDEG) <= FRONT_HALF_CDEG;
  if (in_sector) {
    if (intensity >= MIN_INTENSITY && dist >= MIN_RANGE_MM && dist <= MAX_RANGE_MM) {
      if (sector_min < 0 || dist < sector_min) sector_min = dist;
    }
  } else if (was_in_sector) {
    // the beam just left the front sector: one complete front sample
    front_mm = sector_min;  // -1 = nothing within range in front
    sector_min = -1;
    ++lidar_seq;
  }
  was_in_sector = in_sector;
}

static void lidar_packet(const uint8_t* p) {
  const uint16_t start = p[4] | (p[5] << 8);
  const uint16_t end = p[42] | (p[43] << 8);
  const int32_t span = ((int32_t)end - (int32_t)start + 36000) % 36000;
  for (int i = 0; i < 12; ++i) {
    const uint8_t* pt = p + 6 + 3 * i;
    const uint16_t dist = pt[0] | (pt[1] << 8);
    const int32_t angle = ((int32_t)start + span * i / 11) % 36000;
    lidar_point(angle, dist, pt[2]);
  }
  lidar_last_ok_ms = millis();
}

static void poll_lidar() {
  while (Serial1.available()) {
    const uint8_t c = (uint8_t)Serial1.read();
    if (lidar_len == 0 && c != 0x54) continue;
    if (lidar_len == 1 && c != 0x2C) { lidar_len = 0; continue; }
    lidar_buf[lidar_len++] = c;
    if (lidar_len == sizeof(lidar_buf)) {
      if (crc8_ld(lidar_buf, 46) == lidar_buf[46]) lidar_packet(lidar_buf);
      lidar_len = 0;
    }
  }
}

// ----------------------------------------------------------------------------
// motors
// ----------------------------------------------------------------------------
struct Wheel {
  int pwm_pin, in1, in2;
  bool invert;
  float integ;
  int32_t prev_count;
  float measured;  // counts/s
  uint32_t stall_since;
};

static Wheel wl = {PIN_PWMA, PIN_AIN1, PIN_AIN2, INVERT_LEFT_MOTOR, 0, 0, 0, 0};
static Wheel wr = {PIN_PWMB, PIN_BIN1, PIN_BIN2, INVERT_RIGHT_MOTOR, 0, 0, 0, 0};

static void drive(Wheel& w, int pwm) {
  if (w.invert) pwm = -pwm;
  if (pwm > 0) {
    digitalWrite(w.in1, HIGH); digitalWrite(w.in2, LOW);
  } else if (pwm < 0) {
    digitalWrite(w.in1, LOW); digitalWrite(w.in2, HIGH);
  } else {
    digitalWrite(w.in1, HIGH); digitalWrite(w.in2, HIGH);  // short brake
  }
  ledcWrite(w.pwm_pin, pwm == 0 ? PWM_MAX : abs(pwm));  // brake needs PWM high on TB6612
}

static void outputs_off() {
  digitalWrite(PIN_STBY, LOW);  // driver outputs high impedance
  ledcWrite(PIN_PWMA, 0);
  ledcWrite(PIN_PWMB, 0);
  wl.integ = wr.integ = 0;
}

// ----------------------------------------------------------------------------
// state
// ----------------------------------------------------------------------------
static char host_line[140];
static size_t host_len = 0;
static bool host_overflow = false;

static uint32_t last_cmd_ms = 0;
static uint32_t cmd_ack = 0;
static int32_t target_cps = 0;  // counts per second, both wheels
static bool cmd_arm = false;
static bool watchdog_latched = true;  // nothing may move until the controller has spoken
static bool motor_fault = false;
static bool enc_ok = true;
static uint32_t enc_bad_until = 0;
static uint32_t tx_seq = 0, enc_seq = 0;

static bool motor_power() { return digitalRead(PIN_MOTOR_POWER) == HIGH; }
static bool estop_pressed() { return digitalRead(PIN_ESTOP) == HIGH; }  // NC contact opened

static bool may_drive() {
  return cmd_arm && !watchdog_latched && !motor_fault && motor_power() && !estop_pressed();
}

static void handle_host_line(char* line, size_t len) {
  if (len < 7 || line[0] != '$' || line[len - 5] != '*') return;
  unsigned rx_crc = 0;
  for (size_t i = len - 4; i < len; ++i) {
    const char c = line[i];
    if (c >= '0' && c <= '9') rx_crc = (rx_crc << 4) | (unsigned)(c - '0');
    else if (c >= 'A' && c <= 'F') rx_crc = (rx_crc << 4) | (unsigned)(c - 'A' + 10);
    else return;
  }
  char* body = line + 1;
  const size_t blen = len - 6;
  if (crc16(body, blen) != rx_crc) return;
  body[blen] = '\0';
  if (strcmp(body, "Q") == 0) {
    char info[64];
    snprintf(info, sizeof(info), "I,%s,1,%s", FIRMWARE, BOARD);
    send_frame(info);
    return;
  }
  if (body[0] != 'C' || body[1] != ',') return;
  char* fields[3];
  int n = 0;
  for (char* p = strtok(body + 2, ","); p && n < 3; p = strtok(nullptr, ",")) fields[n++] = p;
  long seq, target, flags;
  if (n != 3 || !parse_long(fields[0], 0, 0x7FFFFFFFL, &seq) || !parse_long(fields[1], -100000, 100000, &target) ||
      !parse_long(fields[2], 0, 255, &flags)) {
    return;
  }
  last_cmd_ms = millis();
  cmd_ack = (uint32_t)seq;
  cmd_arm = (flags & 1) != 0;
  target_cps = cmd_arm ? (int32_t)target : 0;
  if (!cmd_arm) {
    watchdog_latched = false;  // an explicit disarmed command re-enables arming
    motor_fault = false;       // and clears a latched stall
  }
}

static void poll_host() {
  while (Serial2.available()) {
    const char c = (char)Serial2.read();
    if (c == '\n') {
      if (!host_overflow && host_len > 0) {
        if (host_line[host_len - 1] == '\r') --host_len;
        host_line[host_len] = '\0';
        handle_host_line(host_line, host_len);
      }
      host_len = 0;
      host_overflow = false;
    } else if (host_len < sizeof(host_line) - 1) {
      host_line[host_len++] = c;
    } else {
      host_overflow = true;
    }
  }
}

static void control_step(uint32_t now, float dt) {
  int32_t l, r;
  read_encoders(&l, &r);
  const int32_t dl = l - wl.prev_count, dr = r - wr.prev_count;
  wl.prev_count = l;
  wr.prev_count = r;
  if (abs(dl) > MAX_COUNTS_PER_TICK || abs(dr) > MAX_COUNTS_PER_TICK) enc_bad_until = now + 500;
  enc_ok = (int32_t)(now - enc_bad_until) >= 0;
  wl.measured = dl / dt;
  wr.measured = dr / dt;

  if (now - last_cmd_ms > COMMAND_TIMEOUT_MS) watchdog_latched = true;
  if (!may_drive()) {
    outputs_off();
    wl.stall_since = wr.stall_since = 0;
    return;
  }
  digitalWrite(PIN_STBY, HIGH);
  Wheel* wheels[2] = {&wl, &wr};
  for (Wheel* w : wheels) {
    if (target_cps == 0) {
      w->integ = 0;
      drive(*w, 0);
      w->stall_since = 0;
      continue;
    }
    const float err = target_cps - w->measured;
    w->integ += KI * err * dt;
    const float lim = (float)PWM_MAX;
    if (w->integ > lim) w->integ = lim;
    if (w->integ < -lim) w->integ = -lim;
    float u = KFF * target_cps + KP * err + w->integ;
    if (u > lim) u = lim;
    if (u < -lim) u = -lim;
    drive(*w, (int)u);
    // stall: saturated output but the wheel does not turn
    if (fabsf(u) >= lim * 0.95f && fabsf(w->measured) < 5.0f) {
      if (w->stall_since == 0) w->stall_since = now;
      if (now - w->stall_since > STALL_MS) motor_fault = true;
    } else {
      w->stall_since = 0;
    }
  }
}

static void send_telemetry(uint32_t now) {
  uint8_t flags = 0;
  if (motor_power()) flags |= F_MOTOR_POWER;
  if (estop_pressed()) flags |= F_ESTOP;
  if (watchdog_latched) flags |= F_WATCHDOG;
  if (now - lidar_last_ok_ms <= LIDAR_TIMEOUT_MS) flags |= F_LIDAR_OK;
  if (enc_ok) flags |= F_ENC_OK;
  if (motor_fault) flags |= F_MOTOR_FAULT;
  if (may_drive()) flags |= F_ARMED;
  int32_t l, r;
  read_encoders(&l, &r);
  ++enc_seq;
  char body[120];
  snprintf(body, sizeof(body), "T,%lu,%lu,%u,%lu,%ld,%lu,%ld,%ld,%lu", (unsigned long)++tx_seq, (unsigned long)now,
           (unsigned)flags, (unsigned long)lidar_seq, (long)front_mm, (unsigned long)enc_seq, (long)l, (long)r,
           (unsigned long)cmd_ack);
  send_frame(body);
}

void setup() {
  pinMode(PIN_STBY, OUTPUT);
  digitalWrite(PIN_STBY, LOW);  // motors off before anything else
  pinMode(PIN_AIN1, OUTPUT); pinMode(PIN_AIN2, OUTPUT);
  pinMode(PIN_BIN1, OUTPUT); pinMode(PIN_BIN2, OUTPUT);
  ledcAttach(PIN_PWMA, PWM_FREQ, PWM_BITS);
  ledcAttach(PIN_PWMB, PWM_FREQ, PWM_BITS);
  outputs_off();

  pinMode(PIN_MOTOR_POWER, INPUT);
  pinMode(PIN_ESTOP, INPUT_PULLUP);
  pinMode(PIN_ENC_LA, INPUT); pinMode(PIN_ENC_LB, INPUT);
  pinMode(PIN_ENC_RA, INPUT); pinMode(PIN_ENC_RB, INPUT);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_LA), isr_left, CHANGE);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_RA), isr_right, CHANGE);

  Serial2.begin(HOST_BAUD, SERIAL_8N1, PIN_HOST_RX, PIN_HOST_TX);
  Serial1.begin(LIDAR_BAUD, SERIAL_8N1, PIN_LIDAR_RX, -1);
  enableLoopWDT();  // resets the MCU if loop() hangs (motors off at boot)

  char info[64];
  snprintf(info, sizeof(info), "I,%s,1,%s", FIRMWARE, BOARD);
  send_frame(info);
}

void loop() {
  static uint32_t next_ctrl = 0, next_tx = 0;
  const uint32_t now = millis();
  poll_host();
  poll_lidar();
  if ((int32_t)(now - next_ctrl) >= 0) {
    next_ctrl = now + CONTROL_PERIOD_MS;
    control_step(now, CONTROL_PERIOD_MS / 1000.0f);
  }
  if ((int32_t)(now - next_tx) >= 0) {
    next_tx = now + TELEMETRY_PERIOD_MS;
    send_telemetry(now);
  }
}
