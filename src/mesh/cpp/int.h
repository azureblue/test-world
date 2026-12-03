#pragma once
typedef unsigned int uint;
typedef unsigned int uint32;
typedef int int32;
typedef unsigned long long uint64;
typedef long long int64;
static_assert(sizeof(uint) == 4, "uint must be 32-bit");
static_assert(sizeof(uint32) == 4, "uint32 must be 32-bit");
static_assert(sizeof(int) == 4, "int must be 32-bit");
static_assert(sizeof(int32) == 4, "int32 must be 32-bit");
static_assert(sizeof(uint64) == 8, "uint64 must be 64-bit");
static_assert(sizeof(int64) == 8, "int64 must be 64-bit");
typedef unsigned char uint8;
static_assert(sizeof(uint8) == 1, "uint8 must be 8-bit");
typedef unsigned short uint16;
static_assert(sizeof(uint16) == 2, "uint16 must be 16-bit");
