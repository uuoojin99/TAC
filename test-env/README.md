# 테스트 서버

VMware 같은 Linux VM(Docker 설치)에서 띄우는 테스트 서버입니다. 인터넷에 열지 마세요.

```sh
cd test-env
./make-cert.sh 192.168.0.50      # VM 주소. FTPS 인증서를 만든다
cp ~/keyuser.pub ssh/keys/       # 키 계정용 공개 키 (ssh/keys/README.md)
docker compose up -d --build
```

| 서버           | 주소                                                              | 확인할 것               |
| -------------- | ----------------------------------------------------------------- | ----------------------- |
| SSH + SFTP     | `tester@VM:2222` (비밀번호 `tester-pass`), `keyuser@VM:2222` (키) | 터미널, 파일 패널(SFTP) |
| SSH, SFTP 없음 | `tester@VM:2223`                                                  | 파일 패널이 SCP로 동작  |
| FTP (평문)     | `ftp://tester@VM:2121`                                            | 평문 경고, 목록·전송    |
| FTPS 명시적    | `ftps://tester@VM:2122`                                           | 인증서 검증, 전송       |
| FTPS 암시적    | 세션 편집에서 "FTPS (암시적 TLS)", 포트 2990                      | 인증서 검증, 전송       |

FTPS는 인증서를 항상 검증합니다. `make-cert.sh`가 만든 `certs/test-ca.crt`를 PC의 **현재 사용자 → 신뢰할 수 있는 루트 인증 기관**(certmgr.msc)에 넣고, 테스트가 끝나면 지우세요. 넣지 않으면 연결이 "보안 연결(TLS)에 실패"로 막히는 것이 정상입니다.

패시브 모드 포트는 30000–30029입니다. VM이 NAT 뒤에 있으면 `docker-compose.yml`의 FTP 서비스에 `PASV_ADDRESS: <PC에서 보이는 VM 주소>`를 넣으세요.
