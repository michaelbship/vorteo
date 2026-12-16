//go:build darwin

package sys

import (
	"strings"
	"testing"
)

func TestParseDarwinPMSetBatt(t *testing.T) {
	acLaptop := `Now drawing from 'AC Power'
 -InternalBattery-0 (id=24248419)	76%; charging; 0:50 remaining present: true`
	got := ParseDarwinPMSetBatt(acLaptop)
	if !got.HasBattery || got.OnBattery || got.BatteryPercent != 76 || got.ChargeState != "charging" {
		t.Fatalf("AC laptop parse mismatch: %+v", got)
	}

	held := `Now drawing from 'AC Power'
 -InternalBattery-0 (id=24248419)	85%; AC attached; not charging present: true`
	got = ParseDarwinPMSetBatt(held)
	if !got.HasBattery || got.NodePower(false).Source != "ac" || got.Unknown || got.BatteryPercent != 85 || got.ChargeState != "not_charging" {
		t.Fatalf("AC at charge limit: %+v", got)
	}

	battLaptop := `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=24248419)	42%; discharging; 3:15 remaining present: true`
	got = ParseDarwinPMSetBatt(battLaptop)
	if !got.HasBattery || !got.OnBattery || got.BatteryPercent != 42 || got.ChargeState != "discharging" {
		t.Fatalf("battery laptop parse mismatch: %+v", got)
	}

	desktop := `Now drawing from 'AC Power'`
	got = ParseDarwinPMSetBatt(desktop)
	if got.HasBattery || got.OnBattery || got.BatteryPercent != -1 {
		t.Fatalf("desktop parse mismatch: %+v", got)
	}
}

// A unit generated for a service under another label must name that label and tell the daemon
// its own label; otherwise loading it would replace the default service, and the daemon it runs
// would restart and update the default one.
func TestRenderServiceUnitCarriesACustomLabel(t *testing.T) {
	spec := ServiceSpec{BinaryPath: "/tmp/vn/current", StateDir: "/tmp/vn"}
	t.Setenv("VORTEO_NODE_SERVICE_LABEL", "")
	unit, err := RenderServiceUnit(spec)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(unit, "<key>Label</key><string>com.terranlabs.vorteo.node</string>") ||
		strings.Contains(unit, "VORTEO_NODE_SERVICE_LABEL") {
		t.Fatalf("default unit changed:\n%s", unit)
	}
	t.Setenv("VORTEO_NODE_SERVICE_LABEL", "com.example.vorteo.node.second")
	unit, err = RenderServiceUnit(spec)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(unit, "<key>Label</key><string>com.example.vorteo.node.second</string>") ||
		!strings.Contains(unit, "<key>VORTEO_NODE_SERVICE_LABEL</key><string>com.example.vorteo.node.second</string>") ||
		strings.Contains(unit, "<string>com.terranlabs.vorteo.node</string>") {
		t.Fatalf("custom label not carried:\n%s", unit)
	}
}
