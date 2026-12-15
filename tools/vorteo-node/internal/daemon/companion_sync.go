package daemon

import (
	"context"
	"fmt"
	"log"
	"os"
	"runtime"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/updater"
)

// reconcileUpdateThenSyncCompanion runs boot reconciliation unchanged, then, strictly after it
// returns, brings the menu bar app in line with a daemon update that reconciliation recorded as
// applied.
func (d *NodeDaemon) reconcileUpdateThenSyncCompanion(ctx context.Context) {
	d.reconcilePendingUpdateOnBoot(ctx)
	d.syncCompanionAfterReconcile()
}

// confirmedUpdateForCompanion returns the daemon update the companion may now follow, or false.
// It is the whole gate: a terminal outcome only (no pending marker), recorded as applied (an
// attempt ID, no error, not rolled back), for the version this daemon is running. It takes no
// update lock except to read last-update.json, which the decision lock governs.
func confirmedUpdateForCompanion(stateDir string) (updater.ApplyResult, bool) {
	if _, err := updater.LoadPendingTransition(stateDir); err == nil {
		return updater.ApplyResult{}, false
	}
	var last updater.ApplyResult
	var loadErr error
	if lockErr := withUpdateDecisionLock(stateDir, func() error {
		last, loadErr = updater.LoadLastUpdate(stateDir)
		return nil
	}); lockErr != nil || loadErr != nil {
		return updater.ApplyResult{}, false
	}
	if last.AttemptID == "" || last.RolledBack || last.Error != "" {
		return updater.ApplyResult{}, false
	}
	// Compared last, and only for an applied update, like boot reconciliation's own check.
	if last.NewVersion != BuildVersion {
		return updater.ApplyResult{}, false
	}
	return last, true
}

// syncCompanionAfterReconcile is never part of the daemon's health decision and cannot fail or
// undo an update. The swap runs outside every update lock. A panic in it must not take down a
// daemon that has just been confirmed, nor repeat on every start: it is recovered and recorded
// against the attempt, which marks the attempt handled.
func (d *NodeDaemon) syncCompanionAfterReconcile() {
	stateDir := d.Store.Root
	last, ok := confirmedUpdateForCompanion(stateDir)
	if !ok {
		return
	}
	defer func() {
		if r := recover(); r != nil {
			log.Printf("warning: companion app sync for %s panicked: %v", last.NewVersion, r)
			_ = updater.SaveCompanionSync(stateDir, updater.CompanionSyncRecord{
				AttemptID:     last.AttemptID,
				TargetVersion: last.NewVersion,
				State:         "failed",
				Note:          fmt.Sprintf("companion app sync stopped unexpectedly: %v", r),
				Retried:       true,
				UpdatedAt:     time.Now().Unix(),
			})
		}
	}()
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return
	}
	rec := d.applyCompanion(runtime.GOOS, stateDir, homeDir, last.NewVersion, last.AttemptID)
	if rec.State == "failed" {
		log.Printf("warning: companion app not updated for %s: %s", last.NewVersion, rec.Note)
	}
}

// applyCompanion is updater.ApplyStagedCompanion unless a test replaced it.
func (d *NodeDaemon) applyCompanion(goos, stateDir, homeDir, version, attemptID string) updater.CompanionSyncRecord {
	if d.companionApplyFn != nil {
		return d.companionApplyFn(goos, stateDir, homeDir, version, attemptID)
	}
	return updater.ApplyStagedCompanion(goos, stateDir, homeDir, version, attemptID, nil)
}
