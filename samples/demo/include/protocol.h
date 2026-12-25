#ifndef STRUCTFILL_DEMO_PROTOCOL_H
#define STRUCTFILL_DEMO_PROTOCOL_H

#include <stddef.h>
#include <stdint.h>

typedef enum {
    PACKET_IDLE = 0,
    PACKET_PENDING,
    PACKET_DONE,
    PACKET_ERROR
} PacketStatus;

typedef struct {
    uint8_t major;
    uint8_t minor;
} ProtocolVersion;

typedef union {
    uint32_t raw;
    uint8_t bytes[4];
} RegisterValue;

typedef struct {
    ProtocolVersion version;
    uint16_t sequence;
    uint8_t payload[32];
    size_t payload_length;
    RegisterValue checksum;
    PacketStatus status;
    void *user_data;
} Packet;

#endif
