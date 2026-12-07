# Only the domain: the certificate doesn't cover the bare IP address.
if ($host = mrv.essprmsc.com) {
    return 302 https://mrv.essprmsc.com$request_uri;
}
