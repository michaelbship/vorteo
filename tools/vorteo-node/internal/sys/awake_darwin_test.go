//go:build darwin

package sys

import "testing"

func TestParseDarwinPMSetCustom(t *testing.T) {
	sample := `Battery Power:
 sleep                1
 powernap             1
AC Power:
 displaysleep         30
 powernap             1
 sleep                0
`
	min, disabled, nap := ParseDarwinPMSetCustom(sample)
	if min != 0 || !disabled || !nap {
		t.Fatalf("got min=%d disabled=%v nap=%v, want 0/true/true", min, disabled, nap)
	}

	sample2 := `AC Power:
 sleep                15
 powernap             0
`
	min2, disabled2, nap2 := ParseDarwinPMSetCustom(sample2)
	if min2 != 15 || disabled2 || nap2 {
		t.Fatalf("got min=%d disabled=%v nap=%v, want 15/false/false", min2, disabled2, nap2)
	}
}

func TestParseDarwinPMSetAssertions(t *testing.T) {
	sample := `Assertion status system-wide:
   PreventSystemSleep             1
Listed by owning process:
   pid 11971(caffeinate): [0x000bd15d00078838] 00:00:01 PreventSystemSleep named: "caffeinate command-line tool"
	Details: caffeinate asserting on behalf of Process ID 45964
   pid 553(coreaudiod): [0x000bcc15000197db] 00:21:19 PreventUserIdleSystemSleep named: "audio"
   pid 888(backupd): [0x000bcc15000197dc] 00:02:00 PreventSystemSleep named: "backup"
`
	// Our caffeinate child is excluded; backupd (PreventSystemSleep) and coreaudiod
	// (PreventUserIdleSystemSleep) both count as other holders.
	verified, ext := ParseDarwinPMSetAssertions(sample, 11971)
	if !verified || len(ext) != 2 || ext[0] != "coreaudiod" || ext[1] != "backupd" {
		t.Fatalf("got verified=%v ext=%v, want true/[coreaudiod backupd]", verified, ext)
	}
	verified2, ext2 := ParseDarwinPMSetAssertions(sample, 99999)
	if verified2 || len(ext2) != 3 {
		t.Fatalf("got verified=%v ext=%v, want false and 3 holders", verified2, ext2)
	}
}

func TestParseDarwinPMSetSleepDisabled(t *testing.T) {
	if ParseDarwinPMSetSleepDisabled("System-wide power settings:\n SleepDisabled\t\t0\nCurrently in use:\n sleep 0\n") {
		t.Fatal("SleepDisabled 0 parsed as disabled")
	}
	if !ParseDarwinPMSetSleepDisabled("System-wide power settings:\n SleepDisabled\t\t1\n") {
		t.Fatal("SleepDisabled 1 not detected")
	}
}
