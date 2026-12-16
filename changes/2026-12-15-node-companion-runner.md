### Maintenance

- Build the Mac Node menu bar app on an Intel runner to avoid Apple silicon queue delays. Releases still target both Intel and Apple silicon Macs.

## Maintenance review

The previous release published the Node without the prebuilt Mac app after the hosted Apple silicon job went unclaimed. The menu bar build now uses the Intel runner with the same two Swift targets. Signature checks and companion installation policy are unchanged.
