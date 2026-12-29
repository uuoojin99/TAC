# CLAUDE.md

윈도우용 통합 원격 접속 프로그램. 하나의 앱에서 여러 원격 세션, 파일 전송, 편의·보안 기능을 제공한다. 무료로 배포하고 최종 배포처는 공개 GitHub Releases다(MIT 라이선스). 코드 서명·winget은 나중에. 진행 상황은 [docs/ROADMAP.md](docs/ROADMAP.md)에 있다.

## 지원 범위

- 터미널: SSH, 로컬 셸(PowerShell·cmd·WSL), Telnet, 시리얼(COM)
- 파일: SFTP, SCP, FTP, FTPS
- 세션 관리(폴더·태그 트리, 검색, 탭, 분할, 동시 입력), 파일 사이드 패널(현재 경로 추적, 전송 대기열), 스니펫·매크로·히스토리, 자격 증명 암호화·SSH 키·에이전트·호스트 키 검증·점프 호스트·포트 포워딩

## 기술 스택 (확정)

Tauri 2 · Rust + tokio · React + TypeScript + Vite · xterm.js(fit, search, webgl) · react-i18next(ko, en). 윈도우 MSVC 툴체인에서 개발한다.

후보 크레이트(추가 전 버전·유지보수·라이선스 확인): russh, russh-sftp, portable-pty, serialport, suppaftp, argon2, chacha20poly1305, zeroize, keyring, rusqlite. Telnet은 필요하면 최소 옵션 협상(ECHO, SGA, NAWS, TTYPE)을 직접 구현한다.

## 아키텍처 원칙

1. 프로토콜은 두 추상화 뒤에 둔다. 새 프로토콜은 구현체만 추가하고 UI는 고치지 않는다.
   - `TerminalTransport`: 비동기 읽기·쓰기, resize, close, 상태 이벤트. (SSH, 로컬 셸, Telnet, 시리얼)
   - `FileProvider`: list, stat, 읽기·쓰기 스트림, mkdir, rename, delete, chmod(지원 시) + 기능 플래그. (SFTP, SCP, FTP, FTPS)
2. 비밀(비밀번호, 개인 키, 패스프레이즈, 마스터 키)은 Rust 안에만 둔다. 프런트엔드는 세션 ID와 표시용 정보만 다룬다. 쓴 비밀은 `zeroize`로 지운다.
3. 명령은 Tauri command, 입력값은 Rust에서 검증. 터미널 데이터는 세션별 이벤트·채널로 스트리밍하고 버퍼링·배압을 처리한다. capability는 최소 범위로만 연다.

## 폴더 구조

```
src-tauri/src/
  transport/   터미널 프로토콜. mod.rs(trait), local.rs(ConPTY), shells.rs(셸 감지), ssh.rs(russh), agent.rs, forward.rs(포트 포워딩·SOCKS), keys.rs(키 파일), telnet.rs, serial.rs
  files/       파일 프로토콜. mod.rs(FileProvider trait·경로 도우미), sftp.rs(russh-sftp), scp.rs, ftp.rs(suppaftp), transfer.rs(진행률·취소·이어받기)
  vault/       암호화 저장소. mod.rs(Vault), crypto.rs(Argon2id·XChaCha20), keystore.rs(자격 증명 관리자), backup.rs
  session/     실행 중인 세션(manager.rs), 출력 흐름 제어(flow.rs), 인코딩(codec.rs), 출력 기록(log.rs), 저장 세션(store.rs), 가져오기(import.rs), 히스토리(history.rs), 스니펫(snippets.rs)
  commands/    Tauri command. 입력 검증은 여기서
  error.rs     프런트로 보내는 오류 (code + detail). 프런트가 code를 번역해서 보여 준다
  diag.rs      앱 로그(tracing 수집기, 메모리 5000줄 + logs/tac.log 1MiB 교체)와 진단 로그 내보내기(비밀 가림)
src-tauri/capabilities/  창별 권한. 새 command는 build.rs COMMANDS와 여기 allow-* 둘 다 추가
src/
  components/  공용 UI
  features/    terminal, workspace(탭·분할), keybindings, settings, diag(진단 로그), ssh, sessions(사이드바·편집), vault, updates, line(Telnet·시리얼), files(파일 패널), snippets(스니펫·매크로·히스토리)
  i18n/        i18n 초기화와 locales/{ko,en}.json
  lib/
test-env/      테스트 서버 docker compose (SSH, SFTP 없는 SSH, FTP, FTPS 명시적·암시적). VM에서 실행
docs/
```

