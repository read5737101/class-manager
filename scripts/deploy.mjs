// 다른 학원용 배포 (Deploy command: node scripts/deploy.mjs)
// - 원장님 계정이 따로면: 변수 없이 그대로. 프로젝트 이름 "class-manager", 데이터베이스도 원장님 계정 안에 따로 만들어져요.
// - 한 계정에 여러 학원을 둘 때만: SITE=abc → 이름·데이터베이스를 "abc-…"로 따로. 프로젝트 이름은 "abc-manager".
// - 긴 영상 저장소(R2)는 기본으로 꺼요 (새 계정은 R2에 카드 등록이 필요해서). 켜려면 VIDEO=1.
// (헬로펀키즈 본 앱은 Deploy command가 "npx wrangler deploy"라서 이 파일을 쓰지 않아요)
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

const site = String(process.env.SITE || "").trim().toLowerCase();
const dry = process.env.DRY === "1" ? " --dry-run --outdir .dry" : "";
const run = (cmd) => { console.log("> " + cmd); execSync(cmd, { stdio: "inherit" }); };

if (site && !/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(site)) {
  console.error(`SITE 값 "${site}" 은 쓸 수 없어요. 영어 소문자·숫자·하이픈(-)만, 3~30자로 넣어 주세요. 예: hello, abc-english`);
  process.exit(1);
}
let t = readFileSync("wrangler.toml", "utf8");
const must = (re, to) => { if (!re.test(t)) { console.error("wrangler.toml 형식이 바뀌어서 복제 설정을 못 만들었어요: " + re); process.exit(1); } t = t.replace(re, to); };
if (site) {
  must(/^name = "[^"]*"/m, `name = "${site}-manager"`);
  must(/^database_name = "[^"]*"/m, `database_name = "${site}-class-db"`);
  if (process.env.VIDEO === "1") must(/^bucket_name = "[^"]*"/m, `bucket_name = "${site}-class-video"`);
}
if (process.env.VIDEO !== "1") must(/\n(#[^\n]*\n)*\[\[r2_buckets\]\][^\[]*/, "\n");
writeFileSync("wrangler.site.toml", `# 자동으로 만든 파일이에요 (scripts/deploy.mjs, SITE=${site || "없음"}). 직접 고치지 마세요.\n` + t);
const nm = site ? site + "-manager" : "class-manager", db = site ? site + "-class-db" : "class-manager-db";
console.log(`\n앱 이름(Cloudflare 프로젝트 이름과 같아야 해요): ${nm}\n데이터베이스: ${db}${process.env.VIDEO === "1" ? `\n영상 저장소: ${site ? site + "-class-video" : "class-manager-video"}` : "\n긴 영상 저장소: 끔 (1분 이하 영상만)"}\n`);
run("npx wrangler deploy -c wrangler.site.toml" + dry);
