#!/bin/sh
# Builds the vsftpd config for MODE=plain|explicit|implicit and starts it.
set -e
conf=/etc/vsftpd/vsftpd.conf
cp /etc/vsftpd/base.conf "$conf"
echo "pasv_min_port=${PASV_MIN:-30000}" >> "$conf"
echo "pasv_max_port=${PASV_MAX:-30009}" >> "$conf"
[ -n "$PASV_ADDRESS" ] && echo "pasv_address=$PASV_ADDRESS" >> "$conf"
case "$MODE" in
  explicit|implicit)
    cat >> "$conf" <<CONF
ssl_enable=YES
rsa_cert_file=/certs/server.crt
rsa_private_key_file=/certs/server.key
force_local_logins_ssl=YES
force_local_data_ssl=YES
ssl_tlsv1_2=YES
require_ssl_reuse=YES
CONF
    if [ "$MODE" = implicit ]; then
      echo "implicit_ssl=YES" >> "$conf"
      echo "listen_port=990" >> "$conf"
    fi
    ;;
esac
exec /usr/sbin/vsftpd "$conf"