## 터미널 데이터 흐름

- 출력: transport → (bounded mpsc) → session pump → 세션별 Tauri Channel(바이너리) → xterm.write
- 배압: 프런트가 xterm에 그린 바이트를 `terminal_ack`로 알린다. 미확인 512KiB 초과 시 pump가 멈추고 128KiB 이하에서 재개. pump가 멈추면 PTY 읽기도 막힌다.
- 입력: 프런트 InputQueue가 순서대로 하나씩 `terminal_write`. 입력 내용은 로그에 남기지 않는다.
- 인코딩(`session/codec.rs`, encoding_rs): 세션마다 UTF-8·EUC-KR·Shift_JIS·GB18030·Big5·Windows-1252. pump가 출력을 UTF-8로 바꾸고(글자가 읽기 사이에 잘려도 이어 붙임) `terminal_write` 입력을 세션 인코딩으로 바꾼다(못 담는 글자는 `?`). 열 때 `encoding` 인자, 연결 중에는 `terminal_set_encoding`(상태 표시줄의 인코딩 버튼). 저장 세션의 `encoding`(UTF-8이면 비움, Rust에서 목록 검사). 로컬 셸은 항상 UTF-8.
- 출력 기록(`session/log.rs`): `terminal_log_start(sessionId, name)`이 `문서\TAC\logs\<이름>_<시각>.log`를 새로 만든다(이름은 Rust에서 정리, 있으면 ` (2)`). pump가 디코딩한 출력에서 제어 시퀀스를 빼고 쓴다. 암호화하지 않는다(화면에 안내). 우클릭 메뉴, 저장 세션 `logOutput`(연결하면 자동), 다시 연결하면 새 파일로 이어서. 상태 표시줄 빨간 점 → `terminal_log_folder`(탐색기).
- 셸 실행 파일 경로는 Rust에만 있다. 프런트는 셸 ID만 보낸다.
- ConPTY는 시작할 때 커서 위치 요청(`ESC[6n`)을 보내고 응답을 기다린다. xterm.js가 응답하므로 앱에선 문제없고, 테스트에서는 직접 응답해야 한다.

## SSH

- russh는 `default-features = false`에 `ring` 암호 모듈을 쓴다(aws-lc-rs는 윈도우에서 CMake·NASM이 필요).
- 연결 중 사용자에게 물을 것(새 호스트 키, 비밀번호, 패스프레이즈, keyboard-interactive)은 `Prompter`로 묻는다. Tauri에서는 `ssh_open`의 `on_prompt` 채널로 질문을 보내고 `ssh_prompt_answer`·`ssh_prompt_cancel`로 답을 받는다. 답이 없으면 10분 뒤 취소.
- 답으로 온 비밀은 `Zeroizing<String>`으로 감싸고 로그에 남기지 않는다. 프런트는 비밀 입력칸을 비제어 input으로 두고 보낸 뒤 바로 비운다. 연결 정보(`SshTarget`)에는 비밀이 없다.
- 호스트 키는 앱 데이터 폴더의 `known_hosts`(OpenSSH 형식)에 저장한다. 처음이면 지문(SHA256)을 보여 주고 확인을 받고, 다르면 `host_key_changed`로 연결을 막는다.
- 연결이 끊기면 `TransportEvent::Disconnected` → `SessionEvent::Disconnected`. 화면은 "다시 연결" 버튼을 보인다. keepalive 30초, 3번 응답 없으면 끊김.

## 고급 SSH

