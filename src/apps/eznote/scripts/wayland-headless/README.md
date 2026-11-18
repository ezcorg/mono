# eznote under a headless Wayland compositor

The scripts mission 9's E3 used to see eznote on Wayland without a GPU
or a seat: sway 1.12 with wlroots' headless backend and the pixman
renderer, `grim` for the picture. They are kept as they were run on the
agent's NixOS VM, so three things are that machine's and must be
changed elsewhere: the store paths of `sway` and `grim` in `session.sh`
(there: `nix shell nixpkgs#sway nixpkgs#grim`), and Mesa's EGL vendor
file in `case.sh` (`__EGL_VENDOR_LIBRARY_FILENAMES`: without it WebKitGTK
stops with "Could not create default EGL display: EGL_BAD_PARAMETER",
which is what the final pass met with only the X11 variables set).

    ./session.sh sway &                      # the compositor, blocks
    ./case.sh hypr <path to eznote> XDG_CURRENT_DESKTOP=Hyprland
    ./case.sh plain <path to eznote> XDG_CURRENT_DESKTOP=Hyprland EZNOTE_DECORATIONS=plain
    ./case.sh flag <path to eznote> XDG_CURRENT_DESKTOP=KDE -- --decorations bare

Each case writes `<name>.log` (the app's stderr: the mode it chose and
why) and `<name>.png`. `GSETTINGS_SCHEMA_DIR` points at a `schemas`
directory beside the scripts (GNOME's `org.gnome.desktop.wm.preferences`
and a stand-in for a distribution's per-desktop override), which is how
"only the Close on Hyprland" was reproduced; that directory is not kept
here. No pointer input reaches the app this way: nothing was clicked.
