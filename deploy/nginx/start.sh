#!/bin/sh
# Start nginx. HTTPS turns on only when a certificate exists, so a new server
# still starts on HTTP. Reloads every 6 hours to pick up renewed certificates.
CERT=/etc/letsencrypt/live/mrv.essprmsc.com/fullchain.pem
enable_https() {
    mkdir -p /etc/nginx/https-enabled
    if [ -f "$CERT" ]; then
        cp /etc/nginx/mrv/https.conf /etc/nginx/mrv/redirect.inc /etc/nginx/https-enabled/
    fi
}

enable_https
(
    while sleep 21600; do
        enable_https
        nginx -t -q && nginx -s reload
    done
) &
exec nginx -g 'daemon off;'
