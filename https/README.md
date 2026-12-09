# Local TLS

For HTTPS on a LAN, use a reverse proxy and an operator-managed certificate.
Install the CA certificate in browser trust stores and set
`NODE_EXTRA_CA_CERTS` to the CA certificate path for the Builder and CLI
processes before they start. Keep private keys in ignored local files.

Vite also accepts `BUILDER_TLS_CERT` and `BUILDER_TLS_KEY` for direct HTTPS.
Use a certificate covering the Builder host and its project subdomains.
If you use `wstd.dev`, configure your own DNS or hosts mapping and a certificate
trusted by all clients for the hostnames you use.
