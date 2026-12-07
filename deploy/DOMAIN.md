# Production domain — MRV System

| | |
|---|---|
| **Production URL** | https://mrv.essprmsc.com |
| **VM IP** | `101.50.87.168` |
| **Platform ops** | [essprmsc-platform](https://github.com/YOUR_ORG/essprmsc-platform) |

## HTTPS

A Let's Encrypt certificate, renewed automatically by the `certbot` container.
nginx turns HTTPS on by itself once the certificate exists (`deploy/nginx/start.sh`).

Needs ports 80 and 443 open and DNS pointing at the VM. First issue only:

```bash
docker compose --env-file .env.docker up -d
docker compose --env-file .env.docker run --rm --entrypoint certbot certbot \
  certonly --webroot -w /var/www/certbot -d mrv.essprmsc.com \
  --agree-tos --register-unsafely-without-email --non-interactive
docker compose --env-file .env.docker restart nginx
```

In `.env.docker` (both origins, because `http://` pages may still be open):

```env
PUBLIC_ORIGIN=https://mrv.essprmsc.com,http://mrv.essprmsc.com
PASSWORD_RESET_FRONTEND_URL=https://mrv.essprmsc.com
```

Pages redirect to HTTPS. `http://mrv.essprmsc.com/api` must stay on until every
operator uses an app built with `https://` in `MobileOperator/src/config/env.ts`.

Check the certificate and test renewal:

```bash
docker exec prmsc-certbot certbot certificates
docker exec prmsc-certbot certbot renew --dry-run
```
