//go:build darwin

package sys

import "testing"

func TestParseDarwinPMSetBatt(t *testing.T) {
	acLaptop := `Now drawing from 'AC Power'
 -InternalBattery-0 (id=24248419)	76%; charging; 0:50 remaining present: true`
	got := ParseDarwinPMSetBatt(acLaptop)
	if !got.HasBattery || got.OnBattery || got.BatteryPercent != 76 {
		t.Fatalf("AC laptop parse mismatch: %+v", got)
	}

	battLaptop := `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=24248419)	42%; discharging; 3:15 remaining present: true`
	got = ParseDarwinPMSetBatt(battLaptop)
	if !got.HasBattery || !got.OnBattery || got.BatteryPercent != 42 {
		t.Fatalf("battery laptop parse mismatch: %+v", got)
	}

	desktop := `Now drawing from 'AC Power'`
	got = ParseDarwinPMSetBatt(desktop)
	if got.HasBattery || got.OnBattery || got.BatteryPercent != -1 {
		t.Fatalf("desktop parse mismatch: %+v", got)
	}
}
