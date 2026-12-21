# TAC — 윈도우용 통합 원격 터미널

SSH, 로컬 셸(PowerShell·cmd·WSL), Telnet, 시리얼 터미널과 SFTP·SCP·FTP·FTPS 파일 전송을 프로그램 하나에서 다루는 윈도우 앱입니다. Tauri 2(Rust) + React + TypeScript로 만듭니다.

> 개발 초기 단계입니다. 진행 상황은 [docs/ROADMAP.md](docs/ROADMAP.md)를 보세요.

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
