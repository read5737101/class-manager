# 수업 관리 앱

선생님은 출석을 누르고, 미리 채워진 진도를 확인하고, 숙제만 체크하면
학부모님께 출결 알림과 일간·주간·월간 리포트 문자가 자동으로 가는 학원용 웹앱이에요.
원장님과 선생님만 쓰는 앱이고, 학부모님은 문자만 받아요.

- 출결: 버튼 하나로 출석 체크, 결석·지각이면 학부모님께 바로 문자
- 진도표: 엑셀로 올리면 오늘 할 일·숙제·다음 수업이 자동으로 채워짐 (과정별 탭)
- 숙제: 완료·미흡·미제출 체크, 미제출 학생 모아 보기와 학부모 알림
- 리포트: 저녁 8시 미리보기, 8시 30분 자동 발송, 주간·월간 자동 요약
- 문자 발송: 솔라피(SOLAPI)

---

## 설치 방법 (20분)

필요한 것: GitHub 계정, Cloudflare 계정(무료), 솔라피 계정(발신번호 등록 + 문자 충전)

### 1. 내 GitHub로 복사하기
1. 초대 메일(또는 GitHub 알림)에서 **초대 수락(Accept invitation)** 을 눌러요.
2. 이 저장소 화면 오른쪽 위 초록색 **Use this template → Create a new repository** 를 눌러요.
3. Repository name은 `class-manager`, **Private** 을 고르고 **Create repository** 를 눌러요.
4. 이제 내 GitHub에 내 것이 생겼어요. 복사가 끝났다고 원장님께 알려 주세요.

### 2. Cloudflare에 올리기
0. (먼저) Cloudflare → **Storage & databases → R2** → **Create bucket** → 이름 `class-manager-video` 로 만들어요. 긴 영상(5분까지) 보관용이에요. 매달 10GB까지 무료예요.
1. Cloudflare → **Workers & Pages** → **Create** → **Import a repository**
2. GitHub를 연결하고 방금 만든 **class-manager** 를 골라요.
3. 설정
   - Project name: `class-manager` (꼭 이 이름 그대로)
   - Build command: 비워 두기
   - Deploy command: `npx wrangler deploy`
4. **Deploy** 를 눌러요. 1~2분 뒤 초록색이 되면 끝이에요. 데이터베이스는 자동으로 만들어져요.

### 3. 솔라피 연결하기
Cloudflare → class-manager → **Settings → Variables and Secrets → Add**, Type은 **Secret** 으로 세 개를 넣어요.

| 이름 | 값 |
|---|---|
| `SOLAPI_KEY` | 솔라피 API Key |
| `SOLAPI_SECRET` | 솔라피 API Secret |
| `SOLAPI_FROM` | 솔라피에 등록한 발신번호 (예: 01012345678) |

키는 다른 사람에게 보내거나 채팅에 붙여 넣지 마세요.

### 4. 처음 들어가기
1. 배포된 주소(`class-manager.내아이디.workers.dev`)로 들어가요.
2. **학원 이름**과 **원장 비밀번호**를 정해요.
3. **관리** 탭에서 순서대로 넣어요: 선생님 → 진도표 → 반 → 학생
4. 관리 탭 아래 **테스트 문자 보내기** 로 내 휴대폰에 문자가 오는지 확인해요.

### 내 도메인 붙이기 (선택)
Cloudflare → class-manager → **Domains → Add Domain** 에서 `class.내도메인.com` 처럼 넣으면 돼요.

---

## 자주 묻는 것
- **문자가 안 가요**: 관리 탭의 "문자 연결"이 초록색인지, 솔라피에 발신번호 등록·충전이 됐는지 확인해요. `SignatureDoesNotMatch` 는 Key와 Secret이 서로 짝이 안 맞는 거예요.
- **학부모님께 이미 보낸 문자는 취소할 수 없어요.** 처음에는 학부모 번호를 내 번호로 넣고 테스트해 보세요.
- **비용**: Cloudflare 무료 플랜으로 충분해요. 문자는 솔라피 건당 요금만 나가요.

## 다른 학원용으로 복제하기 (원장님 GitHub·Cloudflare 계정에)

1. 이 저장소 → Code → Download ZIP → 압축 풀기 → 원장님 GitHub에서 새 Private 저장소 `class-manager` → "uploading an existing file" → 폴더 안 내용 전부 끌어 놓고 Commit
2. 원장님 Cloudflare → Workers & Pages → Create → Import a repository → `class-manager`
   - Project name: `class-manager` (그대로, 다른 이름이면 배포 실패)
   - Deploy command: `node scripts/deploy.mjs` (긴 영상 저장소 R2를 빼고 배포해서 카드 등록 없이 돼요. R2를 켠 계정이면 변수 `VIDEO`=`1`)
3. Settings → Variables and Secrets (Secret): `ADMIN_PASSWORD`(원장 로그인 비밀번호, 안 넣으면 0000), `SOLAPI_KEY`, `SOLAPI_SECRET`, `SOLAPI_FROM`
4. 새 앱 관리 탭 → 설정 옮기기 → 원본 앱에서 내보낸 파일 가져오기 → 학원 이름·선생님·반·학생 입력

한 Cloudflare 계정에 여러 학원을 둘 때만 변수 `SITE`=`학원코드`를 넣고 프로젝트 이름을 `학원코드-manager`로 하세요. (데이터베이스가 학원별로 따로 만들어져요)
