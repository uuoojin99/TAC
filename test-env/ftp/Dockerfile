FROM alpine:3.21
RUN apk add --no-cache vsftpd \
 && adduser -D -s /bin/sh tester && echo "tester:tester-pass" | chpasswd \
 && mkdir -p /var/run/vsftpd/empty
COPY vsftpd.conf /etc/vsftpd/base.conf
COPY start.sh /start.sh
RUN chmod +x /start.sh
CMD ["/start.sh"]