- 점프 호스트: `SshOptions.jumps`는 저장된 SSH 세션 ID 목록(최대 5, 자기 자신·중복 불가). 각 단계는 그 세션의 인증과 저장 비밀을 쓰고 호스트 키도 따로 확인한다. 앞 단계의 `direct-tcpip` 채널 위에 다음 SSH를 연다(`connect_stream`). 앞 단계 연결은 마지막 연결이 끝날 때 함께 끊는다.
- 에이전트(`transport/agent.rs`): Windows OpenSSH 파이프 `\\.\pipe\openssh-ssh-agent` → Pageant 순. 인증 방식 `agent`는 키를 5개까지 시도. 에이전트 포워딩은 세션별 선택(기본 꺼짐, 편집 창에 경고), 켠 연결만 서버의 agent 채널을 받는다.
- 포트 포워딩(`transport/forward.rs`, `commands/forward.rs`): 로컬·SOCKS(SOCKS5 무인증·SOCKS4/4a, CONNECT만)는 이 PC에서 listen, 원격은 `tcpip_forward` + 핸들러가 요청한 주소만 받는다. 저장된 포워딩은 연결할 때 시작하고 실패해도 연결은 유지(목록에 이유 표시). 터미널을 닫으면 모두 멈춘다. 실행 중 목록은 터미널 우클릭 → 포트 포워딩.
- 키(`transport/keys.rs`): `~/.ssh`의 `x.pub` + `x` 쌍을 목록으로 보인다(공개 키만 프런트로). 생성은 Ed25519·RSA(4096), 패스프레이즈가 있으면 OpenSSH 형식 암호화, 기존 파일은 덮어쓰지 않는다(`create_new`). 서버 등록은 터미널의 연결에서 `authorized_keys`에 한 번만 추가하는 셸 명령.

## Telnet·시리얼

- Telnet은 직접 구현(`transport/telnet.rs`): ECHO·SGA는 서버 것만 받고, NAWS·TTYPE(`XTERM-256COLOR`)·SGA는 우리가 한다. 나머지는 거절. 상태가 바뀔 때만 답해 협상이 돌지 않게 한다. 보내는 IAC는 두 번, Enter(CR)는 CR LF로.
- Telnet은 연결(다시 연결 포함)마다 `TerminalView`가 평문 경고를 띄우고 동의를 받은 뒤 연다. 편집 창에도 경고 문구.
- 시리얼은 `serialport`(MPL-2.0, 수정 없이 사용) 동기 포트를 읽기·쓰기 스레드 둘로 돌린다. 포트 이름은 `COMn`만 허용. Enter 변환(CR/LF/CR LF)과 받은 LF → CR LF 표시 옵션.

## 저장소와 세션

- 앱 데이터 폴더에 `vault.json`(암호화)과 `sessions.json`(평문, 비밀 없음)을 둔다. 쓰기는 임시 파일 후 rename.
- vault 파일: Argon2id(64MiB, 3회)로 만든 키가 무작위 데이터 키를 감싸고, 데이터 키가 비밀 목록을 암호화한다. 비밀번호를 바꾸면 데이터 키만 다시 감싼다. 파일의 KDF 값은 상한을 검사한다.
- 마스터 비밀번호·잠금은 없다(사용자 요청, 잠금 명령·자동 잠금 타이머도 지웠다). `vault_open_auto`가 앱 시작 때 저장소를 연다: 없으면 사람이 입력하지 않는 무작위 비밀번호로 만들고 감싸는 키를 Windows 자격 증명 관리자(`TAC vault key`, DPAPI)에 둔다. 비밀은 그대로 암호화되어 이 Windows 계정에서만 열린다. 예전 버전에서 마스터 비밀번호로 만든 저장소는 그 비밀번호를 한 번만 받고(`vault_unlock` + remember) 이후 자동으로 연다. 자동 잠금은 0(꺼짐).
- 세션 비밀은 vault의 `session:<id>:secret`. 프런트는 `secret: saved|none|unknown`만 안다. `ssh_open`에 `sessionId`를 주면 Rust가 저장된 비밀로 첫 질문에 답한다(재시도부터는 사용자에게 묻는다).
- 비밀번호 저장: 세션 편집 창의 "비밀번호 저장" 체크(새 세션은 기본 켬), 또는 연결할 때 묻는 창의 "이 세션에 비밀번호 저장"(`ssh_prompt_answer`의 `remember`). 후자는 연결이 성공한 뒤에만 vault에 넣는다(`Kept`, `save_kept`).
- 비밀번호 입력칸은 비제어 input, 보낸 뒤 바로 비운다. 백업은 별도 비밀번호로 같은 방식 암호화(`.tacbak`).
- 화면 방향: Xshell을 참고하되 더 간편하게(빠른 연결 한 칸, 최근 연결 자동, 고급 설정은 접어 둠).

