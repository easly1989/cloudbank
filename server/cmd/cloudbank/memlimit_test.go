package main

import "testing"

func TestCgroupLimit(t *testing.T) {
	for in, want := range map[string]int64{
		"536870912\n":         536870912, // 512 MiB, v2
		"max\n":               0,         // v2, no limit
		"9223372036854771712": 0,         // v1, no limit
		"":                    0,
		"garbage":             0,
	} {
		got, ok := cgroupLimit(in)
		if got != want || ok != (want > 0) {
			t.Errorf("cgroupLimit(%q) = %d, %v; want %d", in, got, ok, want)
		}
	}
}
