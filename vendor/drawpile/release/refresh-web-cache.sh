#!/bin/sh
set -eu

# Worker responses must carry the same isolation policy as the document.
# Revise every asset URL when the client or nginx policy changes so that a CDN
# cannot serve workers cached before cross-origin isolation was enabled.
index=/usr/share/nginx/html/drawpile/index.html
revision=$(cat /etc/nginx/conf.d/default.conf "$index" | sha256sum | cut -d ' ' -f 1)
sed -i -E \
    -e "s/(data-cachebuster=\")[^\"]*/\1$revision/" \
    -e "s/(\?cachebuster=)[^\"&]*/\1$revision/g" \
    "$index"
# The mutable compatibility entry changes after asset versioning. Its compressed
# response must contain those same bytes; immutable release directories are untouched.
gzip -n -9 -c "$index" > "$index.gz"
