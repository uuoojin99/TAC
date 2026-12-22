FROM alpine:3.21
ARG SFTP=yes
RUN apk add --no-cache openssh openssh-sftp-server busybox-extras \
 && ssh-keygen -A \
 && adduser -D -s /bin/sh tester && echo "tester:tester-pass" | chpasswd \
 && adduser -D -s /bin/sh keyuser && sed -i "s/^keyuser:!/keyuser:*/" /etc/shadow \
 && mkdir -p /home/keyuser/.ssh && chmod 700 /home/keyuser/.ssh
# The key account works once keys/keyuser.pub exists (see keys/README.md).
COPY keys/ /tmp/keys/
RUN if [ -f /tmp/keys/keyuser.pub ]; then cp /tmp/keys/keyuser.pub /home/keyuser/.ssh/authorized_keys; fi \
 && touch /home/keyuser/.ssh/authorized_keys \
 && chown -R keyuser:keyuser /home/keyuser/.ssh && chmod 600 /home/keyuser/.ssh/authorized_keys \
 && sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config
# Jump host and port forwarding tests need these (sshd uses the first line it finds).
RUN for opt in AllowTcpForwarding AllowAgentForwarding; do \
      sed -i "s/^#\?$opt .*/$opt yes/" /etc/ssh/sshd_config; \
      grep -q "^$opt yes" /etc/ssh/sshd_config || sed -i "1i $opt yes" /etc/ssh/sshd_config; \
    done
RUN if [ "$SFTP" = "no" ]; then sed -i '/^Subsystem/d' /etc/ssh/sshd_config; fi
EXPOSE 22
CMD ["/usr/sbin/sshd", "-D", "-e"]
