//go:build darwin && !cgo

package sys

import (
	"os/exec"
	"strconv"
	"strings"
)

// MeasureProcessGroup sums RSS bytes and CPU seconds across all processes in pgid
// using a single batched `/bin/ps` invocation (instead of spawning ps per child PID).
func MeasureProcessGroup(pgid int) ProcessTreeUsage {
	if pgid <= 0 {
		return ProcessTreeUsage{}
	}
	out, err := exec.Command("/bin/ps", "-eo", "pgid=,rss=,time=").Output()
	if err != nil {
		return ProcessTreeUsage{}
	}
	return parseBatchedDarwinPS(string(out), pgid)
}

func parseBatchedDarwinPS(raw string, pgid int) ProcessTreeUsage {
	var usage ProcessTreeUsage
	target := strconv.Itoa(pgid)
	for _, line := range strings.Split(raw, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 || fields[0] != target {
			continue
		}
		rssKiB, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			continue
		}
		usage.RSSBytes += rssKiB * 1024
		usage.CPUTimeSec += parsePSTime(fields[2])
		usage.ProcCount++
	}
	return usage
}

func parsePSTime(s string) float64 {
	parts := strings.Split(s, ":")
	if len(parts) == 2 {
		m, _ := strconv.ParseFloat(parts[0], 64)
		sec, _ := strconv.ParseFloat(parts[1], 64)
		return m*60 + sec
	}
	if len(parts) == 3 {
		h, _ := strconv.ParseFloat(parts[0], 64)
		m, _ := strconv.ParseFloat(parts[1], 64)
		sec, _ := strconv.ParseFloat(parts[2], 64)
		return h*3600 + m*60 + sec
	}
	return 0
}
