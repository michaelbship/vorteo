//go:build darwin && cgo

package sys

/*
#include <libproc.h>
#include <mach/mach_time.h>
#include <sys/resource.h>

static int vorteo_pid_rusage(int pid, uint64_t *rss_bytes, uint64_t *cpu_ns) {
    struct rusage_info_v4 ri;
    if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&ri) != 0) {
        return -1;
    }
    *rss_bytes = ri.ri_phys_footprint;
    mach_timebase_info_data_t tb;
    mach_timebase_info(&tb);
    uint64_t ticks = ri.ri_user_time + ri.ri_system_time;
    if (tb.denom > 0) {
        *cpu_ns = (ticks / tb.denom) * tb.numer + ((ticks % tb.denom) * tb.numer) / tb.denom;
    } else {
        *cpu_ns = ticks;
    }
    return 0;
}
*/
import "C"

// MeasureProcessGroup sums physical memory footprint and CPU time across all processes in pgid.
func MeasureProcessGroup(pgid int) ProcessTreeUsage {
	pids := listGroupPIDs(pgid)
	var usage ProcessTreeUsage
	for _, pid := range pids {
		rss, cpuSec, ok := pidRusage(pid)
		if ok {
			usage.RSSBytes += rss
			usage.CPUTimeSec += cpuSec
			usage.ProcCount++
		}
	}
	return usage
}

// pidRusage returns physical memory footprint (bytes) and CPU time (seconds) for pid.
// Uses mach_timebase_info (125/3 on Apple Silicon) to convert Mach ticks accurately.
func pidRusage(pid int) (rssBytes int64, cpuSec float64, ok bool) {
	var rss C.uint64_t
	var cpuNS C.uint64_t
	if C.vorteo_pid_rusage(C.int(pid), &rss, &cpuNS) != 0 {
		return 0, 0, false
	}
	return int64(rss), float64(cpuNS) / 1e9, true
}
