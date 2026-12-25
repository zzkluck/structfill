#ifndef STRUCTFILL_DEMO_DEVICE_H
#define STRUCTFILL_DEMO_DEVICE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "protocol.h"

typedef struct {
    const char *vendor;
    const char *model;
} Identity;

typedef struct {
    uint16_t year;
    uint8_t month;
    uint8_t day;
} Date;

typedef struct {
    Identity identity;
    uint32_t serial;
    double calibration;
    int *samples;
    size_t sample_capacity;
    bool enabled;
    PacketStatus state;
    void (*on_state_change)(int old_state, int new_state);
    Date commissioned;
    Packet last_packet;
} Device;

#endif
