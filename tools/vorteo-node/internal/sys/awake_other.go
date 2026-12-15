//go:build !darwin

package sys

// AwakeController is a no-op stub on non-macOS platforms.
type AwakeController struct{}

// NewAwakeController returns a no-op AwakeController.
func NewAwakeController() *AwakeController { return &AwakeController{} }

// SetActive is a no-op outside macOS.
func (a *AwakeController) SetActive(bool) bool { return false }

// Active always returns false outside macOS.
func (a *AwakeController) Active() bool { return false }
