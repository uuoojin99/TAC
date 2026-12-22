# TAC — 윈도우용 통합 원격 터미널

SSH, 로컬 셸(PowerShell·cmd·WSL), Telnet, 시리얼 터미널과 SFTP·SCP·FTP·FTPS 파일 전송을 프로그램 하나에서 다루는 윈도우 앱입니다. Tauri 2(Rust) + React + TypeScript로 만듭니다.

> 개발 초기 단계입니다. 진행 상황은 [docs/ROADMAP.md](docs/ROADMAP.md)를 보세요.

## 테스터용 설치

1. [Releases](https://github.com/uuoojin99/TAC/releases)에서 가장 위에 있는 버전을 엽니다. 테스트 빌드는 "Pre-release"로 표시됩니다.
2. **Assets**에서 설치 파일을 하나 받습니다.
   - `TAC_<버전>_x64-setup.exe`: 일반 설치 파일(추천). 관리자 권한 없이 내 계정에만 설치됩니다.
   - `TAC_<버전>_x64_en-US.msi`: 회사 PC 배포처럼 MSI가 필요할 때 씁니다.
3. 받은 파일을 실행합니다.

### "Windows의 PC 보호" 경고가 뜰 때

테스트 빌드는 아직 코드 서명이 되어 있지 않아서 Microsoft Defender SmartScreen이 경고를 띄웁니다.

1. 경고 창에서 **추가 정보**를 누릅니다.
2. 게시자가 "알 수 없는 게시자"로 나오고, 앱 이름이 받은 파일 이름과 같은지 확인합니다.
3. **실행**을 누릅니다.

브라우저가 다운로드를 막으면 다운로드 목록에서 **유지**(Edge) 또는 **위험한 파일 다운로드**(Chrome)를 고릅니다. 이 경고는 정식 배포 때 코드 서명을 하면 사라집니다.

받은 파일이 진짜인지 확인하려면 PowerShell에서 해시를 구해 Releases 페이지에 적힌 값과 비교하세요.

```powershell
Get-FileHash .\TAC_0.1.0_x64-setup.exe -Algorithm SHA256
```

### 업데이트와 삭제

- 앱은 켤 때 하루 한 번 새 버전이 있는지 확인하고 알려 줍니다(설정에서 끌 수 있음). 자동으로 설치하지는 않습니다. 새 설치 파일을 받아 실행하면 덮어써서 업데이트됩니다.
- 삭제는 `설정 → 앱 → 설치된 앱`에서 TAC를 제거합니다.

## 개발 환경 준비

윈도우 10/11 x64 기준입니다. 관리자 PowerShell에서 설치합니다. Build Tools를 Rust보다 먼저 설치하세요.

```powershell
winget install --id Microsoft.VisualStudio.BuildTools -e --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
winget install --id Rustlang.Rustup -e
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Git.Git -e
winget install --id GitHub.cli -e
```

새 터미널을 열고:

```powershell
rustup default stable-msvc
rustup component add rustfmt clippy
cargo install cargo-audit --locked   # 선택: 의존성 보안 검사
```

WebView2 런타임은 윈도우 10(최신 업데이트)·11에 기본 포함되어 있습니다. 3단계부터 테스트 서버에 Docker Desktop(WSL 2 필요)을 씁니다.

```powershell
wsl --install
winget install --id Docker.DockerDesktop -e
```

### Smart App Control 주의

윈도우 11의 **Smart App Control**이 켜져 있으면 Rust 빌드 중 만들어지는 서명 없는 빌드 스크립트 실행이 막혀 `os error 4551`(애플리케이션 제어 정책에서 이 파일을 차단했습니다)로 빌드가 실패합니다. 이 경우 `Windows 보안 → 앱 및 브라우저 컨트롤 → Smart App Control 설정`에서 끄는 수밖에 없습니다. 윈도우 버전에 따라 한 번 끄면 Windows를 초기화하기 전에는 다시 켤 수 없으니 확인하고 결정하세요.

## 실행

```powershell
npm install
npm run tauri dev
```

창이 뜨면 설정의 **언어** 항목에서 한국어와 English를 바꿀 수 있습니다. 선택한 언어는 다음 실행 때도 유지됩니다.

## 검사와 테스트

```powershell
npm run lint
npm run format:check
npm run typecheck
npm test

cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo audit
```

PR과 `main` push 때 GitHub Actions(`windows-latest`)가 위 검사와 `npm audit`, `cargo audit`을 모두 실행합니다.

## 빌드

```powershell
npm run tauri build
```

설치 파일(NSIS, MSI)은 `src-tauri/target/release/bundle/` 아래에 생깁니다.

## 테스트 릴리스 만들기

버전은 `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`에 있습니다. 스크립트로 한 번에 바꿉니다.

```powershell
npm run version:set 0.2.0
git commit -am "chore: release 0.2.0"
git tag v0.2.0
git push origin main v0.2.0
```

태그가 push되면 GitHub Actions(`release.yml`)가 태그와 앱 버전이 같은지 확인하고, 테스트를 돌린 뒤 설치 파일을 빌드해 Releases에 pre-release로 올립니다. 버전이 다르면 빌드가 실패합니다. CI는 `npm run version:check`로 다섯 파일의 버전이 같은지도 검사합니다.

## 파일 패널(SFTP) 테스트

1. SSH 세션을 열고 위쪽의 **파일** 버튼으로 패널을 연다. 홈 폴더가 보인다.
2. **따라가기 설정 → ~/.bashrc에 추가**를 누르면 bash가 현재 폴더를 알려 준다(OSC 7). `cd /var/log` 하면 패널이 따라간다.
3. 탐색기에서 파일을 패널로 끌어다 놓으면 업로드, 파일을 두 번 누르면 다운로드한다. 같은 이름이 있으면 건너뛰기·이어받기·덮어쓰기를 고른다.
4. 오른쪽 클릭 메뉴로 이름 바꾸기, 권한 변경, 삭제, 새 폴더를 확인한다.

## FTP·FTPS·SCP 테스트

`test-env/README.md`대로 VM에 테스트 서버를 띄운다. 빠른 연결 칸에 `ftp://tester@VM:2121`, `ftps://tester@VM:2122`를 넣으면 파일 탭이 열린다. 평문 FTP는 매번 경고가 나와야 하고, FTPS는 테스트 CA를 믿기 전에는 연결이 막혀야 한다. `tester@VM:2223`(SFTP 없음)에 SSH로 접속한 뒤 파일 패널을 열면 SCP로 동작한다. 큰 파일을 올리고 받으며 일시정지·계속·취소·다시 시도를 확인한다.

## Telnet·시리얼 테스트

### Telnet

Telnet은 암호화되지 않으므로 연결할 때마다 경고가 나옵니다. 테스트는 믿을 수 있는 내부망 장비나 VM에서만 하세요.

- VMware 리눅스 VM에 `telnetd`를 설치하거나(예: `sudo apt install inetutils-telnetd`), 공유기·스위치의 Telnet 관리 화면에 접속합니다.
- 사이드바 빠른 연결 칸에 `telnet://호스트` 또는 `telnet://호스트:포트`를 입력하면 바로 연결합니다.
- 자동 테스트(`cargo test`)에는 가짜 Telnet 서버와 옵션 협상(NAWS, 터미널 종류)을 확인하는 통합 테스트가 있습니다.

### 시리얼 (COM)

실제 장치가 없으면 가상 COM 포트 쌍으로 확인할 수 있습니다.

1. [com0com](https://sourceforge.net/projects/com0com/)을 설치해 가상 포트 쌍을 만듭니다(예: `COM10` ↔ `COM11`). 서명 경고가 나오면 설치 안내를 따르세요.
2. TAC에서 새 세션 → 종류 "시리얼" → 포트 `COM10`, 속도 115200으로 연결합니다.
3. 반대쪽 `COM11`은 PuTTY 같은 다른 프로그램(또는 TAC의 두 번째 탭)으로 같은 속도로 엽니다.
4. 한쪽에서 친 글자가 다른 쪽에 보이면 정상입니다. 줄바꿈이 어긋나면 "포트 설정"의 Enter 키 값(CR/LF/CR LF)과 "받은 LF를 줄바꿈으로 표시"를 바꿔 봅니다.

USB 시리얼 장치(아두이노, 라우터 콘솔 케이블 등)는 장치 관리자 → 포트(COM & LPT)에서 번호를 확인합니다.
