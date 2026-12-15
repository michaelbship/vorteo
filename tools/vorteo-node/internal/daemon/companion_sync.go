package daemon

import (
	"context"
	"log"
	"os"
	"runtime"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/updater"
)

// reconcileUpdateThenSyncCompanion runs boot reconciliation unchanged, then, strictly after it
// returns, brings the menu bar or tray app in line with a daemon update that reconciliation
// recorded as applied.
func (d *NodeDaemon) reconcileUpdateThenSyncCompanion(ctx context.Context) {
	d.reconcilePendingUpdateOnBoot(ctx)
	d.syncCompanionAfterReconcile()
}

// syncCompanionAfterReconcile acts only on a terminal outcome: last-update.json naming this
// running version as applied, with no pending marker left. It takes no update lock except to
// read last-update.json, which the decision lock governs; the swap itself runs outside it. It is
// never part of the daemon's health decision and cannot fail or undo an update. An attempt is
// handled once, and a machine without the companion app never gets one.
func (d *NodeDaemon) syncCompanionAfterReconcile() {
	stateDir := d.Store.Root
	if _, err := updater.LoadPendingTransition(stateDir); err == nil {
		return // still pending: not a terminal outcome
	}
	var last updater.ApplyResult
	var loadErr error
	if lockErr := withUpdateDecisionLock(stateDir, func() error {
		last, loadErr = updater.LoadLastUpdate(stateDir)
		return nil
	}); lockErr != nil || loadErr != nil {
		return
	}
	if last.AttemptID == "" || last.RolledBack || last.Error != "" || last.NewVersion != BuildVersion {
		return
	}
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return
	}
	rec := updater.ApplyStagedCompanion(runtime.GOOS, stateDir, homeDir, last.NewVersion, last.AttemptID, nil)
	if rec.State == "failed" {
		log.Printf("warning: companion app not updated for %s: %s", last.NewVersion, rec.Note)
	}
}