## 파일 패널

- SFTP는 터미널의 SSH 연결(`SshConnections`, 터미널 세션 ID로 찾음)에 `sftp` 서브시스템 채널을 더 연다. 다시 로그인하지 않는다. 터미널을 닫으면 연결도 목록에서 빠진다.
- 파일 세션은 `files_open_sftp(sessionId)` → 파일 세션 ID로 list·mkdir·rename·chmod·delete·download·upload. 원격 경로는 `/`, 이름에 `/`·`..` 불가. 폴더 삭제는 재귀(링크는 따라가지 않음, 최대 1만 개).
- 다운로드는 원격 이름을 윈도우 파일 이름으로 바꾼다(예약 문자·장치 이름). 대상이 있으면 `file_exists` → 화면이 건너뛰기·이어받기·덮어쓰기를 묻는다. 진행률은 Channel, 취소는 `files_cancel(transferId)`.
- 현재 경로: xterm `registerOscHandler(7)`로 `file://host/path`를 받아 `files/bridge.ts`에 칸별로 둔다. "따라가기 설정"은 bash `PROMPT_COMMAND`를 이번 세션에만 켜거나 `~/.bashrc`에 표시(`tac-osc7`)와 함께 한 번만 추가한다. zsh는 안내 문구.
- SFTP 서브시스템이 없으면 SCP로 바꾼다(`scp -f`/`scp -t`, 목록·명령은 `stat -c` 같은 POSIX 셸 명령, 인자는 작은따옴표로 감쌈). SCP는 이어받기 없음(`capabilities.resume=false`).
- FTP·FTPS는 파일 전용 탭(`FtpView`)으로 연다. 비밀번호는 저장된 세션 비밀 또는 SSH와 같은 `on_prompt` 질문으로 받아 Rust에만 둔다(전송마다 새 연결을 열 때 다시 씀). 평문 FTP는 연결마다 경고. FTPS 인증서는 `rustls-platform-verifier`(Windows 인증서 저장소)로 항상 검증하고 끄는 설정은 없다. TLS는 ring.
- 전송은 `ReadStream`/`WriteStream`의 `finish`로 끝낸다(FTP는 서버 응답 확인, SCP는 확인 바이트).
- 전송 대기열(`files/queue.ts`)은 창 전체에 하나. 동시 전송 수(1–5, 기본 2)와 같은 이름 정책(묻기·덮어쓰기·이어받기·건너뛰기)은 설정 `tac.files.queue`. 일시정지는 취소 후 이어받기로 다시 시작한다. 이어받기는 대기열이 직접 옮긴 바이트가 있을 때만 쓴다(다른 파일에 덧붙이지 않도록).
- 탐색기에서 끌어다 놓기는 Tauri `onDragDropEvent`로 받는다. 이 때문에 웹뷰 HTML 끌어다 놓기가 꺼지므로 탭 순서 바꾸기는 포인터 이벤트로 한다.

## 스니펫·히스토리·동시 입력

