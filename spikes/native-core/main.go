// Package main provides the M1-002 scalar and session build probes.
package main

/*
#include <stdint.h>
*/
import "C"

// PpGoAdd covers the full int32_t input range without overflow.
// It transfers no pointers or ownership across the C ABI.
//
//export PpGoAdd
func PpGoAdd(a, b C.int32_t) C.int64_t {
	return C.int64_t(a) + C.int64_t(b)
}

func main() {}
