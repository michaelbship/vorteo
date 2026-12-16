### Fixes

- The Linux Node monitor keeps the desktop visible around its rounded corners on Wayland and other composited desktops.

## Maintenance review

The Linux tray checks the Cairo bindings before offering the panel. Composited windows clear the background before drawing. X11 desktops without a compositor keep the window shape mask.