- 스니펫·매크로는 `snippets.json`(평문, 비밀 넣지 말라는 안내). 단계는 `send`(text, enter)·`wait`(ms)·`waitFor`(text, timeoutMs), 최대 10분. `{{이름}}`은 실행할 때 묻는다. 세션 전용(`session`)이나 전역.
- 매크로 실행(`snippets/run.ts`)은 `files/bridge.ts`의 `send`와 `onOutput`(터미널 출력 복사)을 쓴다. 프롬프트 대기는 `send` 이후 출력 끝 4KiB에서 찾는다.
- 히스토리는 `history.json`에 vault 데이터 키로 암호화(`Vault::seal_extra`, AAD `tac-history-v1`, vault id 확인). vault가 잠겨 있으면 기록·조회하지 않는다. 잠그면 메모리 사본도 지운다. 최대 5000개, 범위(scope)는 저장 세션 ID 또는 `ssh:user@host` 같은 대상.
- 명령은 화면에서 읽는다(`snippets/line.ts`): 첫 입력 때 커서 위치부터 Enter 때 줄 끝까지. 대체 화면(vim 등), 에코가 없는 입력, 줄 앞이 비밀번호 프롬프트(`SECRET_PROMPT`)면 기록하지 않는다. 설정 `tac.history`(기록·제안), 세션별 `noHistory`.
- 인라인 제안: 입력이 멈추면 `history_suggest`(이 세션 먼저) 또는 스니펫, 커서 뒤에 흐리게. → 키로 받는다.
- 동시 입력(`workspace/broadcast.ts`): 대상 칸에서 친 입력을 다른 대상 칸의 `send`로 보낸다. 켜져 있으면 상단 주황 띠(대상 목록·끄기)와 칸 테두리. 닫힌 칸은 빠지고 둘 미만이면 꺼진다. 스니펫·히스토리 선택도 모든 대상에 간다.

## 탭·분할·단축키

