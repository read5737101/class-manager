// 공개 설치용 저장소(class-manager-templates)를 만들어요.
// 사용: node scripts/build-template.mjs <출력 폴더>
// - 긴 영상 저장소(R2)를 빼서 카드 등록 없이 배포돼요
// - 학원 이름 같은 예시 문구를 일반 문구로 바꿔요
// - "Deploy to Cloudflare" 버튼이 비밀값 4개를 물어보도록 .dev.vars.example 과 설명을 넣어요
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2];
if (!out) { console.error("출력 폴더를 적어 주세요"); process.exit(1); }
if (!existsSync(out)) mkdirSync(out, { recursive: true });
// .git 은 두고 나머지는 새로
for (const f of readdirSync(out)) if (f !== ".git") rmSync(join(out, f), { recursive: true, force: true });

cpSync("src", join(out, "src"), { recursive: true });
cpSync("public", join(out, "public"), { recursive: true });
cpSync("package-lock.json", join(out, "package-lock.json"));

// 예시 문구를 일반 문구로
const idx = join(out, "public/index.html");
let h = readFileSync(idx, "utf8");
const swap = (a, b) => { if (!h.includes(a)) { console.error("예시 문구를 못 찾았어요: " + a); process.exit(1); } h = h.split(a).join(b); };
swap('placeholder="예: 헬로펀키즈 주니어 어학원"', 'placeholder="예: 해피 영어학원"');
swap('placeholder="이진미 강사"', 'placeholder="김선생 강사"');
writeFileSync(idx, h);

// R2 빼기
let t = readFileSync("wrangler.toml", "utf8");
const r2 = /\n(#[^\n]*\n)*\[\[r2_buckets\]\][^\[]*/;
if (!r2.test(t)) { console.error("wrangler.toml 에서 R2 설정을 못 찾았어요"); process.exit(1); }
t = t.replace(r2, "\n").trimEnd() + "\n\n# 긴 영상(5분·1GB) 저장소를 쓰려면: Cloudflare에서 R2를 켜고 버킷을 만든 뒤 아래 주석을 풀어 주세요.\n# [[r2_buckets]]\n# binding = \"VIDEO\"\n# bucket_name = \"class-manager-video\"\n";
writeFileSync(join(out, "wrangler.toml"), t);

// 설치 버튼이 물어볼 비밀값
writeFileSync(join(out, ".dev.vars.example"), [
  "ADMIN_PASSWORD=원장-로그인-비밀번호",
  "SOLAPI_KEY=솔라피-API-Key",
  "SOLAPI_SECRET=솔라피-API-Secret",
  "SOLAPI_FROM=01012345678",
  "",
].join("\n"));

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
pkg.cloudflare = { bindings: {
  ADMIN_PASSWORD: { description: "앱에 들어갈 **원장 로그인 비밀번호**를 정해서 넣어 주세요. (선생님 비밀번호는 앱 안에서 따로 정해요)" },
  SOLAPI_KEY: { description: "[솔라피 콘솔](https://console.solapi.com/credentials) → API Key 관리 → **새로 발급**한 API Key. **허용 IP 칸은 비워 두세요** (Cloudflare는 보내는 IP가 매번 바뀌어요)." },
  SOLAPI_SECRET: { description: "API Key를 발급할 때 **한 번만** 보이는 Secret. 놓쳤으면 솔라피에서 재발급해 주세요." },
  SOLAPI_FROM: { description: "솔라피에 등록해서 **승인된 발신번호**. 숫자만 (예: 0212345678)." },
} };
writeFileSync(join(out, "package.json"), JSON.stringify(pkg, null, 2) + "\n");

writeFileSync(join(out, ".gitignore"), "node_modules/\n.wrangler/\n.dev.vars\n");

const REPO = "https://github.com/hellofunkids/class-manager-templates";
writeFileSync(join(out, "README.md"), `# 수업 관리 · 학부모 자동 리포트

출결 · 진도표 자동 채움 · 숙제 체크 · 학부모 일간/주간/월간 리포트(알림톡·문자) · 사진 · 굿바이 레포트

## 설치 (약 10분)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=${REPO})

1. 위 **Deploy to Cloudflare** 버튼을 눌러요. (Cloudflare 로그인)
2. **GitHub 계정 연결** → 저장소 이름은 그대로 두기
3. 화면 아래 비밀값 4개를 넣어요.
   - \`ADMIN_PASSWORD\` 원장 로그인 비밀번호
   - \`SOLAPI_KEY\` · \`SOLAPI_SECRET\` 솔라피 새 API Key (**허용 IP는 비워 두기**)
   - \`SOLAPI_FROM\` 승인된 발신번호, 숫자만
4. **Create and deploy** → 1~2분 뒤 나오는 주소로 들어가 원장 비밀번호로 로그인
5. 관리 탭 → 학원 이름 → **설정 가져오기**(받은 설정 파일) → 선생님 · 반 · 학생 → **테스트 문자**

학생 · 기록 · 비밀번호는 각 학원 Cloudflare 계정에만 저장돼요. 이 저장소에는 코드만 있어요.

## 긴 영상(5분)을 쓰려면 (선택)

Cloudflare에서 R2를 켜고(카드 등록) \`class-manager-video\` 버킷을 만든 뒤, 내 GitHub 저장소의 \`wrangler.toml\` 맨 아래 R2 주석을 풀고 저장하면 다시 배포돼요.
`);
console.log("템플릿을 만들었어요: " + out);
