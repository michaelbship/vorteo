### Maintenance

- Point the Factory policy editor's change list at the instruction review's line helper, which replaced the old changed-lines helper.

## Maintenance review

Part of the merge of `main`. `policyDiff` now reads `reviewInstructionLines` and keeps only added and removed lines, so `main` keeps typechecking. For two non-empty texts the policy editor shows the same changes as before. One difference: an empty side has no lines, so clearing the draft lists only the removed lines, without the blank added row the old helper produced; the editor still refuses to save empty JSON. No other caller of the removed helper remains. The Factory policy editor's existing test covers the non-empty case. Customizations inventory and README are unchanged.