- 분할은 이진 트리(`workspace/layout.ts`), 탭 상태는 reducer(`workspace/model.ts`). "row"는 좌우, "column"은 상하.
- 새 탭(+, Ctrl+Shift+T)과 새로 나눈 칸은 `target: null`인 새 탭 화면(`NewTabPage`)으로 시작한다. 셸·빠른 연결·최근·저장 세션·새 연결 중 고르면 `setTarget`으로 그 칸에 연다. ▾ 메뉴는 셸을 바로 연다.
- 탭을 끌면 마우스를 따라가고, 작업 영역의 가장자리(왼쪽·오른쪽·위·아래)에 놓으면 그 탭의 칸들이 지금 탭에 붙는다(`mergeTab`, 미리 보기 표시). 나눈 상태에서는 칸마다 제목 줄(닫기, 새 탭으로 떼어 내기 `detachPane`)이 있고, 제목 줄을 탭 줄로 끌어도 떼어 낸다.
- 화면 테마: `settings/appearance.ts`(`tac.appearance` {mode light|dark, accent}), 기본 라이트. `<html data-theme>`와 `--accent`를 바꾸고 다른 색은 CSS 변수(`--bg --panel --chrome --border --accent-soft`)로만 쓴다. 나눈 칸의 제목 줄도 탭처럼 끌어 가장자리에 놓으면 그쪽으로 옮긴다(`movePane`).
- 터미널 배경색: 기본은 `tac.terminal`의 `background`, 세션별은 저장 세션의 `color`(`#rrggbb`, Rust에서 검사) → `SessionTarget.background`. 세션 색이 기본보다 우선. 글자색은 배경 밝기에 맞춰 어두운/밝은 팔레트를 고른다(`themeFor`).
- 세션 목록·파일 패널은 위쪽 제목 줄의 ×로 닫는다(`PanelHead`).
- 탭 모서리는 각지게. 탭 앞에는 연결 불빛만(`files/bridge.ts`의 `state`, TerminalView가 갱신): 초록 연결됨, 노랑 연결 중, 빨강 끊김(탭의 칸 중 하나라도 끊기면 빨강). 불빛이 없는 새 탭·FTP 탭만 아이콘.
- 상단 오른쪽은 아이콘 버튼: 세션 복제·오른쪽 나누기·아래 나누기 | 파일·동시 입력·테마·설정. 아래 상태 표시줄(`StatusBar`)은 활성 칸의 연결 상태·종류·이름·주소, 오른쪽에 터미널 크기(cols×rows)와 인코딩(UTF-8).
- 세션 패널은 제목 줄(검색 돋보기, 새 세션 +, 가져오기 메뉴 ~/.ssh/config·PuTTY, ×)과 저장한 세션 트리만. 돋보기를 누르면 검색 칸이 열리고(Enter 첫 결과 열기, Esc 닫기) 결과는 평평한 목록. 빠른 연결·최근은 새 탭 화면에 있다.
- 대화 상자는 제목 줄을 잡아 옮긴다(`components/useDialogDrag.ts`, 창 밖으로는 못 나감). 세션 편집 창은 제목·버튼은 고정, 입력칸 영역(`.dialog-body`)만 스크롤.
- 창 크기·위치·최대화는 `tauri-plugin-window-state`(Rust만, 프런트 권한 없음)가 기억한다.
- 설정은 팝업 창. 세션 목록·파일 패널 너비는 끌어서 바꾸고 `tac.workspace.widths`에 기억한다. Ctrl+휠은 터미널 글자 크기(모든 터미널, 설정에 저장).
- 모든 탭의 칸을 한 층에 절대 위치로 그리고 칸 ID를 key로 쓴다. 분할해도 `TerminalView`가 다시 마운트되지 않아 셸이 유지된다. 숨은 탭은 `visibility:hidden`, 크기가 0이면 fit하지 않는다.
- 셸이 실행 중일 때만 칸·탭·창 닫기를 확인한다. 창은 `onCloseRequested` + `destroy()`(`core:window:allow-destroy`).
- 단축키는 `keybindings/keybindings.ts`에 명령으로 정의하고 `e.code` 기준으로 맞춘다(한글 IME와 무관). 기본값은 Windows Terminal과 같다. 터미널 안에서 잡은 키는 preventDefault하고, 창 수준 처리기는 `defaultPrevented`면 건너뛴다.
- 단축키는 Ctrl이나 Alt를 포함해야 하고, 기능 키만 단독 허용. 겹치면 설정 화면에서 경고한다.
- 복사·붙여넣기·검색 기본값은 Ctrl+Shift+C/V/F. 일반 Ctrl+C·Ctrl+V는 항상 셸로 보낸다(^C, ^V). 우클릭은 메뉴.
- 마우스를 잡는 서버 프로그램(Claude Code·tmux·vim)은 선택한 글을 OSC 52로 보낸다. `terminal/osc52.ts`가 쓰기만 받아 클립보드에 넣는다(UTF-8, 약 1MiB까지, 읽기 `?`는 무시). 설정 `tac.terminal.settings`의 `serverCopy`(기본 켬). Shift+끌기는 xterm 자체 선택. 마우스로 고른 글은 `selectionRef`에 남겨(서버 프로그램이 다시 그려 선택이 풀려도) 우클릭 복사·Ctrl+Shift+C가 되고, 손을 떼면 바로 복사(`copyOnSelect`, 기본 켬). 우클릭은 마우스 추적 중에도 서버로 보내지 않고 TAC 메뉴만 연다.
- 터미널 설정, 단축키, 기본 셸, 사이드바 상태는 localStorage에 둔다(비밀 아님). 탭 배치는 저장하지 않는다.

## 오류·로그

- 오류 문구는 해결 방법까지 쓴다(`errors.*`). detail에 흔한 시스템 오류(연결 거부, DNS, 포트 사용 중 등)가 있으면 `errorHints.*`를 덧붙인다(`terminal/errors.ts`).
- 로그는 `tracing`을 직접 만든 수집기(`diag.rs`, 새 의존성 없음)로 받는다. 우리 코드는 info부터, 다른 크레이트는 warn부터(프로토콜 데이터가 섞일 수 있음). 웹뷰의 예기치 않은 오류는 `diag_note`로 남긴다.
- 진단 로그 내보내기는 `password=`·`token:` 같은 값, 개인 키 블록, 긴 base64, `C:\Users\<이름>`을 가린다. 호스트 이름은 남긴다(화면에 안내).
- WebGL 렌더러는 보이는 칸에만 붙인다(웹뷰의 WebGL 컨텍스트 한도). 숨은 탭은 DOM 렌더러.
- 설정 화면은 섹션 탭(일반·터미널·단축키·보안·파일 전송·백업·진단).

