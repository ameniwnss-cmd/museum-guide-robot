#pragma once

#include <MuseumLink.h>

#include "secrets.h"

inline museum::LinkConfig deviceConfig() {
  return {
      DEVICE_KIND,  DEVICE_ID,     FIRMWARE_VERSION, WIFI_SSID,     WIFI_PASSWORD,
      MQTT_HOST,    MQTT_PORT,     MQTT_TLS != 0,    MQTT_USERNAME, MQTT_PASSWORD,
  };
}
