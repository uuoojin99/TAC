#!/bin/sh
# Makes a throwaway test CA and a server certificate for the FTPS servers.
# Usage: ./make-cert.sh <name-or-ip the PC uses to reach the VM>
# Then import certs/test-ca.crt on the PC into "Current User > Trusted Root
# Certification Authorities" (certmgr.msc) and remove it after testing.
set -e
name="${1:?give the VM's host name or IP address}"
mkdir -p certs && cd certs
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=TAC test CA" \
  -keyout test-ca.key -out test-ca.crt
case "$name" in
  *[!0-9.]*) san="DNS:$name" ;;
  *) san="IP:$name" ;;
esac
openssl req -newkey rsa:2048 -nodes -subj "/CN=$name" -keyout server.key -out server.csr
printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$san" > ext.cnf
openssl x509 -req -in server.csr -CA test-ca.crt -CAkey test-ca.key -CAcreateserial \
  -days 30 -extfile ext.cnf -out server.crt
chmod 644 server.key
rm -f server.csr ext.cnf
echo "certs/test-ca.crt is the CA to trust on the PC."