## 릴리스·업데이트 확인

- 버전은 5개 파일에 있다. `npm run version:set x.y.z`로 바꾸고 `npm run version:check`(CI)로 검사한다.
- `v*` 태그 push → `release.yml`이 태그·버전 일치 확인 → 테스트 → `tauri-apps/tauri-action`으로 NSIS·MSI를 pre-release에 올린다. 태그 push는 사용자 승인 후에만.
- 릴리스 본문은 `docs/releases/<태그>.md`(있으면) + 고정 안내 문구. README는 사용자용 소개(캡처는 `docs/images/`), 개발 안내는 `docs/DEVELOPMENT.md`.
- 새 버전 확인은 웹뷰에서 공개 API(`api.github.com/repos/uuoojin99/TAC/releases`)를 부른다. CSP `connect-src`는 이 호스트만 연다. 알림만 하고 설치는 하지 않는다. 릴리스 페이지와 설치 파일(`releases/download/...-setup.exe`)은 opener 플러그인으로 열고, capability 범위는 `https://github.com/uuoojin99/TAC/releases/*`뿐이다.
- 알림 띠: "바뀐 점 보기"(릴리스 본문 Markdown을 `ReleaseNotes`가 React 요소로만 그림, HTML 아님), "설치 파일 받기", "이 버전 건너뛰기". 업데이트한 뒤 처음 켜면 `releases/tags/v<버전>`을 받아 "업데이트되었습니다"를 한 번 보인다(`lastRun`, 첫 설치는 제외).
- 자동 확인은 하루 한 번(켜 둔 동안 1시간마다 기한 확인), 설정에서 끌 수 있다(`tac.updates`, localStorage).

## 보안 규칙 (항상)

- 자격 증명 저장소: Argon2id 키 유도, XChaCha20-Poly1305 암호화. 감싸는 키는 Windows 자격 증명 관리자(DPAPI)에 보관(마스터 비밀번호 없음, 사용자 결정 2026-12-22).
- 호스트 키: 첫 접속 시 지문 확인, 키 변경 시 연결 차단·경고. known_hosts는 앱 전용 파일, `~/.ssh/known_hosts`는 가져오기만.
- 로그·히스토리: 비밀은 어떤 로그에도 남기지 않는다. 히스토리는 암호화 저장소에 보관, 비밀번호 프롬프트 입력은 기록하지 않음, 세션별로 기록 끄기 가능.
- FTP(평문)·Telnet은 연결마다 비암호화 경고. FTPS 인증서 검증 기본 켬.
- 동시 입력 중에는 눈에 띄는 표시와 대상 세션 목록을 항상 보인다.
- CI에서 `cargo audit`, `npm audit`. `unsafe`는 꼭 필요할 때만, 이유를 주석으로.

## 작업 규칙

- 단계 시작 전 짧은 계획, 설계 결정은 먼저 묻는다. 단계가 끝나면 바뀐 점과 확인 방법을 보고하고 멈춘다.
- 커밋은 작게, Conventional Commits(`feat:`, `fix:`, `chore:`, `docs:` ...).
- 단계가 끝나면 ROADMAP 체크박스, 구조·규칙이 바뀌면 이 문서를 갱신한다.
- 사용자에게 보이는 문자열은 코드에 직접 쓰지 않는다. 새 문자열은 항상 `ko`, `en` 두 파일에 함께 추가한다.
- 확실하지 않은 라이브러리 API는 문서나 소스를 확인한다.
- 승인 없이 하지 않는 일: 단계 범위를 넘는 기능, 큰 의존성 추가, 저장소 설정 변경, 태그 push·릴리스 생성.

## 명령

```powershell
npm install                 # 의존성 설치
npm run tauri dev           # 개발 실행
npm run tauri build         # 설치 파일 빌드

npm run lint                # ESLint
npm run format:check        # Prettier 검사 (format 으로 수정)
npm run typecheck           # tsc --noEmit
npm test                    # Vitest

cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo audit                 # cargo install cargo-audit 필요
```
