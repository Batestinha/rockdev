# Rockdev's shared response headers: cross-origin isolation for the embedded Drawpile editor and Cesium's module Workers.
# nginx drops EVERY server-level add_header in a location that sets one of its own, so the server block and each such
# location include this one file and cannot drift apart (e7, 2026-11-22). Installed outside conf.d, so it is never loaded
# at http level.
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Cross-Origin-Embedder-Policy "require-corp" always;
add_header Cross-Origin-Resource-Policy "same-origin" always;
add_header Permissions-Policy 'cross-origin-isolated=(self "https://rockdevdraw.topomare.de")' always;
