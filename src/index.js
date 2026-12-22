// 수업 관리 — Cloudflare Worker + D1 + static assets + cron
// Secrets: SOLAPI_KEY, SOLAPI_SECRET, SOLAPI_FROM

const enc = new TextEncoder();
const HOUR = 3600 * 1000;
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const fail = (s, m) => json({ error: m }, s);
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const rand = (n = 12) => hex(crypto.getRandomValues(new Uint8Array(n)));
const b64u = (s) => btoa(String.fromCharCode(...enc.encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
const clip = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
const digits = (v) => String(v || "").replace(/\D/g, "");
const cleanKey = (v) => String(v || "").replace(/[^\x21-\x7E]/g, "");
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
const bad = (m) => { throw new HttpError(400, m); };

/* ---------- Korea time helpers ---------- */
const kstNow = () => new Date(Date.now() + 9 * HOUR);
const today = () => kstNow().toISOString().slice(0, 10);
const hhmm = () => kstNow().toISOString().slice(11, 16);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const dow = (d) => new Date(d + "T00:00:00Z").getUTCDay(); // 0=일
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 24 * HOUR).toISOString().slice(0, 10);
const weekStart = (d) => addDays(d, -((dow(d) + 6) % 7)); // Monday
const monthStart = (d) => d.slice(0, 8) + "01";
const isLastDay = (d) => addDays(d, 1).slice(8) === "01";
const dLabel = (d) => `${+d.slice(5, 7)}월 ${+d.slice(8)}일(${"일월화수목금토"[dow(d)]})`;

/* ---------- defaults ---------- */
const DEFAULTS = {
  academy: "우리 학원",
  academyPhone: "", // 메시지·알림톡의 {학원 연락처}
  courses: ["중등", "초등 리딩", "초등 파닉스"],
  hwPresets: ["워크북", "단어 암기", "단어 시험 준비", "리딩 녹음", "원서 읽기 + 녹음", "문법 문제", "오답 정리", "숙제 없음"],
  composeTime: "20:00",
  sendTime: "20:30",
  autoSend: true,
  weeklyDay: 5,
  weekly: true,
  monthlyAuto: false, // 월간 리포트도 기본으로 직접 골라서 보내요
  weeklyAuto: false, // 주간 리포트는 기본으로 직접 골라서 보내요
  weeklySkipDay: true, // 주간 리포트에서 기준일(금요일) 수업은 일간 알림톡이 따로 가니 제외
  monthly: true,
  evalMsg: true,
  retryFailed: true, // 전송 실패한 메시지만 밤 9시·10시에 자동으로 한 번씩 더 보내요 // 참여도·집중도·점수·영역 평가를 학부모 메시지(선생님 한마디 칸)에 함께 넣어요
  missingAuto: true,
  warnOn: true,
  warnCount: 5,
  warnPart: false,
  // 라이팅 누적 알림: 최근 wwWindow번 수업 중 라이팅 미완료가 wwCount번이면 학부모께 따로 보내요
  wwOn: true,
  discAuto: true, // 디스커션 녹음 안내 자동 발송 (일간과 따로)
  discTime: "20:30", // 디스커션 녹음 안내 발송 시간 (미리보기는 30분 전)
  wwCount: 5,
  wwWindow: 12,
  missingPart: false,
  notifyIn: false,
  notifyLate: false,
  notifyOut: false,
  phr: {
    greet: ["{학생명} 어머님, 안녕하세요 😊", "오늘 {학생명}의 수업 소식 전해 드려요.", "{학생명} 어머님, 오늘 수업 이야기 들려드릴게요."],
    done: ["숙제도 꼼꼼히 해 왔어요 👍", "숙제를 성실하게 해 와서 칭찬해 주었어요.", "오늘도 숙제 완벽하게 해 왔네요!"],
    part: ["숙제를 조금 덜 해 왔어요. 남은 부분은 다음 시간에 같이 확인할게요.", "숙제를 해 오긴 했는데 조금 아쉬웠어요. 집에서 한 번만 봐 주세요."],
    none: ["다음 시간 전에 숙제 한 번만 챙겨 주시면 감사하겠습니다.", "숙제를 못 해 왔어요. 집에서 함께 챙겨 주시면 큰 도움이 돼요."],
    late: ["조금 늦게 왔지만 끝까지 집중해서 잘 따라왔어요.", "오늘은 조금 늦었지만 수업은 열심히 했어요."],
    out: ["오늘은 결석했어요. 놓친 부분은 다음 시간에 함께 챙길게요.", "오늘 수업에 오지 못했어요. 다음 시간에 보충할게요."],
    // 선생님 한마디를 비워 둔 날, 라이팅을 미완료로 체크했을 때 들어가는 문장 (관리 → 쿠션 멘트에서 고칠 수 있어요)
    wnone: [
      "라이팅을 열심히 시작했지만 시간 안에 다 마무리하지는 못했어요. 다음 시간에 이어서 완성할 수 있도록 돕겠습니다.",
      "생각을 글로 옮기는 데 시간이 조금 걸렸어요. 다음 시간에는 끝까지 완성할 수 있도록 함께 연습하겠습니다.",
    ],
    close: ["오늘도 믿고 맡겨 주셔서 감사합니다.", "편안한 저녁 보내세요 🙂", "궁금하신 점은 언제든 편하게 연락 주세요."],
    weekGood: ["이번 주 숙제를 정말 성실하게 해 왔어요. 많이 칭찬해 주세요!", "한 주 동안 꾸준히 잘해 줘서 고마운 한 주였어요."],
    weekMid: ["이번 주도 열심히 했어요. 숙제를 조금만 더 챙기면 더 좋아질 거예요.", "꾸준히 잘하고 있어요. 다음 주엔 숙제를 조금 더 함께 챙겨 볼게요."],
    weekLow: ["이번 주는 숙제가 많이 밀렸어요. 집에서 한 번만 같이 챙겨 주세요.", "숙제 습관을 다시 잡을 수 있도록 다음 주에 함께 신경 쓸게요."],
  },
  atpl: {
    in: "{학원}입니다. {학생명} 학생이 {현재 시각}에 학원에 도착했어요. ({반})",
    late: "{학원}입니다. {학생명} 학생이 {현재 시각}에 조금 늦게 도착했어요. ({반} {수업 시간} 수업)",
    out: "{학원}입니다. {학생명} 학생이 오늘 {수업 시간} {반} 수업에 아직 도착하지 않았어요. 결석이라면 학원으로 연락 부탁드려요.",
  },
  tpl: {
    daily: "{학원}입니다.\n{인사}\n\n[{학생명} 오늘 수업 · {날짜}]\n출석: {출석}\n{출석 멘트}\n오늘 배운 내용: {오늘 할 일}\n지난 숙제: {지난 숙제 결과}\n{숙제 멘트}\n라이팅: {라이팅}\n오늘 숙제: {숙제}\n다음 수업: {다음 수업}\n선생님 한마디: {선생님 한마디}\n{사진 링크}\n\n{마무리}",
    missing: "{학원}입니다.\n{학생명} 어머님, 숙제 안내드려요. ({날짜})\n\n지난 숙제: {지난 숙제 내용}\n확인 결과: {지난 숙제 결과}\n\n다음 수업 전까지 꼭 해 올 수 있도록 집에서 한 번 챙겨 주세요.\n오늘 숙제: {숙제}",
    warn: "{학원}입니다.\n{학생명} 어머님, 안녕하세요.\n\n최근 숙제를 {누적 횟수}번 해 오지 못했어요.\n({누적 날짜})\n\n집에서 숙제 습관을 한 번 함께 챙겨 주시면 감사하겠습니다.\n궁금하신 점은 편하게 연락 주세요.",
    wwarn: "{학원}입니다.\n{학생명} 어머님, 안녕하세요.\n\n최근 {기준 수업}번 수업 중 라이팅을 {누적 횟수}번 완성하지 못하고 갔어요.\n({누적 날짜})\n\n집에서도 라이팅을 끝까지 마무리하는 습관을 함께 챙겨 주시면 감사하겠습니다.\n궁금하신 점은 언제든 편하게 연락 주세요.",
    disc: "안녕하세요. {학원}입니다!\n오늘 {학생명} 학생 디스커션 수업 피드백 드립니다^^\n\n■ 읽은 도서: {책}\n■ 태도: {태도}\n\n선생님 피드백과 녹음 보기: {녹음 주소}\n(녹음은 30일 동안 보관돼요)",
    weekly: "{학원}입니다.\n{인사}\n\n[{학생명} 주간 리포트 · {기간}]\n출석: {출석 요약}\n숙제 완료율: {숙제 완료율}\n라이팅: {라이팅 완성}\n이번 주 읽은 책:\n{진도}\n선생님 코멘트: {코멘트}\n\n{주간 멘트}\n{마무리}",
    monthly: "{학원}입니다.\n{인사}\n\n[{학생명} 월간 리포트 · {기간}]\n출석: {출석 요약}\n숙제 완료율: {숙제 완료율}\n이번 달 진도: {진도}\n선생님 코멘트: {코멘트}\n\n{주간 멘트}\n{마무리}",
  },
  channel: "ata",
  // true = 알림톡만 보내요 (문자 대체발송 끔). 솔라피는 문자 발송 권한이 있는 키에 고정 IP를 요구하는데 Cloudflare는 고정 IP가 없어요.
  smsOff: false,
  pfId: "",
  ata: {},
  ata2: {},
  style: "basic",
};
const ATT = { in: "출석", late: "지각", out: "결석" };
// 저녁 문자 보류: 이런 날은 메시지를 만들어 두되 자동으로 보내지 않아요 (원장님이 따로 확인하고 보내요)
const HOLD = ["결석", "보강", "결강", "미작성", "auto"]; // auto = 결석이어도 자동 발송
// 결석은 따로 정하지 않으면 자동 발송에서 빠져요
const effHold = (r) => (!r || r.hold === "auto" ? null : r.hold || (r.att === "out" ? "결석" : null));
async function hasMsgs(env, kind, date) { return !!(await getConf(env, `composed:${kind}:${date}`)) || !!(await one(env, "SELECT 1 AS x FROM msgs WHERE kind=? AND date=? LIMIT 1", kind, date)); }
const HW = { done: "완료", part: "미흡", none: "미제출" };
// 그날 라이팅을 완성하고 갔는지
const WR = { done: "완료", none: "미완료" };
// 라이팅 칸을 비워 둔 날은 '완료'로 봐요 (미완료일 때만 표시하면 돼요). 결석한 날은 해당 없음.
const wrOf = (r) => (!r || r.att === "out" ? "" : r.writing === "none" ? "none" : "done");
const MOODS = ["g", "o", "r"]; // 강사용 컨디션 신호등: g 초록(안정) · o 주황(요즘 힘들어함) · r 빨강(퇴원 위험 높음). 학부모에게는 보이지 않아요.
/* ---------- 선생님 한마디 다듬기 (AI) ----------
   ANTHROPIC_API_KEY 비밀값이 있으면 Claude로, 없으면 Cloudflare Workers AI(무료 한도)로 다듬어요. */
const POLISH_SYS = `너는 영어학원 선생님이 학부모님께 보내는 알림 메시지의 '선생님 한마디'를 다듬는 도우미야.
규칙:
- 선생님 메모에 있는 사실만 전하고, 메모에 없는 사실·칭찬·숫자·일정은 절대 지어내지 마.
- 아쉬운 내용은 비난하거나 단정하지 말고, 아이의 모습을 따뜻하게 인정하면서 다음에 함께 노력할 방향으로 부드럽게 바꿔. 필요하면 가정에서 도와주실 점을 정중하게 부탁해.
- 학부모님께 쓰는 공손한 존댓말(해요체)로, 1~3문장, 130자 이내.
- 인사말, 이모지, 따옴표, 설명 없이 다듬은 문장만 출력해.`;
// AI 호출 하나로: Claude(키가 있으면) 또는 Workers AI. json=true면 JSON 객체로 받아요.
async function aiRun(env, system, user, { maxTokens = 600, schema = null } = {}) {
  if (env.ANTHROPIC_API_KEY) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "content-type": "application/json", "x-api-key": String(env.ANTHROPIC_API_KEY).trim(), "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-haiku-5-5", max_tokens: maxTokens, system: schema ? system + "\n\n반드시 JSON 객체 하나만 출력해. 설명이나 코드블록 표시는 쓰지 마." : system, messages: [{ role: "user", content: user }] }),
    });
    const d = await res.json().catch(() => null);
    if (!res.ok) throw new Error("AI 요청에 실패했어요: " + ((d && d.error && d.error.message) || res.status));
    return (d.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  }
  if (env.AI) {
    const opt = { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: maxTokens, temperature: 0.4 };
    if (schema) opt.response_format = { type: "json_schema", json_schema: schema };
    const r = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", opt);
    const v = r && (r.response !== undefined ? r.response : r.result && r.result.response);
    return typeof v === "string" ? v : JSON.stringify(v || "");
  }
  throw new Error("AI가 아직 연결되지 않았어요.");
}
function aiJSON(t) {
  const str = String(t || ""), a = str.indexOf("{"), b = str.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("AI 답을 읽지 못했어요. 다시 생성해 주세요.");
  return JSON.parse(str.slice(a, b + 1));
}
async function polishNote(env, text, name) {
  const user = `학생 이름: ${name || "학생"}\n선생님 메모: ${text}`;
  let out = "";
  if (env.ANTHROPIC_API_KEY) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "content-type": "application/json", "x-api-key": String(env.ANTHROPIC_API_KEY).trim(), "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-haiku-5-5", max_tokens: 400, system: POLISH_SYS, messages: [{ role: "user", content: user }] }),
    });
    const d = await res.json().catch(() => null);
    if (!res.ok) throw new Error("AI 다듬기에 실패했어요: " + ((d && d.error && d.error.message) || res.status));
    out = (d.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  } else if (env.AI) {
    const r = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { messages: [{ role: "system", content: POLISH_SYS }, { role: "user", content: user }], max_tokens: 400, temperature: 0.4 });
    out = (r && (r.response || (r.result && r.result.response))) || "";
  } else throw new Error("AI가 아직 연결되지 않았어요.");
  out = String(out).trim().replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, "").replace(/^(다듬은 문장|선생님 한마디)\s*[:：]\s*/, "").trim();
  if (!out) throw new Error("AI가 문장을 만들지 못했어요. 다시 눌러 주세요.");
  return out.slice(0, 300);
}
/* ---------- 텀 종료 레포트 (예전 이름: 굿바이 레포트) ----------
   한 텀(기간) 안에 실제로 기록된 수업(진도·숙제·라이팅·출석·한마디)만 모아 AI가 부모님께 드릴 학습 정리를 써요.
   점수·레벨·숫자 평가는 넣지 않아요. 생성한 초안은 저장되고, 고친 문장 그대로 PDF가 돼요. */
const GB_AREAS = [["리딩", "Reading"], ["문법", "Grammar"], ["어휘", "Vocabulary"], ["라이팅", "Writing"], ["디스커션", "Discussion"], ["듣기", "Listening"], ["파닉스", "Phonics"]];
const GB_RENAME = { "쓰기": "라이팅", "말하기": "디스커션", "스피킹": "디스커션", "Speaking": "Discussion" };
const GB_SYS = `너는 영어학원 원장님을 도와, 한 텀(학습 기간)을 마친 초등학생의 부모님께 드리는 '텀 종료 학습 레포트'를 쓰는 도우미야. 학생은 다음 텀에도 계속 다니는 경우가 많아.
가장 중요한 규칙: 모든 글(overview, areas의 text, achievement, steps, closing)은 반드시 한국어(한글)로만 써. 영어 문장은 절대 쓰지 마. 교재명·단원명 같은 고유 이름만 원래 표기 그대로 두고, areas의 en 칸만 영어 이름이야.
말투: 초등학생 자녀를 둔 부모님께 담임 선생님이 이야기하듯 따뜻하고 다정한 존댓말. '~했어요', '~하고 있어요'처럼 부드러운 해요체를 중심으로 쓰고, 어려운 한자어·교육 전문용어는 피하고 쉬운 말로 써. 아이의 노력과 작은 성장을 구체적으로 알아봐 주는 느낌으로.
규칙:
- 아래 수업 기록에 실제로 있는 교재명·단원·활동·숙제·라이팅만 근거로 쓰고, 기록에 없는 사실·교재·활동·칭찬·숫자는 절대 지어내지 마.
- 점수, 레벨, 등수, 백분율은 쓰지 마. 출석·숙제·라이팅 완성은 '꾸준히', '대부분', '성실하게'처럼 말로만 표현해.
- 부모님이 간직할 문서이므로 정중하지만 딱딱하지 않게, 따뜻하지만 과장 없이 써.
- overview: 이번 텀 동안 무엇을 중심으로 배웠는지 2~3문장 (교재명 포함).
- areas: 기록에 근거가 있는 영역만 2~4개 골라. title은 ${GB_AREAS.map((a) => a[0]).join(", ")} 중 하나(쓰기는 '라이팅', 말하기는 '디스커션'으로 써), en은 그 영어 이름. text는 그 영역에서 배운 교재·단원·활동 흐름을 2~4문장으로.
  라이팅 기록이 있으면 '라이팅'은 꼭 넣고, 이번 텀에 라이팅을 얼마나 꾸준히 완성했는지(완료·미완료 기록 근거)와 다음 텀에 키워 갈 점을 말로 담아.
- achievement: 이번 텀의 학습 습관과 성장(출석·숙제·라이팅·참여 태도·한마디 기록 근거) 2~4문장.
- steps: 다음 텀에 이어 갈 학습 방향 딱 1개만 (배열에 문장 하나). 배운 교재·활동과 연결해, 집에서 함께 도와주실 수 있는 쉬운 방법까지 2~3문장으로.
- closing: 원장 인사말 5~7문장. 원장님이 직접 손편지를 쓰듯 다정하고 진심이 느껴지게 써. 학생 이름은 성을 빼고 부르고(예: '은하가', '준이와'), 아래 흐름을 자연스럽게 녹여:
  1) 이번 텀을 돌아보며 아이가 수업에서 보여 준 구체적인 모습 하나(기록에 있는 교재·활동·선생님 한마디에서 고르기)를 떠올리듯 말하기
  2) 그 모습에서 느낀 대견함과 고마움 같은 감정을 솔직하게 표현하기
  3) 아이를 믿고 맡겨 주신 부모님께 감사 전하기
  4) 다음 텀에서 함께 이어 갈 배움을 따뜻하게 응원하기 (작별·이별 인사는 하지 마)
  '~하겠습니다', '~바랍니다'만 반복하지 말고 문장 끝을 다양하게 하고, 상투적인 표현은 피해. 정중하지만 딱딱하지 않은 말투로.
다시 한 번: 모든 문장은 한국어로.`;
const GB_SCHEMA = { name: "goodbye", schema: { type: "object", properties: {
  overview: { type: "string" }, areas: { type: "array", items: { type: "object", properties: { title: { type: "string" }, en: { type: "string" }, text: { type: "string" } }, required: ["title", "en", "text"] } },
  achievement: { type: "string" }, steps: { type: "array", items: { type: "string" } }, closing: { type: "string" } }, required: ["overview", "areas", "achievement", "steps", "closing"] } };
function gbClean(d) {
  const t = (v, n = 1000) => clip(typeof v === "string" ? v : "", n);
  const en = Object.fromEntries(GB_AREAS);
  const areas = (Array.isArray(d && d.areas) ? d.areas : []).map((a) => { const title = GB_RENAME[t(a && a.title, 20)] || t(a && a.title, 20); return { title, en: en[title] || GB_RENAME[t(a && a.en, 20)] || t(a && a.en, 20), text: t(a && a.text) }; }).filter((a) => a.title && a.text)
    // 쓰기→라이팅처럼 이름을 바꾸면 같은 영역이 두 번 나올 수 있어서 하나로 합쳐요
    .reduce((o, a) => { const x = o.find((y) => y.title === a.title); if (x) { if (!x.text.includes(a.text)) x.text += "\n" + a.text; } else o.push(a); return o; }, []).slice(0, 6);
  const steps = (Array.isArray(d && d.steps) ? d.steps : []).map((x) => t(typeof x === "string" ? x : x && (x.text || x.step))).filter(Boolean).slice(0, 5);
  return { overview: t(d && d.overview), areas, achievement: t(d && d.achievement), steps, closing: t(d && d.closing) };
}
async function gbFacts(env, sid, from, to) {
  const st = await one(env, "SELECT * FROM students WHERE id=?", sid);
  if (!st) return null;
  const c = st.cls ? await one(env, "SELECT * FROM classes WHERE id=?", st.cls) : null;
  const tch = c && c.teacher ? await one(env, "SELECT name FROM teachers WHERE id=?", c.teacher) : null;
  const rs = await all(env, "SELECT * FROM records WHERE sid=? AND date>=? AND date<=? AND att IS NOT NULL ORDER BY date", sid, from, to);
  const clsIds = [...new Set(rs.map((r) => r.cls).filter(Boolean))];
  const units = ["s:" + sid, ...clsIds.map((x) => "c:" + x)];
  const logs = await all(env, `SELECT * FROM lessonlog WHERE unit IN (${units.map(() => "?").join(",")}) AND date>=? AND date<=? ORDER BY date`, ...units, from, to);
  const curName = new Map((await all(env, "SELECT id, name FROM curricula")).map((x) => [x.id, x.name]));
  const lines = [];
  const dates = [];
  for (const r of rs) {
    const g = logs.find((l) => l.date === r.date && l.unit === "s:" + sid) || logs.find((l) => l.date === r.date && l.unit === "c:" + r.cls);
    if (r.att === "out") { lines.push(`${r.date} 결석`); continue; }
    dates.push(r.date);
    const L = g && g.cur && g.seq ? await one(env, "SELECT title, content FROM lessons WHERE cur=? AND seq=?", g.cur, g.seq) : null;
    const parts = [g && g.cur && curName.get(g.cur) ? `[${curName.get(g.cur)}]` : "", g && g.today ? `수업: ${g.today}` : "", L && L.content && L.content !== (g && g.today) ? `내용: ${L.content}` : "",
      g && g.hw ? `숙제: ${g.hw}` : "", r.hwprev ? `지난 숙제 ${HW[r.hwprev]}` : "", `라이팅 ${WR[wrOf(r)]}`, r.att === "late" ? "지각" : "", lv(r.part) ? `참여 ${LV[r.part]}` : "", r.note ? `선생님 한마디: ${r.note}` : ""].filter(Boolean);
    lines.push(`${r.date} ${parts.join(" / ")}`);
  }
  const hws = rs.filter((r) => r.hwprev), done = hws.filter((r) => r.hwprev === "done").length;
  // 라이팅: 이 기간에 등원한 날 중 라이팅을 완료한 날 (칸을 비워 둔 날은 완료로 셈)
  const ws = rs.filter((r) => r.att !== "out"), wdone = ws.filter((r) => wrOf(r) === "done").length;
  return { st, c, teacher: tch ? tch.name : "", dates, lines, stats: { lessons: dates.length, out: rs.filter((r) => r.att === "out").length, late: rs.filter((r) => r.att === "late").length, hwRate: hws.length ? done / hws.length : null, writing: ws.length, writingDone: wdone, writingRate: ws.length ? wdone / ws.length : null } };
}
async function gbGenerate(env, s, F, from, to) {
  const hw = F.stats.hwRate == null ? "기록 없음" : F.stats.hwRate >= 0.8 ? "대부분 성실히 해 옴" : F.stats.hwRate >= 0.5 ? "절반 이상 해 옴" : "자주 놓침";
  const wr = F.stats.writingRate == null ? "기록 없음" : F.stats.writingRate >= 0.8 ? "대부분 끝까지 완성함" : F.stats.writingRate >= 0.5 ? "절반 이상 완성함" : "완성하지 못한 날이 많음";
  const user = `학원: ${s.academy}\n학생: ${F.st.name}\n반: ${F.c ? F.c.name : "-"}\n기간(이번 텀): ${from} ~ ${to}\n수업 ${F.stats.lessons}회, 결석 ${F.stats.out}회, 지각 ${F.stats.late}회, 숙제: ${hw}, 라이팅: ${wr}\n\n[수업 기록]\n${F.lines.join("\n").slice(0, 9000)}`;
  // 한글 비율이 낮으면(영어로 썼으면) 한 번 더 한국어로 다시 써 달라고 해요
  const korean = (d) => { const t = [d.overview, d.achievement, d.closing, ...d.steps, ...d.areas.map((a) => a.text)].join(" "); const h = (t.match(/[가-힣]/g) || []).length, l = (t.match(/[A-Za-z]/g) || []).length; return h > 0 && h >= l; };
  let d = null;
  for (let i = 0; i < 2; i++) {
    const raw = await aiRun(env, GB_SYS, i ? user + "\n\n※ 앞에서 영어로 써서 다시 부탁드려요. 모든 문장을 반드시 한국어(한글)로, 초등학생 부모님께 드리는 따뜻한 해요체로 써 주세요." : user + "\n\n※ 모든 문장은 한국어로 써 주세요.", { maxTokens: 2600, schema: GB_SCHEMA });
    d = gbClean(aiJSON(raw));
    if (korean(d)) break;
  }
  if (!d.overview && !d.areas.length) throw new Error("AI가 내용을 만들지 못했어요. 다시 생성해 주세요.");
  if (!korean(d)) throw new Error("AI가 한국어로 쓰지 못했어요. 다시 생성해 주세요.");
  d.steps = d.steps.slice(0, 1);
  return d;
}
/* ---------- 월간 리포트 PDF용 AI 보완 ----------
   알림톡은 짧은 요약이라, PDF는 같은 기록을 바탕으로 AI가 더 풍부한 '학습 편지'로 다시 써요. 메시지 내용이 같으면 저장해 둔 걸 다시 써요. */
const RP_SYS = `너는 영어학원 선생님을 도와 학부모님께 드리는 월간 학습 리포트(PDF)의 글을 쓰는 도우미야.
아래에 학부모님께 이미 보낸 짧은 알림톡 메시지와, 그 기간의 실제 수업 기록이 있어. PDF는 알림톡과 다르게 더 자세하고 따뜻한 '학습 편지'처럼 써.
규칙:
- 수업 기록과 메시지에 실제로 있는 교재·단원·활동·숙제·선생님 한마디만 근거로 쓰고, 없는 사실·칭찬·숫자·일정은 절대 지어내지 마.
- 알림톡 문장을 그대로 옮기지 말고, 흐름이 보이게 풀어서 다시 써. 선생님 한마디에 적힌 관찰은 자연스럽게 녹여.
- 정중하고 따뜻한 해요체. 과장하지 말고 구체적으로.
- summary: 이번 기간 학습을 한눈에 정리하는 2~3문장.
- sections: 정확히 3개. title은 "이번 달 배운 내용", "잘하고 있는 점", "더 키워 갈 점". 각 text는 2~4문장. '더 키워 갈 점'은 부정적으로 말하지 말고 다음 단계로 표현해.
- home: 가정에서 도와주실 수 있는 구체적인 방법 2개. 배운 교재·활동과 연결해서 각 1문장.
- letter: 담당 선생님이 학부모님께 쓰는 짧은 편지 2~3문장. 학생 이름은 성을 빼고 다정하게 불러.`;
const RP_SCHEMA = { name: "monthly_pdf", schema: { type: "object", properties: {
  summary: { type: "string" }, sections: { type: "array", items: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["title", "text"] } },
  home: { type: "array", items: { type: "string" } }, letter: { type: "string" } }, required: ["summary", "sections", "home", "letter"] } };
function rpClean(d) {
  const t = (v, n = 700) => clip(typeof v === "string" ? v.trim() : "", n);
  return { summary: t(d && d.summary), sections: (Array.isArray(d && d.sections) ? d.sections : []).map((x) => ({ title: t(x && x.title, 30), text: t(x && x.text) })).filter((x) => x.title && x.text).slice(0, 4),
    home: (Array.isArray(d && d.home) ? d.home : []).map((x) => t(typeof x === "string" ? x : x && x.text, 200)).filter(Boolean).slice(0, 3), letter: t(d && d.letter, 500) };
}
function strHash(x) { let h = 2166136261; for (const ch of String(x)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
/* ---------- 평가 (참여도·집중도·테스트 점수·영역 평가) ---------- */
const LV = { 3: "매우 좋음", 2: "좋음", 1: "노력 필요" };
const SKILLS = [["r", "읽기"], ["w", "쓰기"], ["s", "말하기"]]; // 듣기는 뺐어요 (원장님 요청)
const lv = (v) => (LV[v] ? Number(v) : null);
const jparse = (t, d) => { try { const v = JSON.parse(t || ""); return v == null ? d : v; } catch { return d; } };
function cleanTests(a) {
  return (Array.isArray(a) ? a : []).map((t) => ({ n: clip(String(t && t.n || "").trim(), 30) || "테스트", s: Number(t && t.s), m: Number(t && t.m) || 100 }))
    .filter((t) => Number.isFinite(t.s) && t.s >= 0 && t.m > 0 && t.s <= t.m * 2).slice(0, 3);
}
function cleanSkills(o) { const r = {}; for (const [k] of SKILLS) { const v = Math.round(Number(o && o[k])); if (v >= 1 && v <= 5) r[k] = v; } return Object.keys(r).length ? r : null; }
const fmtScore = (t) => `${t.n} ${+t.s.toFixed(1)}/${+t.m.toFixed(1)}점`;
// 하루 기록 → "수업 참여도 매우 좋음 · 집중도 좋음\n단어시험 18/20점\n영역 평가 읽기 4 · 쓰기 3 (5점 만점)"
function evalText(r) {
  if (!r || r.att === "out") return "";
  const out = [], a = [];
  if (lv(r.part)) a.push(`수업 참여도 ${LV[r.part]}`);
  if (lv(r.focus)) a.push(`집중도 ${LV[r.focus]}`);
  if (a.length) out.push(a.join(" · "));
  const ts = cleanTests(jparse(r.tests, []));
  if (ts.length) out.push(ts.map(fmtScore).join(" · "));
  // 영역 평가(읽기·쓰기·말하기)는 학부모 메시지에 넣지 않아요 (원장님 요청) — 앱 안 기록·월간 레포트 그래프에만 써요
  return out.join("\n");
}
// 기간 요약 (주간·월간): 참여도·집중도 평균, 테스트 평균 점수(100점 환산)
function evalStats(rs) {
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const on = rs.filter((r) => r.att !== "out");
  const tests = on.flatMap((r) => cleanTests(jparse(r.tests, [])).map((t) => ({ ...t, date: r.date, pct: (t.s / t.m) * 100 })));
  return { part: avg(on.map((r) => lv(r.part)).filter(Boolean)), focus: avg(on.map((r) => lv(r.focus)).filter(Boolean)), tests, testAvg: avg(tests.map((t) => t.pct)) };
}
const lvName = (x) => (x == null ? "" : x >= 2.5 ? "매우 좋음" : x >= 1.5 ? "좋음" : "노력 필요");

/* ---------- db ---------- */
// 서버 준비. 요청끼리 같은 작업을 기다리게 하면 먼저 온 요청이 끊겼을 때 나머지가 멈춰요(Cloudflare 규칙).
// 그래서 요청마다 직접 하고(모두 여러 번 해도 안전한 작업), 끝나면 표시만 남겨요.
let ready = false;
async function init(env) {
  if (ready) return;
  {
    const q = (s) => env.DB.prepare(s);
    await env.DB.batch([
      q("CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT)"),
      q("CREATE TABLE IF NOT EXISTS teachers (id TEXT PRIMARY KEY, name TEXT NOT NULL, room TEXT, pw TEXT, ver INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0)"),
      q("CREATE TABLE IF NOT EXISTS curricula (id TEXT PRIMARY KEY, name TEXT NOT NULL)"),
      q("CREATE TABLE IF NOT EXISTS lessons (cur TEXT NOT NULL, seq INTEGER NOT NULL, title TEXT, content TEXT, hw TEXT, PRIMARY KEY (cur, seq))"),
      q("CREATE TABLE IF NOT EXISTS classes (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'group', days TEXT NOT NULL DEFAULT '1,2,3,4,5', time TEXT, teacher TEXT, cur TEXT, start INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0)"),
      q("CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY, name TEXT NOT NULL, cls TEXT, phone TEXT, cur TEXT, start INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1)"),
      q("CREATE TABLE IF NOT EXISTS lessonlog (unit TEXT NOT NULL, date TEXT NOT NULL, seq INTEGER, adv INTEGER NOT NULL DEFAULT 1, today TEXT, next TEXT, hw TEXT, by TEXT, at INTEGER, PRIMARY KEY (unit, date))"),
      q("CREATE TABLE IF NOT EXISTS records (sid TEXT NOT NULL, date TEXT NOT NULL, cls TEXT, att TEXT, hwprev TEXT, note TEXT, by TEXT, at INTEGER, PRIMARY KEY (sid, date))"),
      q("CREATE INDEX IF NOT EXISTS records_date ON records(date)"),
      // 예전 학생증 찍기로 준 패널티 기록 (기능은 없앴고, 기존 데이터 보존용으로 표만 남겨요)
      q("CREATE TABLE IF NOT EXISTS pens (id TEXT PRIMARY KEY, sid TEXT NOT NULL, date TEXT NOT NULL, by TEXT, at INTEGER NOT NULL)"),
      q("CREATE INDEX IF NOT EXISTS pens_sid ON pens(sid, date)"),
      q("CREATE TABLE IF NOT EXISTS msgs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, date TEXT NOT NULL, sid TEXT NOT NULL, text TEXT, edited INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'draft', err TEXT, at INTEGER, UNIQUE (kind, date, sid))"),
      q("CREATE TABLE IF NOT EXISTS fails (k TEXT PRIMARY KEY, n INTEGER NOT NULL, at INTEGER NOT NULL)"),
      // 텀 종료 레포트 초안 (예전 굿바이 레포트, 한 텀을 마치며 부모님께 드리는 학습 정리 PDF)
      q("CREATE TABLE IF NOT EXISTS goodbyes (id TEXT PRIMARY KEY, sid TEXT NOT NULL, dfrom TEXT NOT NULL, dto TEXT NOT NULL, data TEXT, by TEXT, at INTEGER NOT NULL)"),
      q("CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, sid TEXT NOT NULL, date TEXT NOT NULL, type TEXT, mime TEXT, size INTEGER, by TEXT, at INTEGER)"),
      // 디스커션 피드백 (학생·수업 날짜마다 하나). 녹음은 30일 뒤 지워져도 피드백 글은 남아요
      q("CREATE TABLE IF NOT EXISTS discfb (sid TEXT NOT NULL, date TEXT NOT NULL, att TEXT, attnote TEXT, body TEXT, nxt TEXT, by TEXT, at INTEGER, PRIMARY KEY (sid, date))"),
      q("CREATE INDEX IF NOT EXISTS media_sd ON media(sid, date)"),
    ]);
    {
      // columns added later; ignore "duplicate column" on databases that already have them
      for (const sql of ["ALTER TABLE records ADD COLUMN part INTEGER", "ALTER TABLE records ADD COLUMN focus INTEGER", "ALTER TABLE records ADD COLUMN tests TEXT", "ALTER TABLE records ADD COLUMN skills TEXT", "ALTER TABLE records ADD COLUMN mood TEXT", "ALTER TABLE records ADD COLUMN writing TEXT", "ALTER TABLE curricula ADD COLUMN course TEXT", "ALTER TABLE classes ADD COLUMN course TEXT", "ALTER TABLE curricula ADD COLUMN loop INTEGER NOT NULL DEFAULT 1", "ALTER TABLE lessonlog ADD COLUMN cur TEXT", "ALTER TABLE classes ADD COLUMN rot TEXT", "ALTER TABLE students ADD COLUMN rot TEXT", "ALTER TABLE lessonlog ADD COLUMN ncur TEXT", "ALTER TABLE lessonlog ADD COLUMN nseq INTEGER", "ALTER TABLE msgs ADD COLUMN vars TEXT", "ALTER TABLE msgs ADD COLUMN ata TEXT", "ALTER TABLE msgs ADD COLUMN style TEXT", "ALTER TABLE students ADD COLUMN days TEXT", "ALTER TABLE msgs ADD COLUMN kakao INTEGER NOT NULL DEFAULT 1", "ALTER TABLE msgs ADD COLUMN sends INTEGER NOT NULL DEFAULT 0", "ALTER TABLE records ADD COLUMN hold TEXT", "ALTER TABLE msgs ADD COLUMN hold TEXT", "ALTER TABLE media ADD COLUMN store TEXT", "ALTER TABLE students ADD COLUMN hb TEXT", "ALTER TABLE students ADD COLUMN hbcode TEXT", "ALTER TABLE media ADD COLUMN note TEXT", "ALTER TABLE discfb ADD COLUMN book TEXT"]) await env.DB.prepare(sql).run().catch(() => {});
      // one-time: attendance alerts (등원·지각·결석) off — the daily report already carries 출석
      // one-time: 개별수업 학원이라 등원 요일이 정해져 있지 않아요 → 모든 반 월~일, 학생별 요일은 지워요 (매일 오늘 수업에 보여요)
      // one-time: 이 학원은 개별수업만 해요 → 예전에 그룹수업으로 만들어진 반을 모두 개별수업으로
      if (!(await getConf(env, "mig_private"))) {
        await run(env, "UPDATE classes SET kind='private' WHERE kind='group'");
        await setConf(env, "mig_private", "1");
      }
      if (!(await getConf(env, "mig_alldays"))) {
        await env.DB.batch([env.DB.prepare("UPDATE classes SET days='0,1,2,3,4,5,6'"), env.DB.prepare("UPDATE students SET days=NULL")]);
        await setConf(env, "mig_alldays", "1");
      }
      if (!(await getConf(env, "mig_notify_off"))) {
        const raw = await getConf(env, "settings");
        if (raw) { try { const o = JSON.parse(raw); o.notifyIn = o.notifyLate = o.notifyOut = false; await setConf(env, "settings", JSON.stringify(o)); } catch {} }
        await setConf(env, "mig_notify_off", "1");
      }
      // one-time: 이 학원은 알림톡만 써요(API Key에 문자 권한 없음) → '알림톡만 보내기'를 켜 둬요.
      // 꺼져 있으면 알림톡에 '실패 시 문자로' 옵션이 붙어서 솔라피가 "보낼 수 없는 메시지 타입"으로 통째로 거절해요.
      if (!(await getConf(env, "mig_smsoff"))) {
        const raw = await getConf(env, "settings");
        try { const o = raw ? JSON.parse(raw) : {}; o.smsOff = true; await setConf(env, "settings", JSON.stringify(o)); } catch {}
        await setConf(env, "mig_smsoff", "1");
      }
    }
  }
  ready = true;
}
const one = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
// "월수금", "화/목", [1,3] → "1,3,5"; nothing → null (= follow the class days)
const DAYCH = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };
function parseDays(v) {
  const l = Array.isArray(v) ? v.map(Number).filter((d) => d >= 0 && d <= 6) : [...String(v || "").replace(/요일/g, "")].filter((ch) => ch in DAYCH).map((ch) => DAYCH[ch]);
  return l.length ? [...new Set(l)].sort().join(",") : null;
}
async function getConf(env, k) { const r = await one(env, "SELECT v FROM config WHERE k=?", k); return r ? r.v : null; }
const setConf = (env, k, v) => run(env, "INSERT INTO config (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, v);
async function settings(env) {
  let s = {}; try { s = JSON.parse((await getConf(env, "settings")) || "{}") || {}; } catch {}
  // 라이팅 미완료 문장 첫 버전(3개)을 그대로 저장해 둔 경우 지금 기본(2개)으로 맞춰요
  if (s.phr && Array.isArray(s.phr.wnone) && s.phr.wnone.length === 3 && s.phr.wnone[0].startsWith("라이팅 시간이 부족했어요") && s.phr.wnone.slice(1).join() === DEFAULTS.phr.wnone.join()) s.phr.wnone = DEFAULTS.phr.wnone;
  return { ...DEFAULTS, ...s, tpl: { ...DEFAULTS.tpl, ...(s.tpl || {}) }, atpl: { ...DEFAULTS.atpl, ...(s.atpl || {}) }, phr: { ...DEFAULTS.phr, ...(s.phr || {}) } };
}

/* ---------- auth ---------- */
let keyCache = null;
async function hkey(env) {
  if (keyCache) return keyCache;
  let s = await getConf(env, "secret");
  if (!s) { await run(env, "INSERT OR IGNORE INTO config (k,v) VALUES ('secret',?)", rand(32)); s = await getConf(env, "secret"); }
  return (keyCache = await crypto.subtle.importKey("raw", enc.encode(s), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]));
}
async function pwHash(pw, salt = rand(16)) {
  const k = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  return salt + ":" + hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 2000 }, k, 256));
}
async function pwOk(pw, stored) { if (!stored) return false; return (await pwHash(pw, stored.split(":")[0])) === stored; }
async function makeToken(env, who, ver) {
  const body = b64u(JSON.stringify({ who, v: ver, exp: Date.now() + 30 * 24 * HOUR }));
  return body + "." + hex(await crypto.subtle.sign("HMAC", await hkey(env), enc.encode(body)));
}
async function whoami(env, req) {
  const h = req.headers.get("authorization") || "";
  const [body, sig] = (h.startsWith("Bearer ") ? h.slice(7) : "").split(".");
  if (!body || !sig) return null;
  const want = hex(await crypto.subtle.sign("HMAC", await hkey(env), enc.encode(body)));
  if (want !== sig) return null;
  let p; try { p = JSON.parse(unb64u(body)); } catch { return null; }
  if (!(p.exp > Date.now())) return null;
  if (p.who === "director") {
    if (String(p.v) !== String(await getConf(env, "dver"))) return null;
    return { role: "director", id: "director", name: "원장" };
  }
  const t = await one(env, "SELECT id, name, ver FROM teachers WHERE id=?", p.who);
  if (!t || String(t.ver) !== String(p.v)) return null;
  return { role: "teacher", id: t.id, name: t.name };
}
async function limited(env, k) { const r = await one(env, "SELECT n, at FROM fails WHERE k=?", k); return !!(r && r.n >= 8 && Date.now() - r.at < 30 * 60 * 1000); }
async function bump(env, k) {
  const now = Date.now(), w = 30 * 60 * 1000;
  await run(env, "INSERT INTO fails (k,n,at) VALUES (?,1,?) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN ?-at > ? THEN 1 ELSE n+1 END, at = CASE WHEN ?-at > ? THEN ? ELSE at END", k, now, now, w, now, w, now);
}

/* ---------- curriculum position ---------- */
// A "unit" moves through a curriculum: a group class ("c:<id>") or a private student ("s:<id>").
async function lessonsOf(env, cur) { return cur ? all(env, "SELECT seq, title, content, hw FROM lessons WHERE cur=? ORDER BY seq", cur) : []; }
// Where a unit stands in one curriculum: the lesson after the last one taught from it.
// Old logs without a curriculum id count for the unit's main curriculum (base).
async function positionAt(env, unit, cur, base, start, date) {
  const last = await one(env, "SELECT seq, adv FROM lessonlog WHERE unit=? AND date<? AND seq IS NOT NULL AND (cur=? OR (cur IS NULL AND ?=?)) ORDER BY date DESC LIMIT 1", unit, date, cur || "", cur || "", base || "");
  return last ? last.seq + (last.adv ? 1 : 0) : cur === base ? start || 1 : 1;
}
const lessonText = (l) => (l ? [l.title, l.content].filter(Boolean).join(" · ") : "");
const rotList = (v) => String(v || "").split(",").filter(Boolean);
// One curriculum's state for a unit on a date: its lessons and the lesson that comes up next.
async function progState(env, unit, cur, base, start, date) {
  const c = await one(env, "SELECT id, name, loop FROM curricula WHERE id=?", cur);
  if (!c) return null;
  const ls = await lessonsOf(env, cur);
  let pos = await positionAt(env, unit, cur, base, start, date);
  if (ls.length && !ls.some((l) => l.seq === pos)) {
    const nx = ls.find((l) => l.seq > pos);
    pos = nx ? nx.seq : c.loop ? ls[0].seq : pos;
  }
  return { id: c.id, name: c.name, loop: !!c.loop, lessons: ls, pos };
}
const nextLesson = (p, seq) => (p ? p.lessons.find((l) => l.seq > seq) || (p.loop ? p.lessons[0] : null) : null);
// "다음 수업" text: with a rotation it is the next program in line, otherwise the next lesson
function nextText(progs, rot, cur, seq) {
  const here = progs.find((p) => p.id === cur);
  if (rot.length > 1 && rot.includes(cur)) {
    const nid = rot[(rot.indexOf(cur) + 1) % rot.length], np = progs.find((p) => p.id === nid);
    if (!np) return "";
    const L = nid === cur ? nextLesson(np, seq) : np.lessons.find((l) => l.seq === np.pos);
    return L ? `${np.name} · ${lessonText(L)}` : np.name;
  }
  return lessonText(nextLesson(here, seq));
}
// pre: 오늘 수업 화면처럼 학생이 많을 때 미리 한 번에 읽어 둔 { log, prev } (없으면 여기서 읽어요)
async function unitView(env, unit, base, start, date, rotRaw, pre) {
  const rot = rotList(rotRaw).length ? rotList(rotRaw) : base ? [base] : [];
  const log = pre ? pre.log || null : await one(env, "SELECT * FROM lessonlog WHERE unit=? AND date=?", unit, date);
  const prev = pre ? pre.prev || null : await one(env, "SELECT date, hw, cur, ncur, nseq FROM lessonlog WHERE unit=? AND date<? ORDER BY date DESC LIMIT 1", unit, date);
  // today's program: what was saved; else what the last class picked as "다음 수업"; else the next in the rotation
  let cur = log ? log.cur || base : null, picked = null;
  if (!cur && prev && prev.ncur) { cur = prev.ncur; picked = prev.nseq; }
  if (!cur && rot.length) {
    const lastCur = prev ? prev.cur || base : null;
    cur = lastCur && rot.includes(lastCur) ? rot[(rot.indexOf(lastCur) + 1) % rot.length] : rot[0];
  }
  const ids = [...new Set([...rot, cur].filter(Boolean))];
  const progs = (await Promise.all(ids.map((id) => progState(env, unit, id, base, start, date)))).filter(Boolean);
  const P = progs.find((p) => p.id === cur) || null;
  const seq = log && log.seq != null ? log.seq : picked != null && P && P.lessons.some((l) => l.seq === picked) ? picked : P ? P.pos : null;
  const L = P ? P.lessons.find((l) => l.seq === seq) : null;
  return {
    unit, saved: !!log, cur: P ? P.id : null, rot, progs,
    lessons: P ? P.lessons : [], loop: P ? P.loop : false, seq, adv: log ? !!log.adv : true,
    today: log ? log.today : L ? (rot.length > 1 ? `${P.name} · ${lessonText(L)}` : lessonText(L)) : P ? (P.lessons.length ? "진도표 끝" : P.name) : "",
    next: log ? log.next : nextText(progs, rot, cur, seq),
    hw: log ? log.hw : (L && L.hw) || "",
    prevHw: prev ? prev.hw || "" : "", prevDate: prev ? prev.date : null,
    ncur: log ? log.ncur || null : null, nseq: log ? log.nseq : null,
  };
}

/* ---------- SMS ---------- */
const bytes = (t) => [...t].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 1 : 2), 0);
function smsStatus(env) {
  const missing = ["SOLAPI_KEY", "SOLAPI_SECRET", "SOLAPI_FROM"].filter((k) => !env[k]);
  const from = digits(env.SOLAPI_FROM), key = cleanKey(env.SOLAPI_KEY);
  return { ready: !missing.length, missing, from: from ? from.replace(/^(\d{3})(\d+)(\d{4})$/, "$1-****-$3") : "", key: key ? key.slice(0, 4) + "••••" : "", secretLen: cleanKey(env.SOLAPI_SECRET).length };
}
async function solapiAuth(env) {
  const k = await crypto.subtle.importKey("raw", enc.encode(cleanKey(env.SOLAPI_SECRET)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const date = new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), salt = rand(16);
  return `HMAC-SHA256 apiKey=${cleanKey(env.SOLAPI_KEY)}, date=${date}, salt=${salt}, signature=${hex(await crypto.subtle.sign("HMAC", k, enc.encode(date + salt)))}`;
}
function smsMessage(env, to, text, subject, ata, smsOff) {
  // 알림톡: SOLAPI fills the approved template; if Kakao can't deliver, it sends the same content as 문자 (smsOff면 대체발송 안 함)
  if (ata) return { to: digits(to), from: digits(env.SOLAPI_FROM), type: "ATA", kakaoOptions: { pfId: ata.pfId, templateId: ata.templateId, variables: ata.variables, disableSms: !!smsOff } };
  if (smsOff) return null; // 알림톡만 쓰는 학원: 템플릿 없는 메시지는 문자로 보내지 않아요
  const m = { to: digits(to), from: digits(env.SOLAPI_FROM), text };
  if (bytes(text) > 90) { m.type = "LMS"; m.subject = [...subject].reduce((o, c) => (bytes(o + c) <= 40 ? o + c : o), ""); } else m.type = "SMS";
  return m;
}
// 솔라피 오류를 원인과 해결 방법이 보이게 한국어로 덧붙여요 (설치할 때 원인 찾는 시간을 줄이려고)
function solapiHint(t, status) {
  const x = String(t || "");
  if (/메시지 타입/.test(x)) return "→ 이 API Key로는 보낼 수 없는 종류예요. 알림톡에 '실패하면 문자로 보내기'가 붙었거나(관리 → 발송 방식의 '알림톡만 보내기'를 켜고 저장), 알림톡 템플릿이 없어 문자로 보내려 한 경우예요.";
  if (/권한이 없|permission|forbidden/i.test(x)) return "→ 이 솔라피 API Key에 해당 발송 권한이 없어요. 알림톡만 쓰신다면 관리 → 발송 방식에서 '알림톡만 보내기'를 켜 주세요. 문자(SMS·LMS) 발송·문자 대체발송은 솔라피 규정상 고정 IP가 필요해서 Cloudflare에서는 쓸 수 없어요.";
  if (/\bip\b|ip ?address|아이피|허용.?ip|allow.?ip|whitelist/i.test(x)) return "→ 솔라피 API Key에 '허용 IP'가 설정돼 있어요. Cloudflare는 보내는 IP가 매번 바뀌어서 막혀요. 솔라피 콘솔 → API Key 관리에서 허용 IP를 모두 지우고 저장하세요.";
  if (/signature|invalid.?api.?key|apikey|api key|unauthori[sz]ed|authenticat|인증/i.test(x) || status === 401) return "→ API Key 또는 Secret이 맞지 않아요. 솔라피에서 Secret을 재발급(처음 한 번만 보여요)하고 Cloudflare 비밀값 SOLAPI_KEY·SOLAPI_SECRET을 다시 넣으세요. 앞뒤 공백 없이 그대로 붙여 넣으세요.";
  if (/pfid|channel|채널|template|템플릿/i.test(x)) return "→ 카카오 채널 ID(PFID) 또는 알림톡 템플릿 ID를 확인하세요. 템플릿이 '승인' 상태여야 해요.";
  if (/sender|발신|from.?number|senderid/i.test(x)) return "→ 발신번호가 솔라피에 등록·승인되지 않았거나 SOLAPI_FROM 값과 달라요. 솔라피 발신번호 관리에서 '승인' 상태인 번호를 숫자만 넣으세요.";
  if (/balance|잔액|포인트|credit|insufficient|notenough/i.test(x)) return "→ 솔라피 포인트(잔액)가 부족해요. 충전해 주세요.";
  if (status === 403) return "→ 솔라피가 요청을 막았어요. 대부분 API Key의 '허용 IP' 설정 때문이에요. 허용 IP를 모두 지우세요.";
  return "";
}
const errText = (d, raw, status) => { const base = ((d && d.errorCode ? "[" + d.errorCode + "] " : "") + ((d && (d.errorMessage || d.statusMessage)) || raw || "HTTP " + status)).slice(0, 220); const h = solapiHint(base, status); return (h ? base + " " + h : base).slice(0, 400); };
const NO_ATA = "알림톡 템플릿이 없는 메시지라 보내지 않았어요. ('알림톡만 보내기'가 켜져 있어요) 관리 → 발송 방식에서 이 종류의 템플릿 ID를 넣어 주세요.";
async function sendOne(env, to, text, subject, ata) {
  if (!smsStatus(env).ready) return { ok: false, msg: "솔라피 설정이 아직 없어요" };
  if (!/^01\d{8,9}$/.test(digits(to))) return { ok: false, msg: "받는 번호가 올바르지 않아요" };
  const message = smsMessage(env, to, text, subject, ata, (await settings(env)).smsOff);
  if (!message) return { ok: false, msg: NO_ATA };
  try {
    const res = await fetch("https://api.solapi.com/messages/v4/send", { method: "POST", headers: { "content-type": "application/json", authorization: await solapiAuth(env) }, body: JSON.stringify({ message }) });
    const raw = await res.text(); let d = null; try { d = JSON.parse(raw); } catch {}
    const code = d && d.statusCode ? String(d.statusCode) : "";
    if (!res.ok || (code && !code.startsWith("2"))) return { ok: false, msg: errText(d, raw, res.status) };
    return { ok: true };
  } catch (e) { return { ok: false, msg: String(e.message || e).slice(0, 300) }; }
}
// Many messages in one request (keeps the Worker under its per-request limits).
async function sendMany(env, list, subject) {
  const out = new Map();
  if (!smsStatus(env).ready) { list.forEach((x) => out.set(x.id, "솔라피 설정이 아직 없어요")); return out; }
  const good = [], smsOff = (await settings(env)).smsOff;
  for (const x of list) {
    if (!/^01\d{8,9}$/.test(digits(x.to))) out.set(x.id, "학부모 번호가 없거나 올바르지 않아요");
    else if (!smsMessage(env, x.to, x.text, subject, x.ata, smsOff)) out.set(x.id, NO_ATA);
    else good.push(x);
  }
  for (let i = 0; i < good.length; i += 500) {
    const chunk = good.slice(i, i + 500);
    try {
      const res = await fetch("https://api.solapi.com/messages/v4/send-many/detail", {
        method: "POST", headers: { "content-type": "application/json", authorization: await solapiAuth(env) },
        // 남매·자매처럼 같은 번호로 가는 메시지도 막지 않고 모두 보내기(솔라피 1026 중복 수신번호 방지)
        body: JSON.stringify({ allowDuplicates: true, messages: chunk.map((x) => smsMessage(env, x.to, x.text, subject, x.ata, smsOff)) }),
      });
      const raw = await res.text(); let d = null; try { d = JSON.parse(raw); } catch {}
      if (!res.ok) { chunk.forEach((x) => out.set(x.id, errText(d, raw, res.status))); continue; }
      const failed = (d && d.failedMessageList) || [];
      const byTo = new Map(); failed.forEach((f) => byTo.set(digits(f.to), (f.statusCode ? "[" + f.statusCode + "] " : "") + (f.statusMessage || "발송 실패")));
      chunk.forEach((x) => out.set(x.id, byTo.get(digits(x.to)) || null));
    } catch (e) { chunk.forEach((x) => out.set(x.id, String(e.message || e).slice(0, 300))); }
  }
  return out;
}

/* ---------- 학생별 사진·영상 (KV, 30일 보관) ---------- */
const MEDIA_TTL = 30 * 24 * 3600, MEDIA_MAX = 20 * 1024 * 1024;
// 긴 영상은 R2(VIDEO)에 조각으로 올려요: 조각 25MB, 한 개 최대 1GB (휴대폰 5분 영상도 충분)
const PART = 25 * 1024 * 1024, VIDEO_MAX = 1024 * 1024 * 1024;
async function mediaSig(env, sid, date) {
  return hex(await crypto.subtle.sign("HMAC", await hkey(env), enc.encode("media:" + sid + ":" + date))).slice(0, 24);
}
// 사진·영상·녹음 구분. 아이폰 음성 메모(audio/x-m4a)는 어디서나 재생되게 audio/mp4로 저장해요
const mimeFix = (m) => (m === "audio/x-m4a" || m === "audio/m4a" ? "audio/mp4" : m);
const mediaType = (m) => (m.startsWith("video/") ? "video" : m.startsWith("image/") ? "image" : m.startsWith("audio/") ? "audio" : null);
async function photoLink(env, s, sid, date) {
  if ((!env.MEDIA && !env.VIDEO) || !s.baseUrl) return "";
  const n = await one(env, "SELECT COUNT(*) AS n FROM media WHERE sid=? AND date=? AND COALESCE(type,'')!='audio'", sid, date);
  if (!n || !n.n) return "";
  return `${s.baseUrl}/p/${sid}.${date}.${await mediaSig(env, sid, date)}`;
}
// 디스커션 녹음: 사진과 따로, 녹음만 모아 보여 주는 페이지 {baseUrl}/r/{학생}.{날짜}.{서명} (알림톡 버튼: /r/#{녹음코드})
async function discCode(env, sid, date) { return `${sid}.${date}.${await mediaSig(env, sid, date)}`; }
// 학부모님이 알림톡 [피드백·녹음 보기]로 여는 페이지: 학원 사이트 게시글처럼 인사 → 읽은 도서 → 녹음 → 태도 → 디스커션 → 앞으로 → 마무리
const DISC_ATT = ["Excellent", "Good", "Satisfactory", "Needs Improvement"];
async function discPage(env, sid, date, sig) {
  const page = (body, st = 200) => new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>디스커션 피드백</title><style>${PAGE_CSS}audio{display:block;width:100%;margin:12px 0 4px}figure{padding:14px 16px 4px}figcaption{font-weight:700;font-size:15px}.card{background:#fff;border:1px solid #E3DFD5;border-radius:16px;padding:18px 18px 8px;margin:0 0 14px;line-height:1.75;font-size:15.5px}.card h2{font-size:15.5px;margin:0 0 4px}.card div{margin:0 0 14px;white-space:pre-line;word-break:keep-all}.att{display:inline-block;background:#E8F3EC;color:#1F6B3A;border-radius:6px;padding:0 8px;font-weight:700;margin-right:4px}.hi{font-size:15.5px;line-height:1.75;margin:0 0 14px}</style></head><body><main>${body}</main></body></html>`, { status: st, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, max-age=60" } });
  if (!isDate(date) || sig !== (await mediaSig(env, sid, date))) return page("<h1>열 수 없는 링크예요</h1><p>주소가 바뀌었거나 잘못됐어요. 학원에 문의해 주세요.</p>", 404);
  const st = await one(env, "SELECT name, cls FROM students WHERE id=?", sid), s = await settings(env);
  const esc = (t) => String(t || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ms = await all(env, "SELECT id FROM media WHERE sid=? AND date=? AND type='audio' ORDER BY at", sid, date);
  const fb = await one(env, "SELECT * FROM discfb WHERE sid=? AND date=?", sid, date);
  const book = await discBook(env, st, sid, date), name = st ? st.name : "";
  const audio = ms.map((m, i) => { const src = `/m/${m.id}?t=${sig}`; return `<figure><figcaption>▶ 디스커션 녹음${ms.length > 1 ? " " + (i + 1) : ""}</figcaption><audio src="${src}" controls preload="metadata"></audio><a class="dl" href="${src}" download>녹음 저장하기</a></figure>`; }).join("")
    || `<figure><figcaption>디스커션 녹음</figcaption><p style="margin:8px 0 14px">보관 기간(30일)이 지나 녹음이 지워졌어요. 선생님 피드백은 계속 보실 수 있어요.</p></figure>`;
  const sec = (h, t) => (t ? `<h2>■ ${h}</h2><div>${t}</div>` : "");
  const card = fb && (fb.att || fb.body || fb.nxt) ? `<div class="card">${sec("읽은 도서", esc(book))}${sec("태도", fb.att ? `<span class="att">${esc(fb.att)}</span>${fb.attnote ? " " + esc(fb.attnote) : ""}` : "")}${sec("디스커션", esc(fb.body))}${fb.nxt ? `<div>${esc(fb.nxt)}</div>` : ""}</div>` : book ? `<div class="card">${sec("읽은 도서", esc(book))}</div>` : "";
  const tel = s.academyPhone ? ` (${esc(s.academyPhone)})` : "";
  return page(`<h1>${esc(name)} 학생 디스커션 피드백</h1><p>${esc(s.academy)} · ${dLabel(date)}</p>
    <div class="hi">안녕하세요. ${esc(s.academy)}입니다!<br>오늘 ${esc(name)} 학생 수업 피드백 드립니다^^</div>
    ${audio}${card}
    <div class="hi">더 궁금하신 점 있으시면 언제든 편하게 문의 주세요${tel}.<br>감사합니다^^</div>`);
}
async function discBook(env, st, sid, date) {
  const fbk = await one(env, "SELECT book FROM discfb WHERE sid=? AND date=? AND COALESCE(book,'')!=''", sid, date);
  if (fbk && fbk.book) return fbk.book; // 피드백과 함께 적은 책 제목
  const nb = await one(env, "SELECT note FROM media WHERE sid=? AND date=? AND type='audio' AND COALESCE(note,'')!='' ORDER BY at DESC LIMIT 1", sid, date);
  if (nb && nb.note) return nb.note; // 녹음 탭에서 직접 적은 책 제목
  const c = st && st.cls ? await one(env, "SELECT id, kind FROM classes WHERE id=?", st.cls) : null;
  const log = await one(env, "SELECT today FROM lessonlog WHERE unit=? AND date=?", c && c.kind === "group" ? "c:" + c.id : "s:" + sid, date);
  return (log && log.today) || "";
}
const VID_JS = '<script>(function(){function go(v){var u=v.getAttribute("src"),n=v.parentNode.querySelector(".nt");function msg(t){if(!n){n=document.createElement("p");n.className="nt";n.style.cssText="padding:8px 12px;margin:0;font-size:13px";v.parentNode.insertBefore(n,v.nextSibling)}n.textContent=t}var done=false;function blobPlay(){if(done)return;done=true;msg("영상을 내려받아 재생하는 중이에요… 잠시만 기다려 주세요.");fetch(u).then(function(r){if(!r.ok)throw 0;return r.blob()}).then(function(b){v.src=URL.createObjectURL(new Blob([b],{type:b.type||"video/mp4"}));v.load();msg("");}).catch(function(){msg("재생이 안 되면 아래 \'영상 저장하기\'를 눌러 저장한 뒤 갤러리에서 보세요.")})}var t=setTimeout(function(){if(v.readyState<2)blobPlay()},9000);v.addEventListener("loadeddata",function(){clearTimeout(t)});v.addEventListener("error",function(){clearTimeout(t);blobPlay()});}document.querySelectorAll("video").forEach(go)})()</script>';
const PAGE_CSS = "body{margin:0;background:#F6F4EF;color:#1C2433;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif}main{max-width:720px;margin:0 auto;padding:24px 16px 48px}h1{font-size:22px;margin:0 0 4px;letter-spacing:-.02em}p{color:#7C8494;margin:0 0 18px;font-size:14px}figure{margin:0 0 14px;background:#fff;border:1px solid #E3DFD5;border-radius:16px;overflow:hidden}img,video{display:block;width:100%;height:auto;background:#000}a.dl{display:block;text-align:center;padding:10px;font-size:14px;color:#1F7A5C;font-weight:600;text-decoration:none}";
async function photoPage(env, sid, date, sig) {
  const page = (body, st = 200) => new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>오늘 수업 사진</title><style>${PAGE_CSS}</style></head><body><main>${body}</main></body></html>`, { status: st, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, max-age=60" } });
  if (!isDate(date) || sig !== (await mediaSig(env, sid, date))) return page("<h1>열 수 없는 링크예요</h1><p>주소가 바뀌었거나 잘못됐어요. 학원에 문의해 주세요.</p>", 404);
  const st = await one(env, "SELECT name FROM students WHERE id=?", sid), s = await settings(env);
  const ms = await all(env, "SELECT id, type FROM media WHERE sid=? AND date=? AND COALESCE(type,'')!='audio' ORDER BY at", sid, date);
  const items = ms.map((m) => { const src = `/m/${m.id}?t=${sig}`; return m.type === "video" ? `<figure><video src="${src}" controls playsinline preload="metadata"></video><a class="dl" href="${src}" download>영상 저장하기</a></figure>` : `<figure><img src="${src}" alt="수업 사진" loading="lazy"><a class="dl" href="${src}" download>사진 저장하기</a></figure>`; }).join("");
  const esc = (t) => String(t || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  return page(`<h1>${esc(st ? st.name : "")} 오늘 수업</h1><p>${esc(s.academy)} · ${dLabel(date)}${ms.length ? "" : " · 사진 보관 기간(30일)이 지나 지워졌어요."}</p>${items}${VID_JS}`);
}
// 학생별 사진·영상 모아 보기 (최근 30일). 알림톡 버튼 주소: {baseUrl}/g/#{사진코드}
async function gallerySig(env, sid) { return hex(await crypto.subtle.sign("HMAC", await hkey(env), enc.encode("gallery:" + sid))).slice(0, 20); }
async function galleryPage(env, sid, sig) {
  const page = (body, st = 200) => new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>수업 사진·영상</title><style>${PAGE_CSS}h2{font-size:16px;margin:22px 0 10px;color:#4A5263}</style></head><body><main>${body}</main></body></html>`, { status: st, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, max-age=60" } });
  if (sig !== (await gallerySig(env, sid))) return page("<h1>열 수 없는 링크예요</h1><p>주소가 바뀌었거나 잘못됐어요. 학원에 문의해 주세요.</p>", 404);
  const st = await one(env, "SELECT name FROM students WHERE id=?", sid), s = await settings(env);
  const ms = await all(env, "SELECT id, type, date FROM media WHERE sid=? AND at > ? AND COALESCE(type,'')!='audio' ORDER BY date DESC, at", sid, Date.now() - MEDIA_TTL * 1000);
  const esc = (t) => String(t || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let body = "", last = "";
  for (const m of ms) {
    if (m.date !== last) { body += `<h2>${dLabel(m.date)}</h2>`; last = m.date; }
    const src = `/m/${m.id}?t=${await mediaSig(env, sid, m.date)}`;
    body += m.type === "video" ? `<figure><video src="${src}" controls playsinline preload="metadata"></video><a class="dl" href="${src}" download>영상 저장하기</a></figure>` : `<figure><img src="${src}" alt="수업 사진" loading="lazy"><a class="dl" href="${src}" download>사진 저장하기</a></figure>`;
  }
  return page(`<h1>${esc(st ? st.name : "")} 수업 사진·영상</h1><p>${esc(s.academy)} · 최근 30일${ms.length ? ` · ${ms.length}개` : ""}</p>${body || "<p>아직 올라온 사진·영상이 없어요. 수업 사진이 올라오면 여기서 볼 수 있어요.</p>"}${VID_JS}`);
}

/* ---------- 영상 호환 수리: 갤럭시 영상(hev1)을 아이폰이 읽게 이름표만 hvc1로 고쳐서 내보내요 (파일은 그대로) ---------- */
async function hevcPatches(env, id, size) {
  const key = "hv:" + id, c = await getConf(env, key);
  if (c !== null) { try { return JSON.parse(c); } catch { return []; } }
  const list = []; let ok = false;
  try {
    let off = 0;
    for (let n = 0; n < 64 && off + 8 <= size; n++) {
      const h = await env.VIDEO.get("m/" + id, { range: { offset: off, length: Math.min(16, size - off) } });
      if (!h) break;
      const b = new DataView(await h.arrayBuffer());
      let len = b.getUint32(0);
      const type = String.fromCharCode(b.getUint8(4), b.getUint8(5), b.getUint8(6), b.getUint8(7));
      if (len === 1 && b.byteLength >= 16) len = Number(b.getBigUint64(8)); else if (len === 0) len = size - off;
      if (len < 8) break;
      if (type === "moov") {
        if (len <= 32 * 1048576) {
          const o = await env.VIDEO.get("m/" + id, { range: { offset: off, length: len } });
          const m = new Uint8Array(await o.arrayBuffer());
          for (let i = 0; i + 20 < m.length; i++) if (m[i] === 0x73 && m[i + 1] === 0x74 && m[i + 2] === 0x73 && m[i + 3] === 0x64 && m[i + 16] === 0x68 && m[i + 17] === 0x65 && m[i + 18] === 0x76 && m[i + 19] === 0x31) list.push(off + i + 17);
        }
        ok = true; break;
      }
      off += len;
    }
    if (off + 8 > size) ok = true;
  } catch {}
  if (ok) await setConf(env, key, JSON.stringify(list));
  return list;
}
function patchBody(body, start, list, length) {
  const set = new Map();
  for (const p of list) { set.set(p, 0x76); set.set(p + 1, 0x63); }
  let pos = start;
  const out = body.pipeThrough(new TransformStream({ transform(chunk, ctl) { const end = pos + chunk.length; for (const [p, v] of set) if (p >= pos && p < end) chunk[p - pos] = v; pos = end; ctl.enqueue(chunk); } }));
  return typeof FixedLengthStream === "function" ? out.pipeThrough(new FixedLengthStream(length)) : out; // 길이를 알려 줘야 아이폰이 재생해요
}
async function mediaFile(env, req, id, sig) {
  const m = await one(env, "SELECT * FROM media WHERE id=?", id);
  if (!m || sig !== (await mediaSig(env, m.sid, m.date))) return new Response("없는 파일이에요", { status: 404 });
  if (m.store === "r2") {
    if (!env.VIDEO) return new Response("없는 파일이에요", { status: 404 });
    const obj = await env.VIDEO.get("m/" + id, { range: req.headers });
    if (!obj) return new Response("보관 기간이 지나 지워졌어요", { status: 404 });
    const h = { "content-type": !m.mime || m.mime === "video/quicktime" ? "video/mp4" : m.mime, "accept-ranges": "bytes", "cache-control": "private, max-age=86400", etag: obj.httpEtag };
    const patches = /^video\//.test(h["content-type"]) && req.method !== "HEAD" ? await hevcPatches(env, id, obj.size) : [];
    if (obj.range && req.headers.get("range")) {
      const off = obj.range.offset ?? (obj.range.suffix != null ? obj.size - obj.range.suffix : 0), len = obj.range.length ?? obj.size - off;
      return new Response(patches.length ? patchBody(obj.body, off, patches, len) : obj.body, { status: 206, headers: { ...h, "content-range": `bytes ${off}-${off + len - 1}/${obj.size}`, "content-length": String(len) } });
    }
    return new Response(patches.length ? patchBody(obj.body, 0, patches, obj.size) : obj.body, { headers: { ...h, "content-length": String(obj.size) } });
  }
  if (!env.MEDIA) return new Response("없는 파일이에요", { status: 404 });
  const buf = await env.MEDIA.get("m:" + id, { type: "arrayBuffer", cacheTtl: 3600 });
  if (!buf) return new Response("보관 기간이 지나 지워졌어요", { status: 404 });
  if (/^video\//.test(m.mime || "")) { // 갤럭시 영상(hev1) → 아이폰용 hvc1 이름표
    const u = new Uint8Array(buf); let off = 0;
    for (let n = 0; n < 64 && off + 8 <= u.length; n++) {
      const dv = new DataView(buf, off); let len = dv.getUint32(0); const t = String.fromCharCode(u[off + 4], u[off + 5], u[off + 6], u[off + 7]);
      if (len === 1 && off + 16 <= u.length) len = Number(dv.getBigUint64(8)); else if (len === 0) len = u.length - off;
      if (len < 8) break;
      if (t === "moov") { for (let i = off; i + 20 < off + len && i + 20 < u.length; i++) if (u[i] === 0x73 && u[i + 1] === 0x74 && u[i + 2] === 0x73 && u[i + 3] === 0x64 && u[i + 16] === 0x68 && u[i + 17] === 0x65 && u[i + 18] === 0x76 && u[i + 19] === 0x31) { u[i + 17] = 0x76; u[i + 18] = 0x63; } break; }
      off += len;
    }
  }
  const h = { "content-type": m.mime === "video/quicktime" ? "video/mp4" : m.mime || "application/octet-stream", "accept-ranges": "bytes", "cache-control": "private, max-age=86400" };
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
  if (range) {
    const size = buf.byteLength, start = range[1] ? +range[1] : Math.max(0, size - +range[2]), end = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
    if (start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(buf.slice(start, end + 1), { status: 206, headers: { ...h, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(buf, { headers: { ...h, "content-length": String(buf.byteLength) } });
}

/* ---------- kakao 알림톡 ---------- */
// The approved template's #{변수} are filled from the same values the 문자 version uses.
const ATA_KINDS = ["daily", "missing", "warn", "wwarn", "disc", "weekly", "monthly", "att_in", "att_late", "att_out"];
const ALIAS = {
  "이름": "학생명", "학생": "학생명", "학생이름": "학생명", "원생명": "학생명", "자녀명": "학생명", "학원명": "학원", "학원이름": "학원",
  "수업내용": "오늘할일", "오늘수업": "오늘할일", "배운내용": "오늘할일", "진도내용": "오늘할일", "오늘배운내용": "오늘할일",
  "과제": "숙제", "오늘숙제": "숙제", "다음수업내용": "다음수업", "숙제결과": "지난숙제결과", "숙제확인": "지난숙제결과",
  "한마디": "선생님한마디", "선생님코멘트": "선생님한마디", "출결": "출석", "출석여부": "출석", "일자": "날짜", "수업일": "날짜",
  "시간": "현재시각", "도착시간": "현재시각", "반이름": "반", "클래스": "반", "횟수": "누적횟수", "미제출횟수": "누적횟수", "사진": "사진링크", "사진보기": "사진링크", "링크": "사진주소", "사진url": "사진주소",
  "오늘진도": "수업진도", "오늘의수업진도": "수업진도", "학습": "학습내용", "오늘학습내용": "학습내용", "수업활동": "학습내용",
  "태도등급": "태도", "수업태도": "태도", "피드백보기": "녹음주소", "피드백주소": "녹음주소", "피드백코드": "녹음코드", "녹음": "녹음주소", "녹음링크": "녹음주소", "녹음보기": "녹음주소", "녹음url": "녹음주소", "책제목": "책", "도서": "책", "도서명": "책", "읽은책": "책", "함께읽은책": "책", "디스커션책": "책", "수업날짜": "날짜",
  "오늘학습": "수업진도", "학습성취": "선생님한마디", "다음학습": "다음수업",
  "학원전화": "학원연락처", "학원전화번호": "학원연락처", "학원번호": "학원연락처", "연락처": "학원연락처", "전화번호": "학원연락처", "문의": "학원연락처", "문의전화": "학원연락처", "대표번호": "학원연락처", "전달사항": "선생님한마디", "선생님전달사항": "선생님한마디", "특이사항": "선생님한마디", "숙제안내": "숙제", "숙제내용": "숙제",
};
const nk = (k) => String(k).replace(/\s/g, "");
function ataValue(name, map) {
  const m = {}; for (const k of Object.keys(map)) m[nk(k)] = map[k];
  const n = nk(name);
  let v = n in m ? m[n] : ALIAS[n] in m ? m[ALIAS[n]] : n === "코멘트" && "선생님한마디" in m ? m["선생님한마디"] : undefined;
  // 알림톡은 칸을 비울 수 없어서, 빈 칸은 자연스러운 기본 문장으로 채워요
  const t = ALIAS[n] || n;
  if ((v == null || v === "") && t === "선생님한마디") v = m["기본한마디"];
  // 주간·월간 알림톡 칸 이름이 달라도(예: 학습 기간, 수업 내용 및 진도, 이해도 및 학습 성취, 숙제 수행 현황, 다음 주 학습 계획) 뜻으로 찾아 채워요
  if ((v == null || v === "") && "주간기간" in m) {
    for (const [re, k] of [[/기간/, "주간기간"], [/이해|성취|평가|코멘트|한마디|전달|특이|메모|소견/, "주간이해도"], [/숙제|과제/, "숙제완료율"], [/계획|다음/, "주간다음계획"], [/진도|수업|학습내용/, "진도"]]) if (re.test(n) && k in m && m[k] !== "") { v = m[k]; break; }
  }
  return v == null || v === "" ? "-" : String(v).slice(0, 400);
}
function ataBuild(body, map, btn) {
  const vars = {};
  for (const [, name] of (String(body) + " " + String(btn || "")).matchAll(/#\{([^{}]+)\}/g)) vars[`#{${name}}`] = ataValue(name, map);
  return { vars, text: String(body).replace(/#\{([^{}]+)\}/g, (x) => vars[x]) };
}
// 기본형 = s.ata, 쿠션멘트형 = s.ata2 (both are 알림톡 templates on the same channel); falls back to 기본형.
function ataFor(s, kind, style) {
  if (s.channel !== "ata" || !s.pfId) return null;
  const ok = (a) => a && a.id && a.body ? a : null;
  const st = style || s.style || "basic";
  return st === "cushion" ? ok(s.ata2 && s.ata2[kind]) || ok(s.ata && s.ata[kind]) : ok(s.ata && s.ata[kind]) || ok(s.ata2 && s.ata2[kind]);
}
// The app always sends against the APPROVED template text kept in SOLAPI: each template ID is looked up once
// (and again whenever the ID changes), and its content replaces whatever was pasted, so #{칸} names always match.
async function fetchTemplate(env, id) {
  const res = await fetch("https://api.solapi.com/kakao/v2/templates/" + encodeURIComponent(id), { headers: { authorization: await solapiAuth(env) } });
  const raw = await res.text(); let d = null; try { d = JSON.parse(raw); } catch {}
  if (!res.ok || !d || typeof d.content !== "string") throw new Error(errText(d, raw, res.status));
  return d;
}
async function syncAta(env, s) {
  const notes = [];
  if (!smsStatus(env).ready) return notes;
  let changed = false;
  for (const key of ["ata", "ata2"]) for (const k of Object.keys(s[key] || {})) {
    const a = s[key][k]; if (!a || !a.id || a.ok === a.id + "#2") continue;
    try { const d = await fetchTemplate(env, a.id); a.body = d.content; a.btn = (d.buttons || []).map((x) => [x.linkMo, x.linkPc, x.linkAnd, x.linkIos].filter(Boolean).join(" ")).join(" "); a.ok = a.id + "#2"; changed = true; }
    catch (e) { notes.push(`${k}: ${String(e.message || e).slice(0, 120)}`); }
  }
  if (changed) {
    let raw = {}; try { raw = JSON.parse((await getConf(env, "settings")) || "{}") || {}; } catch {}
    raw.ata = s.ata; raw.ata2 = s.ata2; await setConf(env, "settings", JSON.stringify(raw));
  }
  return notes;
}
// 쿠션형인데 쿠션멘트형 템플릿이 따로 없으면: 승인된 기본형 템플릿의 자유 문장 칸(선생님 전달사항·코멘트·학습 성취 등)
// 끝에 쿠션 멘트를 붙여서 알림톡으로 그대로 보내요. 새로 심사받을 필요가 없어요.
const FREE_VAR = /한마디|전달|코멘트|이해|성취|평가|변화|메모|소견|피드백/;
function cushionLine(kind, map, body) {
  // 템플릿 끝에 이미 "감사합니다"가 있으면 감사 인사 마무리는 겹치니 빼요
  const close = /감사/.test(String(body)) && /감사/.test(map["마무리"] || "") ? "" : map["마무리"];
  const l = kind === "daily" ? [map["출석 멘트"], map["숙제 멘트"], close] : kind === "weekly" || kind === "monthly" ? [map["주간 멘트"], close] : [close];
  return l.filter((x) => x && String(x).trim()).join(" ");
}
function out(s, kind, map, tpl) {
  map = { "학원 연락처": s.academyPhone || "", ...map }; // 모든 메시지에서 쓸 수 있어요
  const a = ataFor(s, kind, s._style);
  if (a && a.id && a.body) {
    const r = ataBuild(a.body, map, a.btn);
    const own = s.ata2 && s.ata2[kind] && s.ata2[kind].id === a.id; // 쿠션멘트형 전용 템플릿이면 그대로
    const cush = s._style === "cushion" && !own ? cushionLine(kind, map, a.body) : "";
    const key = cush && Object.keys(r.vars).find((k) => FREE_VAR.test(nk(k.slice(2, -1))) && String(a.body).includes(k));
    if (key) {
      let v = r.vars[key] === "-" ? "" : r.vars[key];
      if (v.length + cush.length + 1 > 400) v = v.slice(0, Math.max(0, 400 - cush.length - 2)) + "…";
      r.vars[key] = v ? v + "\n" + cush : cush;
      r.text = String(a.body).replace(/#\{([^{}]+)\}/g, (x) => (x in r.vars ? r.vars[x] : x));
    }
    return { text: r.text, vars: r.vars, ata: a.id };
  }
  return { text: fill(tpl != null ? tpl : s.tpl[kind], map), vars: null, ata: null };
}

/* ---------- report text ---------- */
// Picks one phrase from a list; the same student+date always gets the same phrase, so a re-made preview doesn't change.
function pick(list, seed) {
  const l = (list || []).filter(Boolean);
  if (!l.length) return "";
  let h = 2166136261;
  for (const ch of seed) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return l[(h >>> 0) % l.length];
}
function fill(tpl, map) {
  const sub = (t) => t.replace(/\{([^{}]+)\}/g, (m, k) => (k in map ? map[k] ?? "" : m));
  // a line with {칸} that came out empty (or only "라벨:") is dropped; blank lines you typed stay
  const lines = String(tpl || "").split("\n").flatMap((line) => {
    if (!/\{[^{}]+\}/.test(line)) return [line];
    const out = sub(line);
    return !out.trim() || /^[^:\n]{1,20}:\s*$/.test(out) ? [] : [out];
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
async function prevHwText(env, st, c, date) {
  const unit = c && c.kind === "group" ? "c:" + c.id : "s:" + st.id;
  const p = await one(env, "SELECT hw FROM lessonlog WHERE unit=? AND date<? ORDER BY date DESC LIMIT 1", unit, date);
  return p ? p.hw || "" : "";
}
async function dailyFor(env, s, st, date, kind = "daily") {
  const r = await one(env, "SELECT * FROM records WHERE sid=? AND date=?", st.id, date);
  if (!r) return null;
  const c = st.cls ? await one(env, "SELECT * FROM classes WHERE id=?", st.cls) : null;
  const unit = c && c.kind === "group" ? "c:" + c.id : "s:" + st.id;
  const log = await one(env, "SELECT * FROM lessonlog WHERE unit=? AND date=?", unit, date);
  if (kind === "missing" && !(r.hwprev === "none" || (s.missingPart && r.hwprev === "part"))) return null;
  const sd = st.id + date, base = { "학원": s.academy, "학생명": st.name };
  const P = (k) => fill(pick(s.phr[k], sd + k), base);
  // 학습 내용 = the 진도표 lesson's 수업 내용 column for today's lesson
  const L = log && log.cur && log.seq ? await one(env, "SELECT content FROM lessons WHERE cur=? AND seq=?", log.cur, log.seq) : null;
  const C = log && log.cur ? await one(env, "SELECT name FROM curricula WHERE id=?", log.cur) : null;
  const todayTxt = r.att === "out" ? "" : log ? log.today || "" : "";
  const ev = evalText(r), evOn = s.evalMsg !== false && ev, plus = (t) => (evOn ? (t ? t + "\n" + ev : ev) : t);
  // 마무리 한마디: 숙제·컨디션·참여도가 좋지 않은 날에 "즐겁게 참여했어요"가 나가지 않도록 상황에 맞는 쿠션 멘트를 써요.
  // (컨디션 신호등은 강사용이라 '퇴원' 같은 말은 절대 내보내지 않아요)
  const struggle = r.mood === "o" || r.mood === "r";
  const lowDay = r.hwprev === "none" || r.hwprev === "part" || lv(r.part) === 1 || lv(r.focus) === 1;
  const basicNote = r.att === "out" ? "오늘은 결석했어요. 다음 시간에 만나요."
    : struggle ? plus(pick(["오늘은 수업 중에 조금 힘들어하는 모습이 보였어요. 다음 시간에도 곁에서 잘 살피며 응원하겠습니다.", "오늘은 집중하기 쉽지 않은 모습이었어요. 아이의 마음을 살피며 차분히 지도하겠습니다. 가정에서도 따뜻한 격려 부탁드립니다."], sd + "note"))
    : r.writing === "none" && (s.phr.wnone || []).length ? plus(P("wnone"))
    : lowDay ? plus(pick(["오늘은 숙제와 수업 참여에서 아쉬운 점이 있었어요. 다음 시간에는 더 잘할 수 있도록 곁에서 돕겠습니다.", "아쉬운 부분이 있었지만 끝까지 자리를 지켰어요. 다음 시간에 한 걸음 더 나아가도록 함께 이끌겠습니다."], sd + "note"))
    : plus(pick(["오늘도 수업에 성실하게 참여했어요.", "오늘도 즐겁게 열심히 참여했어요.", "오늘 수업도 잘 따라왔어요."], sd + "note"));
  return out(s, kind, {
    "평가": ev,
    // 원장님 템플릿: 오늘의 수업 진도 = 오늘 할 일, 오늘 학습 내용 = 다음 수업 칸 그대로
    "수업 진도": todayTxt,
    "학습 내용": (log && log.next) || "",
    "기본 한마디": basicNote,
    "인사": P("greet"), "마무리": P("close"),
    "출석 멘트": r.att === "late" ? P("late") : r.att === "out" ? P("out") : "",
    "숙제 멘트": r.att === "out" ? "" : r.hwprev === "done" ? P("done") : r.hwprev === "part" ? P("part") : r.hwprev === "none" ? P("none") : "",
    "학원": s.academy, "학생명": st.name, "반": c ? c.name : "", "날짜": dLabel(date), "지난 숙제 내용": await prevHwText(env, st, c, date),
    ...(await (async () => { const u = kind === "daily" ? await photoLink(env, s, st.id, date) : ""; return { "사진 링크": u ? "오늘 수업 사진 보기 ▶ " + u : "", "사진 주소": u, "사진코드": `${st.id}.${await gallerySig(env, st.id)}` }; })()),
    "출석": ATT[r.att] || "", "오늘 할 일": r.att === "out" ? "" : log ? log.today : "", "다음 수업": log ? log.next : "",
    "숙제": log ? log.hw : "", "지난 숙제 결과": HW[r.hwprev] || "", "라이팅": WR[wrOf(r)] || "", "라이팅 완성": WR[wrOf(r)] || "", "선생님 한마디": r.note ? plus(r.note) : evOn ? basicNote : "",
  });
}
// Homework missed since the last warning sent to this parent; a message when it reaches the set count.
async function missCount(env, s, sid, date) {
  const last = await one(env, "SELECT date FROM msgs WHERE kind='warn' AND sid=? AND status='sent' AND date<? ORDER BY date DESC LIMIT 1", sid, date);
  const kinds = s.warnPart ? "('none','part')" : "('none')";
  return all(env, `SELECT date, hwprev FROM records WHERE sid=? AND date<=? AND date>? AND hwprev IN ${kinds} ORDER BY date`, sid, date, last ? last.date : "0000-00-00");
}
async function warnFor(env, s, st, date) {
  const r = await one(env, "SELECT hwprev FROM records WHERE sid=? AND date=?", st.id, date);
  if (!r || !(r.hwprev === "none" || (s.warnPart && r.hwprev === "part"))) return null;
  const miss = await missCount(env, s, st.id, date);
  if (miss.length < Math.max(1, Number(s.warnCount) || 5)) return null;
  const c = st.cls ? await one(env, "SELECT name FROM classes WHERE id=?", st.cls) : null;
  const base = { "학원": s.academy, "학생명": st.name };
  return out(s, "warn", {
    ...base, "반": c ? c.name : "", "날짜": dLabel(date), "인사": fill(pick(s.phr.greet, st.id + date + "greet"), base),
    "마무리": fill(pick(s.phr.close, st.id + date + "close"), base),
    "누적 횟수": String(miss.length), "누적 날짜": miss.map((m) => `${+m.date.slice(5, 7)}/${+m.date.slice(8)}`).join(", "),
  });
}
// 라이팅 미완료: 지난 라이팅 알림 이후, 최근 N번 수업(출석한 날) 중 미완료가 기준 횟수 이상이면 알림. 미완료인 날에만 만들어요.
async function writingMiss(env, s, sid, date) {
  const last = await one(env, "SELECT date FROM msgs WHERE kind='wwarn' AND sid=? AND status='sent' AND date<? ORDER BY date DESC LIMIT 1", sid, date);
  const win = Math.max(1, Number(s.wwWindow) || 12);
  const rs = await all(env, "SELECT date, writing FROM records WHERE sid=? AND date<=? AND date>? AND att IN ('in','late') ORDER BY date DESC LIMIT ?", sid, date, last ? last.date : "0000-00-00", win);
  return rs.filter((r) => r.writing === "none").reverse();
}
async function wwarnFor(env, s, st, date) {
  const r = await one(env, "SELECT writing FROM records WHERE sid=? AND date=?", st.id, date);
  if (!r || r.writing !== "none") return null;
  const miss = await writingMiss(env, s, st.id, date);
  const need = Math.max(1, Number(s.wwCount) || 5);
  if (miss.length < need) return null;
  // 알림톡 문구에 "누적 5회"처럼 횟수가 적혀 있어도 맞도록, 가장 최근 미완료 need번과 그 첫 날부터 오늘까지를 집계 기간으로 보여 줘요
  const shown = miss.slice(-need), md = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
  const c = st.cls ? await one(env, "SELECT name FROM classes WHERE id=?", st.cls) : null;
  const base = { "학원": s.academy, "학생명": st.name };
  return out(s, "wwarn", {
    ...base, "반": c ? c.name : "", "날짜": dLabel(date), "인사": fill(pick(s.phr.greet, st.id + date + "greet"), base),
    "마무리": fill(pick(s.phr.close, st.id + date + "close"), base), "기준 수업": String(Math.max(1, Number(s.wwWindow) || 12)),
    "누적 횟수": String(shown.length), "누적 날짜": shown.map((m) => md(m.date)).join(", "),
    "집계 기간": `${md(shown[0].date)}~${md(date)}`, "기간": `${md(shown[0].date)}~${md(date)}`,
  });
}
// 녹음을 올린 날(한국 시간) — 디스커션 안내는 '수업한 날'이 아니라 '녹음을 올린 날' 저녁에 나가요
const UP_DAY = "date(at/1000 + 32400, 'unixepoch')";
// 사진·녹음을 올리거나 지우면 아직 안 보낸 미리보기를 맞춰요. 녹음은 미리보기 시간이 지났으면 디스커션 안내를 바로 만들어 둬요
async function syncMediaMsgs(env, type, date, sid, at) {
  if (type === "audio") {
    const last = await one(env, "SELECT MAX(at) AS at FROM media WHERE sid=? AND date=? AND type='audio'", sid, date);
    const t = (last && last.at) || at;
    date = t ? new Date(t + 9 * 3600e3).toISOString().slice(0, 10) : today(); // 녹음 안내는 올린 날 기준
    if ((await getConf(env, `composed:disc:${date}`)) || (await one(env, "SELECT 1 AS x FROM msgs WHERE kind='disc' AND date=? AND sid=?", date, sid))) await compose(env, "disc", date, { only: new Set([sid]) });
  } else if (await getConf(env, `composed:daily:${date}`)) await compose(env, "daily", date, { only: new Set([sid]) });
}
// 디스커션 녹음 안내: 그날(date) 그 학생 녹음을 올렸을 때만 만들어요.
// 수업한 날이 지나서 올려도(날짜 바를 수업한 날로 옮겨 올림) 올린 날 저녁에 나가고, 안내에는 수업한 날짜·그날 책이 들어가요.
async function discFor(env, s, st, upDay) {
  const m = await one(env, `SELECT MAX(date) AS d FROM media WHERE sid=? AND type='audio' AND ${UP_DAY}=?`, st.id, upDay);
  if (!m || !m.d) return null;
  const date = m.d;
  // 선생님 피드백(태도·디스커션)이 있어야 안내가 나가요. 피드백 페이지가 비어 있으면 보내지 않아요
  const fb = await one(env, "SELECT att, body FROM discfb WHERE sid=? AND date=?", st.id, date);
  if (!fb || !fb.att || !fb.body) return null;
  const c = st.cls ? await one(env, "SELECT name FROM classes WHERE id=?", st.cls) : null;
  const base = { "학원": s.academy, "학생명": st.name }, code = await discCode(env, st.id, date);
  return out(s, "disc", {
    ...base, "반": c ? c.name : "", "날짜": dLabel(date), "책": await discBook(env, st, st.id, date),
    "인사": fill(pick(s.phr.greet, st.id + date + "greet"), base), "마무리": fill(pick(s.phr.close, st.id + date + "close"), base),
    "녹음 주소": s.baseUrl ? `${s.baseUrl}/r/${code}` : "", "녹음코드": code,
    "태도": fb.att,
  });
}
async function periodFor(env, s, st, from, to, kind) {
  const rs = await all(env, "SELECT * FROM records WHERE sid=? AND date>=? AND date<=? ORDER BY date", st.id, from, to);
  if (!rs.length) return null;
  const c = st.cls ? await one(env, "SELECT * FROM classes WHERE id=?", st.cls) : null;
  const unit = c && c.kind === "group" ? "c:" + c.id : "s:" + st.id;
  const logs = await all(env, "SELECT date, today, next FROM lessonlog WHERE unit=? AND date>=? AND date<=? ORDER BY date", unit, from, to);
  const n = (a) => rs.filter((r) => r.att === a).length;
  const hws = rs.filter((r) => r.hwprev);
  const done = hws.filter((r) => r.hwprev === "done").length;
  const miss = hws.filter((r) => r.hwprev === "none").length;
  const topics = logs.map((l) => l.today).filter(Boolean);
  // 진도 = 그 기간에 읽은 책 (이 학원은 오늘진도에 그날 읽은 책을 적어요)
  // 읽은 순서대로 한 줄에 한 권, 똑같이 적힌 건 한 번만, 같은 책의 다른 챕터("Holes (Ch1-5)", "Holes (Ch6-10)")는 한 줄로 묶어요
  const bookOf = (t) => t.replace(/\s*[([{].*$/, "").replace(/\s*[-–:]\s*(ch|chapter|unit|p)\.?\s*\d.*$/i, "").trim() || t;
  const books = [];
  for (const t of [...new Set(topics.map((x) => x.trim()).filter(Boolean))]) { const b = books.find((x) => x.key === bookOf(t)); if (b) b.items.push(t); else books.push({ key: bookOf(t), items: [t] }); }
  const MAXB = 15, prog = books.slice(0, MAXB).map((b) => b.items.join(", ")).join("\n") + (books.length > MAXB ? `\n외 ${books.length - MAXB}권` : "");
  const sd = st.id + to, base = { "학원": s.academy, "학생명": st.name };
  const P = (k) => fill(pick(s.phr[k], sd + k), base);
  const rate = hws.length ? done / hws.length : null;
  // 평가 요약 + 지난 기간과 비교 (예: "수업 참여도 평균 매우 좋음 · 테스트 평균 90점 (지난달 82점)")
  const E = evalStats(rs), days = Math.round((new Date(to) - new Date(from)) / 864e5) + 1;
  const pFrom = kind === "monthly" ? monthStart(addDays(from, -1)) : addDays(from, -days), pTo = addDays(from, -1);
  const PE = evalStats(await all(env, "SELECT * FROM records WHERE sid=? AND date>=? AND date<=?", st.id, pFrom, pTo));
  const lastW = kind === "monthly" ? "지난달" : "지난주";
  const evSum = [E.part != null ? `수업 참여도 ${lvName(E.part)}` : "", E.focus != null ? `집중도 ${lvName(E.focus)}` : "",
    E.testAvg != null ? `테스트 평균 ${Math.round(E.testAvg)}점` + (PE.testAvg != null ? ` (${lastW} ${Math.round(PE.testAvg)}점)` : "") : ""].filter(Boolean).join(" · ");
  const cmt = rs.map((r) => r.note).filter(Boolean).join(" / "), evOn = s.evalMsg !== false && evSum;
  // 라이팅 완성 현황: 이 기간 등원한 날 중 완료한 날 (칸을 비운 날 = 완료)
  const came = rs.filter((r) => r.att === "in" || r.att === "late"), wMiss = came.filter((r) => wrOf(r) === "none");
  const wTxt = came.length ? `${came.length}회 중 ${came.length - wMiss.length}회 완성` : "";
  return out(s, kind, {
    "라이팅 완성": wTxt, "라이팅 미완료 날짜": wMiss.map((r) => `${+r.date.slice(5, 7)}/${+r.date.slice(8)}`).join(", "),
    "평가 요약": evSum,
    "인사": P("greet"), "마무리": P("close"),
    "주간 멘트": rate == null ? "" : rate >= 0.8 ? P("weekGood") : rate >= 0.5 ? P("weekMid") : P("weekLow"),
    "학원": s.academy, "학생명": st.name, "반": c ? c.name : "", "기간": `${+from.slice(5, 7)}/${+from.slice(8)}~${+to.slice(5, 7)}/${+to.slice(8)}`,
    "출석 요약": `출석 ${n("in")}회` + (n("late") ? `, 지각 ${n("late")}회` : "") + (n("out") ? `, 결석 ${n("out")}회` : ""),
    "숙제 완료율": hws.length ? `${Math.round((done / hws.length) * 100)}% (${done}/${hws.length})` + (miss ? `, 미제출 ${miss}회` : "") : "",
    "진도": prog, "코멘트": evOn ? [cmt, evSum].filter(Boolean).join("\n") : cmt,
    "주간 기간": `${+from.slice(5, 7)}/${+from.slice(8)}~${+to.slice(5, 7)}/${+to.slice(8)}`,
    "대상 월": `${+to.slice(0, 4)}년 ${+to.slice(5, 7)}월`,
    "보완 사항": miss ? `숙제 미제출 ${miss}회가 있었어요. 가정에서도 숙제 제출을 함께 챙겨 주세요.` : "특별히 보완할 부분 없이 잘 따라오고 있어요.",
    "주간 이해도": (evOn ? [cmt, evSum].filter(Boolean).join("\n") : cmt) || (rate == null || rate >= 0.8 ? P("weekGood") : rate >= 0.5 ? P("weekMid") : P("weekLow")),
    "주간 다음 계획": [...logs].reverse().map((l) => l.next).find(Boolean) || "",
  });
}
const SUBJECT = { daily: "오늘 수업 안내", missing: "숙제 안내", warn: "숙제 누적 안내", wwarn: "라이팅 안내", disc: "디스커션 녹음 안내", weekly: "주간 리포트", monthly: "월간 리포트" };
// 기본 기간: 주간은 그 주 월요일~(기준일 또는 전날). 월요일처럼 그 주가 비면 지난주 월~일.
// 월간은 그달 1일~기준일. 1~7일처럼 달 초면 지난달 전체.
function rangeFor(kind, date, s) {
  if (kind === "weekly") {
    const from = weekStart(date), to = s && s.weeklySkipDay ? addDays(date, -1) : date;
    return from <= to ? [from, to] : [addDays(from, -7), addDays(from, -1)];
  }
  if (kind === "monthly") {
    if (+date.slice(8) <= 7) { const e = addDays(monthStart(date), -1); return [monthStart(e), e]; }
    return [monthStart(date), date];
  }
  return [date, date];
}
// 화면에서 직접 고른 기간이 있으면 그걸 써요 (주간·월간)
async function rangeOf(env, kind, date, s) {
  if (kind === "weekly" || kind === "monthly") {
    const v = jparse(await getConf(env, `range:${kind}:${date}`), null);
    if (Array.isArray(v) && isDate(v[0]) && isDate(v[1]) && v[0] <= v[1]) return v;
  }
  return rangeFor(kind, date, s);
}
async function compose(env, kind, date, opt = {}) {
  const s = await settings(env);
  if (s.channel === "ata") await syncAta(env, s);
  const [from, to] = await rangeOf(env, kind, date, s);
  const sts = kind === "disc" ? await all(env, `SELECT * FROM students WHERE active=1 AND (id IN (SELECT DISTINCT sid FROM media WHERE type='audio' AND ${UP_DAY}=?) OR id IN (SELECT sid FROM msgs WHERE kind='disc' AND date=?))`, date, date)
    : await all(env, "SELECT * FROM students WHERE active=1 AND id IN (SELECT DISTINCT sid FROM records WHERE date>=? AND date<=?)", from, to);
  const have = new Map((await all(env, "SELECT id, sid, edited, status, style, hold FROM msgs WHERE kind=? AND date=?", kind, date)).map((m) => [m.sid, m]));
  const recs = kind === "weekly" && s.weeklySkipDay ? [] : await all(env, "SELECT sid, cls, hold, att, hwprev, note, part, focus, tests, skills, writing FROM records WHERE date=?", date);
  const holds = new Map(recs.map((r) => [r.sid, effHold(r)]));
  // 선생님이 그날 그 반을 전혀 건드리지 않았으면(진도·숙제·한마디·평가 아무것도 저장 안 함) 그 반 일간 레포트는 "미작성"으로 자동 발송에서 빼요.
  // 출석만 찍힌 것(학생증 등)은 건드린 것으로 보지 않아요. 저녁 문자를 "자동 발송"으로 직접 바꾼 학생은 그대로 보내요.
  if (kind === "daily") {
    const byId = new Map(sts.map((st) => [st.id, st]));
    const clsOf = (sid) => { const st = byId.get(sid); return (st && st.cls) || null; };
    const touched = new Set();
    for (const l of await all(env, "SELECT unit FROM lessonlog WHERE date=?", date)) {
      if (l.unit.startsWith("c:")) touched.add(l.unit.slice(2));
      else { const c = clsOf(l.unit.slice(2)); touched.add(c || l.unit); }
    }
    for (const r of recs) if (r.hwprev || r.writing || String(r.note || "").trim() || r.part != null || r.focus != null || r.tests || r.skills) touched.add(clsOf(r.sid) || r.cls || "s:" + r.sid);
    for (const r of recs) {
      if (holds.get(r.sid) || r.hold === "auto") continue;
      if (!touched.has(clsOf(r.sid) || r.cls || "s:" + r.sid)) holds.set(r.sid, "미작성");
    }
  }
  const stmts = [];
  let made = 0;
  for (const st of sts) {
    if (opt.only && !opt.only.has(st.id)) continue;
    const m = have.get(st.id);
    if (m && (m.status === "sent" || m.status === "deleted" || (m.edited && !opt.force))) continue;
    if (m && opt.onlyNew) continue;
    const style = (m && m.style) || opt.style || s.style || "basic", sx = { ...s, _style: style };
    const res = kind === "disc" ? await discFor(env, sx, st, date) : kind === "warn" ? await warnFor(env, sx, st, date) : kind === "wwarn" ? await wwarnFor(env, sx, st, date) : kind === "daily" || kind === "missing" ? await dailyFor(env, sx, st, date, kind) : await periodFor(env, sx, st, from, to, kind);
    const text = res && res.text, vars = res && res.vars ? JSON.stringify(res.vars) : null, ata = res ? res.ata : null;
    if (!text) { if (m && m.status !== "sent" && !m.edited) stmts.push(env.DB.prepare("DELETE FROM msgs WHERE id=?").bind(m.id)); continue; }
    const hold = kind === "disc" ? null : holds.get(st.id) || null;
    // held → not checked (no auto-send); hold just removed → checked again
    if (m) stmts.push(env.DB.prepare("UPDATE msgs SET text=?, vars=?, ata=?, style=?, edited=0, checked=CASE WHEN ? IS NOT NULL THEN 0 WHEN hold IS NOT NULL AND ?=0 THEN 1 ELSE checked END, hold=? WHERE id=?").bind(text, vars, ata, style, hold, (kind === "weekly" && !s.weeklyAuto) || (kind === "monthly" && !s.monthlyAuto) ? 1 : 0, hold, m.id));
    else stmts.push(env.DB.prepare("INSERT INTO msgs (id, kind, date, sid, text, vars, ata, style, hold, checked) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(rand(), kind, date, st.id, text, vars, ata, style, hold, hold || (kind === "weekly" && !s.weeklyAuto) || (kind === "monthly" && !s.monthlyAuto) ? 0 : 1));
    made++;
  }
  if (stmts.length) await env.DB.batch(stmts);
  return made;
}
async function sendDrafts(env, kind, date, ids) {
  const s = await settings(env);
  const rows = await all(env, `SELECT m.id, m.text, m.vars, m.ata, m.edited, m.kakao, st.phone FROM msgs m JOIN students st ON st.id=m.sid WHERE m.kind=? AND m.date=? AND m.checked=1 AND m.status IN ('draft','failed')`, kind, date);
  const list = rows.filter((r) => !ids || ids.has(r.id)).map((r) => ({ id: r.id, to: r.phone, text: r.text, ata: r.ata && r.vars && !r.edited && r.kakao !== 0 && s.pfId ? { pfId: s.pfId, templateId: r.ata, variables: JSON.parse(r.vars) } : null }));
  if (!list.length) return { sent: 0, failed: 0 };
  const res = await sendMany(env, list, `[${s.academy}] ${SUBJECT[kind]}`);
  const okIds = list.filter((x) => !res.get(x.id)).map((x) => x.id);
  const now = Date.now(), stmts = [];
  if (okIds.length) stmts.push(env.DB.prepare(`UPDATE msgs SET status='sent', err=NULL, at=?, sends=sends+1 WHERE id IN (${okIds.map(() => "?").join(",")})`).bind(now, ...okIds));
  for (const x of list) if (res.get(x.id)) stmts.push(env.DB.prepare("UPDATE msgs SET status='failed', err=?, at=? WHERE id=?").bind(res.get(x.id), now, x.id));
  await env.DB.batch(stmts);
  return { sent: okIds.length, failed: list.length - okIds.length };
}

/* ---------- cron (every 10 minutes) ---------- */
async function tick(env) {
  await init(env);
  const s = await settings(env), d = today(), t = hhmm();
  // 하루 한 번: 30일 지난 사진·영상 정리 (R2는 직접 지워야 해요)
  if (!(await getConf(env, "mclean:" + d))) {
    await setConf(env, "mclean:" + d, "1");
    const old = await all(env, "SELECT id, store FROM media WHERE at < ? LIMIT 500", Date.now() - MEDIA_TTL * 1000);
    for (const m of old) { if (m.store === "r2" && env.VIDEO) await env.VIDEO.delete("m/" + m.id).catch(() => {}); }
    if (old.length) await env.DB.batch(old.map((m) => env.DB.prepare("DELETE FROM media WHERE id=?").bind(m.id)));
  }
  const kinds = ["daily"];
  if (s.missingAuto) kinds.push("missing");
  if (s.warnOn) kinds.push("warn");
  if (s.wwOn) kinds.push("wwarn");
  if (s.weekly && dow(d) === Number(s.weeklyDay)) kinds.push("weekly");
  if (s.monthly && isLastDay(d)) kinds.push("monthly");
  for (const k of kinds) {
    if (t >= s.composeTime && !(await getConf(env, `composed:${k}:${d}`))) {
      await compose(env, k, d);
      await setConf(env, `composed:${k}:${d}`, "1");
    }
    if (s.autoSend && (k !== "weekly" || s.weeklyAuto) && (k !== "monthly" || s.monthlyAuto) && t >= s.sendTime && !(await getConf(env, `sent:${k}:${d}`))) {
      await compose(env, k, d); // 미리보기 뒤에 저장한 기록·레포트 작성 여부까지 발송 직전에 다시 맞춰요
      await sendDrafts(env, k, d);
      await setConf(env, `sent:${k}:${d}`, "1");
    }
  }
  // 디스커션 녹음 안내: 일간과 따로 정한 시간에 (미리보기는 30분 전). 녹음+피드백을 올린 학생에게만 만들어져요
  {
    const dt = s.discTime || "20:30", [hh, mm] = dt.split(":").map(Number), pm = Math.max(0, hh * 60 + mm - 30);
    const dct = `${String(Math.floor(pm / 60)).padStart(2, "0")}:${String(pm % 60).padStart(2, "0")}`;
    if (t >= dct && !(await getConf(env, `composed:disc:${d}`))) { await compose(env, "disc", d); await setConf(env, `composed:disc:${d}`, "1"); }
    if (s.discAuto !== false && t >= dt && !(await getConf(env, `sent:disc:${d}`))) { await compose(env, "disc", d); await sendDrafts(env, "disc", d); await setConf(env, `sent:disc:${d}`, "1"); }
  }
  // 실패한 메시지만 밤 9시, 10시에 한 번씩 더 보내요 (그 사이 직접 다시 보내서 성공한 건 빠져요)
  if (s.retryFailed !== false) for (const [at, until] of [["21:00", "22:00"], ["22:00", "23:59"]]) {
    if (t < at || t >= until || (await getConf(env, `retry:${at}:${d}`))) continue;
    await setConf(env, `retry:${at}:${d}`, "1");
    for (const k of Object.keys(SUBJECT)) {
      const ids = new Set((await all(env, "SELECT id FROM msgs WHERE kind=? AND date=? AND status='failed' AND checked=1", k, d)).map((x) => x.id));
      if (ids.size) await sendDrafts(env, k, d, ids);
    }
  }
}

/* ---------- 숙제함 연결 (학생증·별점) ---------- */
// 숙제함 앱(별도 Worker)의 주소와 연동 키를 저장해 두고, 학생을 전화번호+이름으로 짝지어요.
// 연결하지 않으면 아무 일도 하지 않아요 (다른 학원에서 이 앱만 써도 그대로 동작).
const nm = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();
async function hbConf(env) { return { url: (await getConf(env, "hbUrl")) || "", key: (await getConf(env, "hbKey")) || "" }; }
async function hbFetch(env, path, body, conf) {
  const c = conf || (await hbConf(env));
  if (!c.url || !c.key) throw new HttpError(400, "숙제함 주소와 연동 키를 먼저 넣어 주세요.");
  let res;
  try { res = await fetch(c.url + path, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + c.key, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) { throw new HttpError(502, "숙제함에 연결하지 못했어요. 주소를 확인해 주세요."); }
  const d = await res.json().catch(() => null);
  // 401은 이 앱의 로그아웃과 헷갈리지 않게 400으로 바꿔서 알려요
  if (res.status === 401) throw new HttpError(400, "숙제함 연동 키가 맞지 않아요. 숙제함 설정 탭의 키를 다시 붙여 넣어 주세요.");
  if (!res.ok || !d) throw new HttpError(502, "숙제함에서 응답을 받지 못했어요" + (d && d.message ? ": " + d.message : ` (${res.status})`) + ". 숙제함이 최신 버전인지 확인해 주세요.");
  return d;
}
// 이미 연결된 학생은 그대로 두고, 새로 짝지을 수 있는 학생만 연결해요.
function hbPlan(cm, hb) {
  const hbById = new Map(hb.map((h) => [h.id, h]));
  const taken = new Set(), out = new Map(); // cm id -> hb row
  for (const s of cm) if (s.hb && hbById.has(s.hb) && !taken.has(s.hb)) { taken.add(s.hb); out.set(s.id, hbById.get(s.hb)); }
  const free = () => hb.filter((h) => !taken.has(h.id));
  const pick = (s, h) => { taken.add(h.id); out.set(s.id, h); };
  // 1) 이름 + 학부모 번호가 같은 학생 (형제자매도 이름으로 구분돼요)
  for (const s of cm) {
    if (out.has(s.id) || !s.phone) continue;
    const c = free().filter((h) => nm(h.name) === nm(s.name) && digits(h.phone) === s.phone);
    if (c.length === 1) pick(s, c[0]);
  }
  // 2) 번호가 한쪽에 없을 때: 이름이 양쪽 모두에서 딱 한 명뿐이면
  for (const s of cm) {
    if (out.has(s.id)) continue;
    const c = free().filter((h) => nm(h.name) === nm(s.name));
    const sameCm = cm.filter((x) => !out.has(x.id) && nm(x.name) === nm(s.name));
    if (c.length === 1 && sameCm.length === 1 && (!s.phone || !digits(c[0].phone))) pick(s, c[0]);
  }
  return out;
}

// 출석 저장 + 미리보기 다시 만들기 + (켜져 있으면) 학부모 즉시 알림. 출석 버튼이 써요.
async function setAttend(env, me, st, c, date, att, holdIn) {
    if (att) await run(env, "INSERT INTO records (sid, date, cls, att, by, at) VALUES (?,?,?,?,?,?) ON CONFLICT(sid, date) DO UPDATE SET att=excluded.att, cls=excluded.cls, by=excluded.by, at=excluded.at", st.id, date, c.id, att, me.name, Date.now());
    else await env.DB.batch([env.DB.prepare("DELETE FROM records WHERE sid=? AND date=? AND hwprev IS NULL AND writing IS NULL AND (note IS NULL OR note='') AND hold IS NULL").bind(st.id, date), env.DB.prepare("UPDATE records SET att=NULL WHERE sid=? AND date=?").bind(st.id, date)]);
    for (const k of ["daily", "missing"]) if (await hasMsgs(env, k, date)) await compose(env, k, date, { only: new Set([st.id]) });
    // instant parent alert (today only, once per kind per day)
    const s = await settings(env), on = { in: s.notifyIn, late: s.notifyLate, out: s.notifyOut };
    let sms = null;
    // 결강·보강·미작성으로 표시된 학생에게는 "도착하지 않았어요" 같은 즉시 알림을 보내지 않아요
    const rec0 = await one(env, "SELECT hold FROM records WHERE sid=? AND date=?", st.id, date);
    const holdNow = HOLD.includes(holdIn) ? holdIn : rec0 ? rec0.hold : null;
    const skipAlert = ["결강", "미작성", "보강"].includes(holdNow);
    if (att && on[att] && date === today() && st.phone && !skipAlert) {
      const kind = "att_" + att;
      const ins = await run(env, "INSERT OR IGNORE INTO msgs (id, kind, date, sid, text, status) VALUES (?,?,?,?,?, 'draft')", rand(), kind, date, st.id, "");
      if (ins.meta.changes) {
        const o = out(s, kind, { "학원": s.academy, "학생명": st.name, "반": c.name, "수업 시간": c.time || "", "날짜": dLabel(date), "현재 시각": hhmm(), "출석": ATT[att], "인사": fill(pick(s.phr.greet, st.id + date + "greet"), { "학원": s.academy, "학생명": st.name }), "마무리": fill(pick(s.phr.close, st.id + date + "close"), { "학원": s.academy, "학생명": st.name }) }, s.atpl[att]);
        const text = o.text;
        const r = await sendOne(env, st.phone, text, `[${s.academy}] 출결 안내`, o.ata ? { pfId: s.pfId, templateId: o.ata, variables: o.vars } : null);
        await run(env, "UPDATE msgs SET text=?, status=?, err=?, at=? WHERE kind=? AND date=? AND sid=?", text, r.ok ? "sent" : "failed", r.ok ? null : r.msg, Date.now(), kind, date, st.id);
        sms = r.ok ? "sent" : r.msg;
      } else sms = "already";
    }
  return sms;
}

/* ---------- permission helpers ---------- */
async function myClasses(env, me) {
  return me.role === "director"
    ? all(env, "SELECT * FROM classes ORDER BY sort, name")
    : all(env, "SELECT * FROM classes WHERE teacher=? OR teacher IS NULL OR teacher='' ORDER BY sort, name", me.id);
}
async function canClass(env, me, cid) {
  if (me.role === "director") return true;
  const c = await one(env, "SELECT teacher FROM classes WHERE id=?", cid);
  return !!(c && (c.teacher === me.id || !c.teacher)); // 담당 선생님을 비워 둔 반은 모든 선생님이 함께 써요
}
const director = (me) => { if (me.role !== "director") throw new HttpError(403, "원장님만 할 수 있어요."); };

/* ---------- API ---------- */
async function api(req, env, path) {
  await init(env);
  const M = req.method, url = new URL(req.url);
  const body = async () => (M === "GET" ? {} : await req.json().catch(() => ({})));

  if (path === "/api/auth/state") {
    // 로그인은 이름 구분 없이 하나의 비밀번호(기본 0000)로 통일
    // 원장 + 비밀번호를 정한 선생님 (선생님이 없으면 로그인 화면에 이름 버튼이 안 보여요)
    const ts = await all(env, "SELECT id, name, room FROM teachers WHERE pw IS NOT NULL ORDER BY sort, name");
    return json({ setup: !!(await getConf(env, "dpw")), people: [{ id: "director", name: "원장" }, ...ts] });
  }
  if (path === "/api/auth/setup" && M === "POST") {
    if (await getConf(env, "dpw")) return fail(409, "이미 원장 비밀번호가 있어요.");
    const b = await body(), pw = String(b.password || ""), academy = clip(b.academy, 30);
    if (!academy) return fail(400, "학원 이름을 입력해 주세요.");
    if (pw.length < 6) return fail(400, "비밀번호는 6자 이상으로 정해 주세요.");
    const r = await run(env, "INSERT OR IGNORE INTO config (k,v) VALUES ('dpw',?)", await pwHash(pw));
    if (!r.meta.changes) return fail(409, "이미 원장 비밀번호가 있어요.");
    await setConf(env, "dver", "1");
    { const old = await getConf(env, "settings"), cur = old ? JSON.parse(old) : {}; await setConf(env, "settings", JSON.stringify({ ...cur, academy })); }
    return json({ token: await makeToken(env, "director", "1") });
  }
  if (path === "/api/auth/login" && M === "POST") {
    const b = await body(), who = String(b.who || "director");
    if (who !== "director") {
      // 선생님 로그인: 관리 → 선생님에서 원장님이 정해 준 비밀번호
      if (await limited(env, "login:" + who)) return fail(429, "비밀번호를 여러 번 틀렸어요. 30분 뒤에 다시 해 주세요.");
      const t = await one(env, "SELECT id, pw, ver FROM teachers WHERE id=?", who);
      if (!t || !t.pw || !(await pwOk(String(b.password || "").trim(), t.pw))) { await bump(env, "login:" + who); return fail(401, "비밀번호가 맞지 않아요."); }
      await run(env, "DELETE FROM fails WHERE k=?", "login:" + who);
      return json({ token: await makeToken(env, t.id, String(t.ver)) });
    }
    if (await limited(env, "login:" + who)) return fail(429, "비밀번호를 여러 번 틀렸어요. 30분 뒤에 다시 해 주세요.");
    let ok = false, ver = null;
    // 원장 비밀번호: 앱에서 정한 비밀번호(처음 설정·관리 탭에서 바꾼 것) 또는 Cloudflare의 ADMIN_PASSWORD.
    // 둘 다 없을 때만 처음 쓰는 기본값 0000을 받아요.
    const pw = String(b.password || "").trim(), envPw = String(env.ADMIN_PASSWORD || "").trim(), dpw = await getConf(env, "dpw");
    ok = (!!envPw && pw === envPw) || (!!dpw && pw && (await pwOk(pw, dpw))) || (!envPw && !dpw && pw === "0000");
    ver = await getConf(env, "dver");
    if (!ok) { await bump(env, "login:" + who); return fail(401, "비밀번호가 맞지 않아요."); }
    await run(env, "DELETE FROM fails WHERE k=?", "login:" + who);
    return json({ token: await makeToken(env, who, ver) });
  }

  const me = await whoami(env, req);
  if (!me) return fail(401, "다시 로그인해 주세요.");
  if (path === "/api/me") {
    const s0 = await settings(env), origin = url.origin;
    if (!/localhost|127\.0\.0\.1/.test(origin) && s0.baseUrl !== origin) await setConf(env, "settings", JSON.stringify({ ...JSON.parse((await getConf(env, "settings")) || "{}"), baseUrl: origin }));
  }
  if (path === "/api/me") return json({ me, today: today(), sms: smsStatus(env), settings: await settings(env) });

  /* ----- day view ----- */
  if (path === "/api/day" && M === "GET") {
    const date = isDate(url.searchParams.get("date")) ? url.searchParams.get("date") : today();
    const all_ = true; // 요일을 쓰지 않아요: 모든 반·모든 학생을 매일 보여 줘요
    // a student with own days comes only on those days; others follow the class days
    const dd = String(dow(date)), onDay = (days) => String(days || "").split(",").includes(dd);
    const own = await all(env, "SELECT cls, days FROM students WHERE active=1 AND days IS NOT NULL");
    const cls = (await myClasses(env, me)).filter((c) => all_ || onDay(c.days) || own.some((x) => x.cls === c.id && onDay(x.days)));
    const out = [];
    for (const c of cls) {
      const sts = (await all(env, "SELECT id, name, phone, cur, start, days, rot FROM students WHERE cls=? AND active=1 ORDER BY name", c.id)).filter((st) => all_ || (st.days ? onDay(st.days) : onDay(c.days)));
      if (!sts.length && !all_) continue;
      const recs = new Map((await all(env, `SELECT * FROM records WHERE date=? AND sid IN (SELECT id FROM students WHERE cls=?)`, date, c.id)).map((r) => [r.sid, r]));
      const group = c.kind === "group";
      const unit = group ? await unitView(env, "c:" + c.id, c.cur, c.start, date, c.rot) : null;
      // 개별수업 반: 학생마다 따로 묻지 않고 오늘 기록·지난 기록을 반 전체에 대해 한 번에 읽어요 (학생 200명이면 400번 → 2번)
      let logs = null, prevs = null;
      if (!group) {
        const sub = "SELECT 's:' || id FROM students WHERE cls=? AND active=1";
        logs = new Map((await all(env, `SELECT * FROM lessonlog WHERE date=? AND unit IN (${sub})`, date, c.id)).map((l) => [l.unit, l]));
        prevs = new Map((await all(env, `SELECT l.unit, l.date, l.hw, l.cur, l.ncur, l.nseq FROM lessonlog l JOIN (SELECT unit, MAX(date) AS d FROM lessonlog WHERE date<? AND unit IN (${sub}) GROUP BY unit) m ON m.unit=l.unit AND m.d=l.date`, date, c.id)).map((l) => [l.unit, l]));
      }
      const students = await Promise.all(sts.map(async (st) => ({ id: st.id, name: st.name, hasPhone: !!st.phone, rec: recs.get(st.id) || null, cur: st.cur || c.cur || null,
        unit: group ? null : await unitView(env, "s:" + st.id, st.cur || c.cur, st.start, date, st.rot || (st.cur ? null : c.rot), { log: logs.get("s:" + st.id), prev: prevs.get("s:" + st.id) }) })));
      out.push({ id: c.id, name: c.name, kind: c.kind, time: c.time, course: c.course || null, cur: c.cur || null, unit, students, saved: students.some((s) => s.rec) });
    }
    const am = await all(env, "SELECT sid, kind, status, err FROM msgs WHERE date=? AND kind LIKE 'att_%'", date);
    const amap = {}; for (const x of am) (amap[x.sid] = amap[x.sid] || []).push(x);
    for (const c of out) for (const st of c.students) st.alerts = amap[st.id] || [];
    // 오늘 학부모 리포트 상태 (전송됨 / 실패 / 대기 / 따로 보내기)
    const dm = new Map((await all(env, "SELECT sid, status, err, hold, checked, at FROM msgs WHERE date=? AND kind='daily' AND status!='deleted'", date)).map((x) => [x.sid, x]));
    for (const c of out) for (const st of c.students) st.daily = dm.get(st.id) || null;
    const md = await all(env, "SELECT id, sid, type FROM media WHERE date=? ORDER BY at", date);
    for (const c of out) for (const st of c.students) {
      const mine = md.filter((m) => m.sid === st.id);
      st.media = mine.map((m) => ({ id: m.id, type: m.type }));
      st.mediaSig = await mediaSig(env, st.id, date);
    }
    const la = {};
    for (const l of await all(env, "SELECT cur, seq, title, content FROM lessons ORDER BY cur, seq LIMIT 3000")) (la[l.cur] = la[l.cur] || []).push({ seq: l.seq, title: l.title, content: l.content });
    return json({ date, media: !!(env.MEDIA || env.VIDEO), bigVideo: !!env.VIDEO, classes: out, curricula: await all(env, "SELECT id, name, course FROM curricula ORDER BY name"), lessonsAll: la });
  }
  if (path === "/api/attend" && M === "POST") {
    const b = await body();
    if (!isDate(b.date)) bad("날짜를 확인해 주세요.");
    const st = await one(env, "SELECT * FROM students WHERE id=?", String(b.sid || ""));
    if (!st || !st.cls || !(await canClass(env, me, st.cls))) return fail(403, "이 학생을 볼 수 없어요.");
    const c = await one(env, "SELECT * FROM classes WHERE id=?", st.cls);
    const sms = await setAttend(env, me, st, c, b.date, ATT[b.att] ? b.att : null, b.hold);
    return json({ ok: true, sms });
  }
  /* ----- 디스커션 녹음 탭 ----- */
  // 내 반 학생 목록 + 최근 30일 녹음 (올린 날·수업 날·보냄 여부)
  if (path === "/api/disc" && M === "GET") {
    const cls = await myClasses(env, me), ids = cls.map((c) => c.id), cn = new Map(cls.map((c) => [c.id, c.name]));
    if (!ids.length) return json({ students: [], items: [], media: !!(env.MEDIA || env.VIDEO), bigVideo: !!env.VIDEO });
    const ph = ids.map(() => "?").join(",");
    const students = (await all(env, `SELECT id, name, cls FROM students WHERE active=1 AND cls IN (${ph}) ORDER BY name`, ...ids)).map((x) => ({ ...x, cname: cn.get(x.cls) || "" }));
    const rows = await all(env, `SELECT m.id, m.sid, m.date, m.note, m.at, m.by, st.name, ${UP_DAY.replace("at/", "m.at/")} AS up FROM media m JOIN students st ON st.id=m.sid WHERE m.type='audio' AND m.at > ? AND st.cls IN (${ph}) ORDER BY m.at DESC LIMIT 200`, Date.now() - MEDIA_TTL * 1000, ...ids);
    const ups = [...new Set(rows.map((r) => r.up))];
    const ms = ups.length ? await all(env, `SELECT sid, date, status, err FROM msgs WHERE kind='disc' AND date IN (${ups.map(() => "?").join(",")})`, ...ups) : [];
    const stOf = new Map(ms.map((m) => [m.sid + "|" + m.date, m]));
    const items = [];
    const fbs = rows.length ? await all(env, `SELECT * FROM discfb WHERE ${rows.map(() => "(sid=? AND date=?)").join(" OR ")}`, ...rows.flatMap((r) => [r.sid, r.date])) : [];
    const fbOf = new Map(fbs.map((f) => [f.sid + "|" + f.date, f]));
    for (const r of rows) { const m = stOf.get(r.sid + "|" + r.up), f = fbOf.get(r.sid + "|" + r.date); items.push({ ...r, sig: await mediaSig(env, r.sid, r.date), status: m ? m.status : "", err: m ? m.err : "", fb: f ? { att: f.att || "", attnote: f.attnote || "", body: f.body || "", nxt: f.nxt || "" } : null }); }
    // 피드백만 먼저 써 두고 녹음을 아직 안 올린 것 (최근 60일)
    const pend = await all(env, `SELECT f.*, st.name FROM discfb f JOIN students st ON st.id=f.sid WHERE st.active=1 AND st.cls IN (${ph}) AND f.at > ? AND NOT EXISTS (SELECT 1 FROM media m WHERE m.sid=f.sid AND m.date=f.date AND m.type='audio') ORDER BY f.date DESC LIMIT 100`, ...ids, Date.now() - 60 * 86400e3);
    const pending = pend.map((f) => ({ sid: f.sid, date: f.date, name: f.name, note: f.book || "", by: f.by, fb: { att: f.att || "", attnote: f.attnote || "", body: f.body || "", nxt: f.nxt || "" } }));
    return json({ students, items, pending, today: today(), media: !!(env.MEDIA || env.VIDEO), bigVideo: !!env.VIDEO });
  }
  // 디스커션 피드백 저장 (태도·디스커션·앞으로). 아직 안 보낸 안내가 있으면 태도를 맞춰 다시 만들어요
  if (path === "/api/disc/feedback" && M === "POST") {
    const b = await body(), st = await one(env, "SELECT * FROM students WHERE id=?", String(b.sid || ""));
    if (!st || !st.cls || !(await canClass(env, me, st.cls))) return fail(403, "이 학생은 고칠 수 없어요.");
    if (!isDate(b.date)) bad("수업 날짜를 골라 주세요.");
    const att = DISC_ATT.includes(b.att) ? b.att : null;
    await run(env, "INSERT INTO discfb (sid, date, att, attnote, body, nxt, by, at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(sid, date) DO UPDATE SET att=excluded.att, attnote=excluded.attnote, body=excluded.body, nxt=excluded.nxt, by=excluded.by, at=excluded.at",
      st.id, b.date, att, clip(b.attnote, 300) || null, clip(b.body, 3000) || null, clip(b.nxt, 1000) || null, me.name, Date.now());
    if (b.book !== undefined) { await run(env, "UPDATE media SET note=? WHERE sid=? AND date=? AND type='audio'", clip(b.book, 120) || null, st.id, b.date); await run(env, "UPDATE discfb SET book=? WHERE sid=? AND date=?", clip(b.book, 120) || null, st.id, b.date); }
    // 녹음을 올린 날이 지나서 피드백을 적었고 아직 안내가 안 나갔으면, 오늘 저녁에 나가도록 '올린 날'을 오늘로 옮겨요
    const au = await one(env, `SELECT MAX(at) AS at, MAX(${UP_DAY}) AS up FROM media WHERE sid=? AND date=? AND type='audio'`, st.id, b.date);
    if (au && au.at) {
      const sent = await one(env, "SELECT 1 AS x FROM msgs WHERE kind='disc' AND sid=? AND date=? AND status='sent'", st.id, au.up);
      if (!sent && au.up !== today()) await run(env, "UPDATE media SET at=? WHERE sid=? AND date=? AND type='audio' AND at=?", Date.now(), st.id, b.date, au.at);
      await syncMediaMsgs(env, "audio", b.date, st.id);
    }
    return json({ ok: true, sent: !!(au && au.at && (await one(env, "SELECT 1 AS x FROM msgs WHERE kind='disc' AND sid=? AND date=? AND status='sent'", st.id, au.up))) });
  }
  // 한 학생의 최근 수업 날짜와 그날 책 (녹음할 수업 고르기)
  if (path === "/api/disc/lessons" && M === "GET") {
    const st = await one(env, "SELECT * FROM students WHERE id=?", String(url.searchParams.get("sid") || ""));
    if (!st || !st.cls || !(await canClass(env, me, st.cls))) return fail(403, "이 학생을 볼 수 없어요.");
    const recs = await all(env, "SELECT date FROM records WHERE sid=? AND att IN ('in','late') ORDER BY date DESC LIMIT 12", st.id);
    const logs = recs.length ? await all(env, `SELECT date, today FROM lessonlog WHERE unit=? AND date IN (${recs.map(() => "?").join(",")})`, "s:" + st.id, ...recs.map((r) => r.date)) : [];
    const bk = new Map(logs.map((l) => [l.date, l.today || ""]));
    const fbs = new Map((await all(env, "SELECT * FROM discfb WHERE sid=? ORDER BY date DESC LIMIT 30", st.id)).map((f) => [f.date, f]));
    const aus = new Set((await all(env, "SELECT DISTINCT date FROM media WHERE sid=? AND type='audio'", st.id)).map((m) => m.date));
    const fbOut = (f) => (f ? { att: f.att || "", attnote: f.attnote || "", body: f.body || "", nxt: f.nxt || "" } : null);
    const dates = [...new Set([...recs.map((r) => r.date), ...[...fbs.keys()].filter((d) => !aus.has(d)).slice(0, 5)])].sort().reverse(); // 피드백만 써 둔 날도 버튼으로
    return json({ lessons: dates.map((d) => { const f = fbs.get(d); return { date: d, book: (f && f.book) || bk.get(d) || "", fb: fbOut(f), audio: aus.has(d) }; }) });
  }
  if (path === "/api/media" && M === "POST") {
    if (!env.MEDIA) return fail(400, "사진 저장 공간이 연결되지 않았어요.");
    const sid = url.searchParams.get("sid"), date = url.searchParams.get("date");
    const st = await one(env, "SELECT * FROM students WHERE id=?", String(sid || ""));
    if (!st || !st.cls || !isDate(date) || !(await canClass(env, me, st.cls))) return fail(403, "이 학생에게 올릴 수 없어요.");
    const mime = mimeFix((req.headers.get("content-type") || "").split(";")[0]);
    const type = mediaType(mime);
    if (!type) return fail(400, "사진·영상·녹음 파일만 올릴 수 있어요.");
    const len = +(req.headers.get("content-length") || 0);
    if (len > MEDIA_MAX) return fail(413, "파일이 너무 커요. 영상은 20MB(1분 정도)까지 올릴 수 있어요.");
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MEDIA_MAX) return fail(413, "파일이 너무 커요. 영상은 20MB(1분 정도)까지 올릴 수 있어요.");
    const n = await one(env, "SELECT COUNT(*) AS n FROM media WHERE sid=? AND date=?", st.id, date);
    if (n.n >= 20) return fail(400, "하루에 학생당 20개까지 올릴 수 있어요.");
    const id = rand(10);
    await env.MEDIA.put("m:" + id, buf, { expirationTtl: MEDIA_TTL });
    await run(env, "INSERT INTO media (id, sid, date, type, mime, size, by, at, note) VALUES (?,?,?,?,?,?,?,?,?)", id, st.id, date, type, mime, buf.byteLength, me.name, Date.now(), type === "audio" ? clip(url.searchParams.get("book") || "", 120) || null : null);
    // keep an unsent daily preview in step (adds the photo link)
    await syncMediaMsgs(env, type, date, st.id);
    return json({ ok: true, id, type, sig: await mediaSig(env, st.id, date) });
  }
  // 큰 영상: start → part(여러 번) → finish
  if (path.startsWith("/api/media/") && ["/api/media/start", "/api/media/part", "/api/media/finish", "/api/media/abort"].includes(path)) {
    if (!env.VIDEO) return fail(400, "긴 영상 저장소(R2)가 아직 연결되지 않았어요. 영상은 1분(20MB)까지만 올릴 수 있어요.");
    const q = path === "/api/media/part" ? Object.fromEntries(url.searchParams) : await body();
    const st = await one(env, "SELECT * FROM students WHERE id=?", String(q.sid || ""));
    if (!st || !st.cls || !isDate(q.date) || !(await canClass(env, me, st.cls))) return fail(403, "이 학생에게 올릴 수 없어요.");
    const key = "m/" + String(q.id || "").replace(/[^a-z0-9]/gi, "");
    if (path === "/api/media/start") {
      const mime = String(q.mime || "").split(";")[0];
      if (!mediaType(mime)) return fail(400, "사진·영상·녹음 파일만 올릴 수 있어요.");
      if (!(q.size > 0) || q.size > VIDEO_MAX) return fail(413, "영상이 너무 커요. 1GB(휴대폰 영상 약 5분)까지 올릴 수 있어요.");
      const n = await one(env, "SELECT COUNT(*) AS n FROM media WHERE sid=? AND date=?", st.id, q.date);
      if (n.n >= 20) return fail(400, "하루에 학생당 20개까지 올릴 수 있어요.");
      const id = rand(10), up = await env.VIDEO.createMultipartUpload("m/" + id, { httpMetadata: { contentType: mime } });
      return json({ id, uploadId: up.uploadId, partSize: PART });
    }
    const up = env.VIDEO.resumeMultipartUpload(key, String(q.uploadId || ""));
    if (path === "/api/media/part") {
      const part = await up.uploadPart(Math.max(1, Number(q.n) || 1), await req.arrayBuffer());
      return json({ partNumber: part.partNumber, etag: part.etag });
    }
    if (path === "/api/media/abort") { await up.abort().catch(() => {}); return json({ ok: true }); }
    const obj = await up.complete((q.parts || []).map((x) => ({ partNumber: Number(x.partNumber), etag: String(x.etag) })));
    const mime = mimeFix(String(q.mime || "").split(";")[0]), id = key.slice(2), type = mediaType(mime) || "video";
    await run(env, "INSERT INTO media (id, sid, date, type, mime, size, by, at, store, note) VALUES (?,?,?,?,?,?,?,?,?,?)", id, st.id, q.date, type, mime, obj.size, me.name, Date.now(), "r2", type === "audio" ? clip(q.book || "", 120) || null : null);
    await syncMediaMsgs(env, type, q.date, st.id);
    return json({ ok: true, id, type, sig: await mediaSig(env, st.id, q.date) });
  }
  if (path === "/api/media/delete" && M === "POST") {
    const b = await body(), m = await one(env, "SELECT m.*, st.cls FROM media m JOIN students st ON st.id=m.sid WHERE m.id=?", String(b.id || ""));
    if (!m || !(await canClass(env, me, m.cls))) return fail(403, "지울 수 없어요.");
    if (m.store === "r2") { if (env.VIDEO) await env.VIDEO.delete("m/" + m.id); }
    else if (env.MEDIA) await env.MEDIA.delete("m:" + m.id);
    await run(env, "DELETE FROM media WHERE id=?", m.id);
    await syncMediaMsgs(env, m.type, m.date, m.sid, m.at);
    return json({ ok: true });
  }
  if (path === "/api/unitprog") {
    const unit = String(url.searchParams.get("unit") || ""), cur = url.searchParams.get("cur"), date = url.searchParams.get("date");
    if (!isDate(date) || !/^[cs]:/.test(unit)) bad("요청을 확인해 주세요.");
    let base = null, start = 1, cls = null;
    if (unit.startsWith("c:")) { const c = await one(env, "SELECT * FROM classes WHERE id=?", unit.slice(2)); if (c) { base = c.cur; start = c.start; cls = c.id; } }
    else { const st = await one(env, "SELECT * FROM students WHERE id=?", unit.slice(2)); if (st) { cls = st.cls; const c = cls ? await one(env, "SELECT cur FROM classes WHERE id=?", cls) : null; base = st.cur || (c && c.cur); start = st.start; } }
    if (!cls || !(await canClass(env, me, cls))) return fail(403, "볼 수 없어요.");
    return json({ prog: await progState(env, unit, cur, base, start, date) });
  }
  if (path === "/api/student/cur" && M === "POST") {
    const b = await body();
    const st = await one(env, "SELECT * FROM students WHERE id=?", String(b.id || ""));
    if (!st || !st.cls || !(await canClass(env, me, st.cls))) return fail(403, "이 학생을 바꿀 수 없어요.");
    const cur = b.cur ? await one(env, "SELECT id FROM curricula WHERE id=?", b.cur) : null;
    await run(env, "UPDATE students SET cur=?, start=? WHERE id=?", cur ? cur.id : null, Math.max(1, Number(b.start) || 1), st.id);
    return json({ ok: true });
  }
  if (path === "/api/day" && M === "POST") {
    const b = await body();
    if (!isDate(b.date)) bad("날짜를 확인해 주세요.");
    if (!(await canClass(env, me, b.classId))) return fail(403, "이 반을 볼 수 없어요.");
    const c = await one(env, "SELECT * FROM classes WHERE id=?", b.classId);
    const valid = new Set((await all(env, "SELECT id FROM students WHERE cls=?", c.id)).map((x) => x.id));
    const now = Date.now(), stmts = [];
    for (const u of b.units || []) {
      const okUnit = (c.kind === "group" && u.unit === "c:" + c.id) || (u.unit.startsWith("s:") && valid.has(u.unit.slice(2)));
      if (!okUnit) continue;
      const seq = Number.isInteger(u.seq) ? u.seq : null;
      stmts.push(env.DB.prepare("INSERT INTO lessonlog (unit, date, seq, adv, today, next, hw, by, at, cur, ncur, nseq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(unit, date) DO UPDATE SET seq=excluded.seq, adv=excluded.adv, today=excluded.today, next=excluded.next, hw=excluded.hw, by=excluded.by, at=excluded.at, cur=excluded.cur, ncur=excluded.ncur, nseq=excluded.nseq")
        .bind(u.unit, b.date, seq, u.adv ? 1 : 0, clip(u.today, 300), clip(u.next, 300), clip(u.hw, 500), me.name, now, u.cur ? String(u.cur).slice(0, 20) : null, u.ncur ? String(u.ncur).slice(0, 20) : null, Number.isInteger(u.nseq) ? u.nseq : null));
    }
    for (const r of b.students || []) {
      if (!valid.has(r.id)) continue;
      const hold = HOLD.includes(r.hold) ? r.hold : null;
      if (!r.att && !hold) { stmts.push(env.DB.prepare("DELETE FROM records WHERE sid=? AND date=?").bind(r.id, b.date)); continue; }
      const ts = cleanTests(r.tests), sk = cleanSkills(r.skills);
      stmts.push(env.DB.prepare("INSERT INTO records (sid, date, cls, att, hwprev, note, by, at, hold, part, focus, tests, skills, mood, writing) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sid, date) DO UPDATE SET writing=excluded.writing, cls=excluded.cls, att=excluded.att, hwprev=excluded.hwprev, note=excluded.note, by=excluded.by, at=excluded.at, hold=excluded.hold, part=excluded.part, focus=excluded.focus, tests=excluded.tests, skills=excluded.skills, mood=excluded.mood")
        .bind(r.id, b.date, c.id, ATT[r.att] ? r.att : null, HW[r.hwprev] ? r.hwprev : null, clip(r.note, 300), me.name, now, hold, lv(r.part), lv(r.focus), ts.length ? JSON.stringify(ts) : null, sk ? JSON.stringify(sk) : null, MOODS.includes(r.mood) ? r.mood : null, WR[r.writing] ? r.writing : null));
    }
    if (stmts.length) await env.DB.batch(stmts);
    // keep an unsent preview in step with the record
    for (const k of ["daily", "missing", "warn", "wwarn", "disc"]) if (await hasMsgs(env, k, b.date)) await compose(env, k, b.date, { only: valid });
    return json({ ok: true });
  }

  /* ----- 엑셀로 하루 수업 기록 불러오기 -----
     한 줄 = 그날 온 학생 한 명 (출석으로 저장). 빈 칸은 이미 있는 값을 그대로 두고, 숙제 검사 "없음"은 비워요.
     rows: [{ date, sid, today?, next?, hw?, writing?: done|none, hwprev?: done|part|none|nohw, note?,
              part?/focus?: 1~3, mood?: g|o|r, hold?: ""|보강|결강|미작성, test?: {n,s,m}, skills?: {r,w,s,l: 1~5} }] */
  if (path === "/api/import/day" && M === "POST") {
    const b = await body(), rows = Array.isArray(b.rows) ? b.rows.slice(0, 1000) : [];
    if (!rows.length) bad("불러올 줄이 없어요.");
    const sids = [...new Set(rows.map((r) => String(r.sid || "")))];
    const sts = new Map();
    for (let i = 0; i < sids.length; i += 90) for (const st of await all(env, `SELECT * FROM students WHERE id IN (${sids.slice(i, i + 90).map(() => "?").join(",")})`, ...sids.slice(i, i + 90))) sts.set(st.id, st);
    const cls = new Map((await all(env, "SELECT * FROM classes")).map((c) => [c.id, c]));
    const okCls = new Map();
    const can = async (cid) => { if (!okCls.has(cid)) okCls.set(cid, await canClass(env, me, cid)); return okCls.get(cid); };
    const skipped = [], notes = [], dates = new Set(), stmts = [], now = Date.now();
    const has = (r, k) => r[k] !== undefined && r[k] !== null;
    // 이미 있는 기록을 날짜별로 한 번에 읽어 둬요 (줄마다 묻지 않게)
    const oldRec = new Map(), oldLog = new Map();
    for (const d of [...new Set(rows.map((r) => String(r.date || "")))].filter(isDate)) {
      for (const x of await all(env, "SELECT * FROM records WHERE date=?", d)) oldRec.set(x.sid + "|" + d, x);
      for (const x of await all(env, "SELECT unit, today, next, hw FROM lessonlog WHERE date=? AND unit LIKE 's:%'", d)) oldLog.set(x.unit + "|" + d, x);
    }
    for (const r of rows) {
      const st = sts.get(String(r.sid || "")), date = String(r.date || "");
      if (!st || !isDate(date)) { skipped.push(st ? st.name + " (날짜)" : "?"); continue; }
      const c = st.cls ? cls.get(st.cls) : null;
      if (!c || !(await can(c.id))) { skipped.push(st.name + " (반 없음·권한 없음)"); continue; }
      // 그룹수업 반이면 학생별 진도·숙제만 빼고 나머지(출석·라이팅·숙제 검사·한마디·평가)는 저장해요
      if (c.kind === "group" && (has(r, "today") || has(r, "hw") || has(r, "next"))) { notes.push(st.name + " (그룹수업 반이라 진도·숙제는 빠짐)"); delete r.today; delete r.hw; delete r.next; }
      const old = oldRec.get(st.id + "|" + date) || {};
      const hwprev = has(r, "hwprev") ? (HW[r.hwprev] ? r.hwprev : null) : old.hwprev || null;
      const writing = has(r, "writing") ? (WR[r.writing] ? r.writing : null) : old.writing || null;
      const note = has(r, "note") ? clip(r.note, 300) : old.note || null;
      const part = has(r, "part") ? lv(r.part) : old.part ?? null, focus = has(r, "focus") ? lv(r.focus) : old.focus ?? null;
      const mood = has(r, "mood") ? (MOODS.includes(r.mood) ? r.mood : null) : old.mood || null;
      const hold = has(r, "hold") ? (HOLD.includes(r.hold) && r.hold !== "결석" ? r.hold : null) : old.hold || null;
      // 시험: 같은 이름 시험은 덮어쓰고, 다른 시험은 더해요 (하루 3개까지)
      let tests = cleanTests(jparse(old.tests, []));
      if (has(r, "test")) { const t = cleanTests([r.test]); if (t.length) tests = [...tests.filter((x) => x.n !== t[0].n), t[0]].slice(-3); }
      const skills = has(r, "skills") ? cleanSkills({ ...(jparse(old.skills, {}) || {}), ...r.skills }) : cleanSkills(jparse(old.skills, null));
      stmts.push(env.DB.prepare("INSERT INTO records (sid, date, cls, att, hwprev, note, writing, part, focus, mood, hold, tests, skills, by, at) VALUES (?,?,?,'in',?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sid, date) DO UPDATE SET cls=excluded.cls, att='in', hwprev=excluded.hwprev, note=excluded.note, writing=excluded.writing, part=excluded.part, focus=excluded.focus, mood=excluded.mood, hold=excluded.hold, tests=excluded.tests, skills=excluded.skills, by=excluded.by, at=excluded.at")
        .bind(st.id, date, c.id, hwprev, note, writing, part, focus, mood, hold, tests.length ? JSON.stringify(tests) : null, skills ? JSON.stringify(skills) : null, me.name, now));
      if (has(r, "today") || has(r, "hw") || has(r, "next")) {
        const unit = "s:" + st.id, lg = oldLog.get(unit + "|" + date) || {};
        stmts.push(env.DB.prepare("INSERT INTO lessonlog (unit, date, adv, today, next, hw, by, at) VALUES (?,?,1,?,?,?,?,?) ON CONFLICT(unit, date) DO UPDATE SET today=excluded.today, next=excluded.next, hw=excluded.hw, by=excluded.by, at=excluded.at")
          .bind(unit, date, has(r, "today") ? clip(r.today, 300) : lg.today || null, has(r, "next") ? clip(r.next, 300) : lg.next || null, has(r, "hw") ? clip(r.hw, 500) : lg.hw || null, me.name, now));
      }
      dates.add(date);
    }
    for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
    for (const d of dates) for (const k of ["daily", "missing", "warn", "wwarn", "disc"]) if (await hasMsgs(env, k, d)) await compose(env, k, d, {});
    return json({ ok: true, saved: rows.length - skipped.length, skipped, notes, dates: [...dates].sort() });
  }

  /* ----- 현황판: 당일 숙제 비율·미제출 이름, 컨디션 신호등 비율·이름, 수행률 낮은 학생 ----- */
  if (path === "/api/status" && M === "GET") {
    const date = isDate(url.searchParams.get("date")) ? url.searchParams.get("date") : today();
    const cls = await myClasses(env, me), cname = new Map(cls.map((c) => [c.id, c.name]));
    const sts = (await all(env, "SELECT id, name, cls FROM students WHERE active=1 AND cls IS NOT NULL")).filter((x) => cname.has(x.cls));
    const byId = new Map(sts.map((x) => [x.id, x]));
    const from = addDays(date, -13);
    const rows = (await all(env, "SELECT sid, date, att, hwprev, mood FROM records WHERE date>=? AND date<=? ORDER BY date", from, date)).filter((r) => byId.has(r.sid));
    const nm = (sid) => ({ name: byId.get(sid).name, cname: cname.get(byId.get(sid).cls) || "" });
    const day = rows.filter((r) => r.date === date && r.att !== "out");
    const hw = { done: 0, part: 0, none: 0, unchecked: 0 }; const noHw = [], partHw = [];
    for (const r of day) {
      if (r.hwprev && hw[r.hwprev] != null) hw[r.hwprev]++; else hw.unchecked++;
      if (r.hwprev === "none") noHw.push(nm(r.sid)); if (r.hwprev === "part") partHw.push(nm(r.sid));
    }
    const checked = hw.done + hw.part + hw.none;
    const mood = { g: 0, o: 0, r: 0, none: 0 }; const moodRows = [];
    for (const r of day) {
      const m = MOODS.includes(r.mood) ? r.mood : "none"; mood[m]++;
      if (m === "o" || m === "r") {
        const mine = rows.filter((x) => x.sid === r.sid && x.mood).sort((a, b) => (a.date < b.date ? 1 : -1));
        let streak = 0; for (const x of mine) { if (x.mood === "o" || x.mood === "r") streak++; else break; }
        moodRows.push({ ...nm(r.sid), mood: m, streak });
      }
    }
    moodRows.sort((a, b) => (a.mood === b.mood ? b.streak - a.streak : a.mood === "r" ? -1 : 1));
    // 수행률(최근 14일 숙제 완료율)이 60% 미만인 학생 (체크가 3번 이상 된 학생만)
    const per = new Map();
    for (const r of rows) { if (!r.hwprev) continue; const x = per.get(r.sid) || { n: 0, done: 0 }; x.n++; if (r.hwprev === "done") x.done++; per.set(r.sid, x); }
    const rated = [...per.entries()].filter(([, x]) => x.n >= 3);
    const low = rated.filter(([, x]) => x.done / x.n < 0.6).map(([sid, x]) => ({ ...nm(sid), rate: Math.round((x.done / x.n) * 100), n: x.n, done: x.done })).sort((a, b) => a.rate - b.rate);
    return json({ date, from, present: day.length, hw, checked, noHw, partHw, mood, moodRows, low, lowBase: rated.length });
  }
  /* ----- homework status for one day ----- */
  if (path === "/api/hwstatus") {
    const date = isDate(url.searchParams.get("date")) ? url.searchParams.get("date") : today();
    const out = [];
    for (const c of await myClasses(env, me)) {
      const recs = await all(env, "SELECT r.*, st.name, st.phone FROM records r JOIN students st ON st.id=r.sid WHERE r.date=? AND r.cls=? ORDER BY st.name", date, c.id);
      if (!recs.length) continue;
      const rows = [];
      const s2 = await settings(env);
      for (const r of recs) rows.push({ sid: r.sid, name: r.name, hasPhone: !!r.phone, att: r.att, hwprev: r.hwprev, hwText: await prevHwText(env, { id: r.sid }, c, date), miss: (await missCount(env, s2, r.sid, date)).length });
      out.push({ id: c.id, name: c.name, kind: c.kind, rows });
    }
    const m = await all(env, "SELECT sid, status FROM msgs WHERE kind='missing' AND date=?", date);
    return json({ date, classes: out, sent: Object.fromEntries(m.map((x) => [x.sid, x.status])) });
  }

  /* ----- missing homework ----- */
  if (path === "/api/missing") {
    const to = isDate(url.searchParams.get("to")) ? url.searchParams.get("to") : today();
    const from = isDate(url.searchParams.get("from")) ? url.searchParams.get("from") : weekStart(to);
    const cls = await myClasses(env, me), ids = cls.map((c) => c.id);
    if (!ids.length) return json({ from, to, rows: [] });
    const rows = await all(env, `SELECT r.sid, r.date, r.hwprev, st.name, c.name AS cname FROM records r JOIN students st ON st.id=r.sid LEFT JOIN classes c ON c.id=r.cls WHERE r.date>=? AND r.date<=? AND r.hwprev IN ('none','part') AND r.cls IN (${ids.map(() => "?").join(",")}) ORDER BY r.date DESC`, from, to, ...ids);
    const map = new Map();
    for (const r of rows) {
      const k = r.sid; if (!map.has(k)) map.set(k, { sid: k, name: r.name, cname: r.cname, none: 0, part: 0, dates: [] });
      const x = map.get(k); x[r.hwprev]++; x.dates.push({ date: r.date, v: r.hwprev });
    }
    return json({ from, to, rows: [...map.values()].sort((a, b) => b.none - a.none || b.part - a.part) });
  }

  /* ----- messages ----- */
  if (path === "/api/msgs" && M === "GET") {
    const date = isDate(url.searchParams.get("date")) ? url.searchParams.get("date") : today();
    const kind = SUBJECT[url.searchParams.get("kind")] ? url.searchParams.get("kind") : "daily";
    const cls = await myClasses(env, me), ids = new Set(cls.map((c) => c.id));
    // 열 때마다 아직 안 보낸 미리보기를 최신 수업 기록으로 다시 맞춰요 (직접 고친 건 그대로)
    if (await one(env, "SELECT 1 AS x FROM msgs WHERE kind=? AND date=? AND status IN ('draft','failed') LIMIT 1", kind, date)) await compose(env, kind, date);
    const rows = (await all(env, "SELECT m.*, st.name, st.phone, st.cls, c.name AS cname FROM msgs m JOIN students st ON st.id=m.sid LEFT JOIN classes c ON c.id=st.cls WHERE m.kind=? AND m.date=? AND m.status!='deleted' ORDER BY c.sort, c.name, st.name", kind, date))
      .filter((r) => ids.has(r.cls)).map((r) => ({ ...r, phone: r.phone ? r.phone.replace(/^(\d{3})(\d+)(\d{4})$/, "$1-****-$3") : "" }));
    const range = await rangeOf(env, kind, date, await settings(env));
    // 그날 기록은 있는데 메시지가 없는 학생과 그 이유 (일간·미제출) — "왜 이 학생 것만 안 나와요?"를 화면에서 바로 알 수 있게
    let lost = [];
    if (kind === "daily") {
      const has = new Map((await all(env, "SELECT sid, status FROM msgs WHERE kind=? AND date=?", kind, date)).map((m) => [m.sid, m.status]));
      const okd = new Set(jparse(await getConf(env, `lostok:${kind}:${date}`), [])); // '확인'을 누른 학생은 다시 안 보여요
      for (const r of await all(env, "SELECT r.sid, r.att, st.name, st.active, st.cls FROM records r JOIN students st ON st.id=r.sid WHERE r.date=? ORDER BY st.name", date)) {
        const h = has.get(r.sid);
        if (h && h !== "deleted") continue; // 지운 메시지도 알려 주고 '다시 만들기'로 되살릴 수 있게
        if (r.cls && !ids.has(r.cls)) continue;
        if (okd.has(r.sid)) continue;
        lost.push({ sid: r.sid, name: r.name, why: !r.active ? "퇴원 처리된 학생이라 만들지 않아요" : !r.cls ? "반이 없는 학생이에요 (관리 → 학생에서 반을 정해 주세요)" : h === "deleted" ? "이 메시지를 지운 적이 있어서 다시 만들지 않아요" : "메시지 내용이 비어서 만들지 못했어요 (메시지 문구를 확인해 주세요)", deleted: h === "deleted" });
      }
    }
    return json({ date, kind, rows, range, lost, composed: !!(await getConf(env, `composed:${kind}:${date}`)), sentAuto: !!(await getConf(env, `sent:${kind}:${date}`)), settings: await settings(env) });
  }
  // 선생님 한마디를 학부모님께 보내기 좋게 다듬어요 (화면에서 확인 후 저장)
  if (path === "/api/polish" && M === "POST") {
    const b = await body(), text = clip(b.text, 300);
    if (!text) bad("다듬을 한마디를 먼저 적어 주세요.");
    try { return json({ text: await polishNote(env, text, clip(b.name, 30)) }); }
    catch (e) { return fail(502, /^AI/.test(e.message) ? e.message : "AI 다듬기에 잠시 문제가 생겼어요. 조금 뒤 다시 눌러 주세요."); }
  }
  // ----- 굿바이 레포트 -----
  if (path === "/api/gb/students" && M === "GET") {
    const cls = await myClasses(env, me), ids = new Set(cls.map((c) => c.id)), cn = new Map(cls.map((c) => [c.id, c.name]));
    const sts = (await all(env, "SELECT id, name, cls, active FROM students ORDER BY active DESC, name")).filter((x) => ids.has(x.cls) || (me.role === "director" && !x.cls));
    const saved = await all(env, "SELECT id, sid, dfrom, dto, by, at FROM goodbyes ORDER BY at DESC LIMIT 60");
    const nm = new Map(sts.map((x) => [x.id, x.name]));
    return json({ students: sts.map((x) => ({ id: x.id, name: x.name, cname: cn.get(x.cls) || "", left: !x.active })), saved: saved.filter((g) => nm.has(g.sid)).map((g) => ({ ...g, name: nm.get(g.sid) })) });
  }
  if (path === "/api/gb/source" && M === "POST") {
    const b = await body();
    if (!isDate(b.from) || !isDate(b.to) || b.from > b.to) bad("기간을 확인해 주세요.");
    const st = await one(env, "SELECT cls FROM students WHERE id=?", String(b.sid || ""));
    if (!st || !(await canClass(env, me, st.cls))) return fail(403, "이 학생을 볼 수 없어요.");
    const F = await gbFacts(env, String(b.sid), b.from, b.to);
    return json({ dates: F.dates, stats: F.stats, teacher: F.teacher, cname: F.c ? F.c.name : "" });
  }
  if (path === "/api/gb/generate" && M === "POST") {
    const b = await body();
    if (!isDate(b.from) || !isDate(b.to) || b.from > b.to) bad("기간을 확인해 주세요.");
    const st = await one(env, "SELECT cls FROM students WHERE id=?", String(b.sid || ""));
    if (!st || !(await canClass(env, me, st.cls))) return fail(403, "이 학생을 볼 수 없어요.");
    const F = await gbFacts(env, String(b.sid), b.from, b.to);
    if (!F.dates.length) bad("이 기간에 저장된 수업 기록이 없어요. 기간을 바꿔 주세요.");
    let d;
    try { d = await gbGenerate(env, await settings(env), F, b.from, b.to); }
    catch (e) { return fail(502, /^AI/.test(e.message) ? e.message : "AI 생성에 잠시 문제가 생겼어요. 조금 뒤 다시 눌러 주세요."); }
    d.meta = { name: F.st.name, cname: F.c ? F.c.name : "", teacher: F.teacher, grade: "", dates: F.dates };
    const id = rand(8);
    await run(env, "INSERT INTO goodbyes (id, sid, dfrom, dto, data, by, at) VALUES (?,?,?,?,?,?,?)", id, String(b.sid), b.from, b.to, JSON.stringify(d), me.name, Date.now());
    return json({ id, sid: String(b.sid), dfrom: b.from, dto: b.to, data: d });
  }
  if (path === "/api/gb/get" && M === "GET") {
    const g = await one(env, "SELECT g.*, st.cls FROM goodbyes g JOIN students st ON st.id=g.sid WHERE g.id=?", url.searchParams.get("id") || "");
    if (!g || !(await canClass(env, me, g.cls))) return fail(404, "레포트를 찾지 못했어요.");
    return json({ id: g.id, sid: g.sid, dfrom: g.dfrom, dto: g.dto, by: g.by, at: g.at, data: jparse(g.data, {}) });
  }
  if (path === "/api/gb/save" && M === "POST") {
    const b = await body();
    const g = await one(env, "SELECT g.*, st.cls FROM goodbyes g JOIN students st ON st.id=g.sid WHERE g.id=?", String(b.id || ""));
    if (!g || !(await canClass(env, me, g.cls))) return fail(404, "레포트를 찾지 못했어요.");
    const old = jparse(g.data, {}), d = { ...gbClean(b.data || {}), meta: { ...(old.meta || {}), ...(b.data && b.data.meta ? { grade: clip(b.data.meta.grade, 20), teacher: clip(b.data.meta.teacher, 30) } : {}) } };
    await run(env, "UPDATE goodbyes SET data=?, by=?, at=? WHERE id=?", JSON.stringify(d), me.name, Date.now(), g.id);
    return json({ ok: true, data: d });
  }
  if (path === "/api/gb/delete" && M === "POST") {
    const b = await body();
    const g = await one(env, "SELECT g.id, st.cls FROM goodbyes g JOIN students st ON st.id=g.sid WHERE g.id=?", String(b.id || ""));
    if (!g || !(await canClass(env, me, g.cls))) return fail(404, "레포트를 찾지 못했어요.");
    await run(env, "DELETE FROM goodbyes WHERE id=?", g.id);
    return json({ ok: true });
  }
  // 월간 PDF용 AI 보완 글 (같은 메시지면 저장해 둔 걸 다시 써요)
  if (path === "/api/report/ai" && M === "POST") {
    const b = await body();
    const m = await one(env, "SELECT m.*, st.cls, st.name FROM msgs m JOIN students st ON st.id=m.sid WHERE m.id=?", String(b.id || ""));
    if (!m || !(await canClass(env, me, m.cls))) return fail(404, "메시지를 찾지 못했어요.");
    const text = clip(typeof b.text === "string" && b.text.trim() ? b.text : m.text, 2000), key = `aipdf:${m.id}`, h = strHash(text);
    const old = jparse(await getConf(env, key), null);
    if (old && old.h === h && !b.fresh) return json({ data: old.d, cached: true });
    const s = await settings(env), [from, to] = await rangeOf(env, m.kind, m.date, s);
    const F = await gbFacts(env, m.sid, from, to);
    const user = `학원: ${s.academy}\n학생: ${m.name}\n반: ${F && F.c ? F.c.name : "-"}\n기간: ${from} ~ ${to}\n\n[학부모님께 보낸 알림톡]\n${text}\n\n[수업 기록]\n${F ? F.lines.join("\n").slice(0, 7000) : "-"}`;
    let d;
    try { d = rpClean(aiJSON(await aiRun(env, RP_SYS, user, { maxTokens: 1800, schema: RP_SCHEMA }))); }
    catch (e) { return fail(502, /^AI/.test(e.message) ? e.message : "AI 보완에 잠시 문제가 생겼어요."); }
    if (!d.summary && !d.sections.length) return fail(502, "AI가 내용을 만들지 못했어요.");
    await setConf(env, key, JSON.stringify({ h, d }));
    return json({ data: d });
  }
  // 리포트 PDF용 추이 데이터: 월간은 최근 6개월, 주간은 최근 8주
  if (path === "/api/report" && M === "POST") {
    const b = await body();
    const date = isDate(b.date) ? b.date : today(), kind = b.kind === "weekly" ? "weekly" : "monthly";
    const ids = new Set((await myClasses(env, me)).map((c) => c.id));
    const buckets = [];
    if (kind === "monthly") { let m = monthStart(date); for (let i = 0; i < 6; i++) { const end = i ? addDays(monthStart(addDays(m, 32)), -1) : date; buckets.unshift({ label: `${+m.slice(5, 7)}월`, from: m, to: end }); m = monthStart(addDays(m, -1)); } }
    else { let w = weekStart(date); for (let i = 0; i < 8; i++) { buckets.unshift({ label: `${+w.slice(5, 7)}/${+w.slice(8)}`, from: w, to: i ? addDays(w, 6) : date }); w = addDays(w, -7); } }
    const out = {};
    for (const sid of (Array.isArray(b.sids) ? b.sids : []).slice(0, 300)) {
      const st = await one(env, "SELECT id, cls FROM students WHERE id=?", String(sid));
      if (!st || !ids.has(st.cls)) continue;
      const rs = await all(env, "SELECT * FROM records WHERE sid=? AND date>=? AND date<=? ORDER BY date", st.id, buckets[0].from, date);
      const series = buckets.map((k) => {
        const x = rs.filter((r) => r.date >= k.from && r.date <= k.to), on = x.filter((r) => r.att);
        const hws = x.filter((r) => r.hwprev), E = evalStats(x);
        return { label: k.label, n: on.length, att: on.length ? on.filter((r) => r.att !== "out").length / on.length : null, late: on.filter((r) => r.att === "late").length, out: on.filter((r) => r.att === "out").length,
          hw: hws.length ? hws.filter((r) => r.hwprev === "done").length / hws.length : null, part: E.part, focus: E.focus, test: E.testAvg };
      });
      const cur = buckets[buckets.length - 1];
      const tests = evalStats(rs).tests.map((t) => ({ date: t.date, n: t.n, s: t.s, m: t.m, pct: t.pct }));
      const sk = rs.filter((r) => r.skills).map((r) => ({ date: r.date, v: cleanSkills(jparse(r.skills, null)) })).filter((x) => x.v);
      const days = rs.filter((r) => r.date >= cur.from).map((r) => ({ date: r.date, att: r.att, hw: r.hwprev }));
      out[st.id] = { series, tests, skills: sk.slice(-2), days, from: cur.from, to: cur.to };
    }
    return json({ kind, data: out, skillNames: SKILLS });
  }
  // 보낸 메시지 기록 (전송됨·실패), 최근 것부터
  if (path === "/api/sent" && M === "GET") {
    const from = isDate(url.searchParams.get("from")) ? url.searchParams.get("from") : addDays(today(), -30);
    const to = isDate(url.searchParams.get("to")) ? url.searchParams.get("to") : today();
    const kind = SUBJECT[url.searchParams.get("kind")] ? url.searchParams.get("kind") : "";
    const q = String(url.searchParams.get("q") || "").trim(), only = url.searchParams.get("st");
    const ids = new Set((await myClasses(env, me)).map((c) => c.id));
    const rows = (await all(env, `SELECT m.id, m.kind, m.date, m.text, m.status, m.err, m.at, m.sends, m.ata, m.edited, m.kakao, st.name, st.phone, st.cls, c.name AS cname FROM msgs m JOIN students st ON st.id=m.sid LEFT JOIN classes c ON c.id=st.cls
      WHERE m.status IN ('sent','failed') AND m.date BETWEEN ? AND ? ${kind ? "AND m.kind=?" : ""} ORDER BY m.date DESC, COALESCE(m.at, 0) DESC LIMIT 500`, ...[from, to, ...(kind ? [kind] : [])]))
      .filter((r) => ids.has(r.cls) && (!q || r.name.includes(q)) && (!only || r.status === only))
      .map((r) => ({ ...r, phone: r.phone ? r.phone.replace(/^(\d{3})(\d+)(\d{4})$/, "$1-****-$3") : "" }));
    return json({ from, to, rows });
  }
  if (path === "/api/msgs/checkall" && M === "POST") {
    const b = await body();
    if (!isDate(b.date) || !SUBJECT[b.kind]) bad("요청을 확인해 주세요.");
    const cls = new Set((await myClasses(env, me)).map((c) => c.id));
    const all_ = (await all(env, "SELECT m.id, m.hold, st.cls FROM msgs m JOIN students st ON st.id=m.sid WHERE m.kind=? AND m.date=? AND m.status IN ('draft','failed')", b.kind, b.date)).filter((r) => cls.has(r.cls));
    const rows = all_.filter((r) => !b.checked || !r.hold);
    if (rows.length) await env.DB.batch(rows.map((r) => env.DB.prepare("UPDATE msgs SET checked=? WHERE id=?").bind(b.checked ? 1 : 0, r.id)));
    return json({ n: rows.length, skipped: b.checked ? all_.length - rows.length : 0 });
  }
  // '기록은 있는데 메시지가 없는 학생' 알림에서 확인을 누르면 그 날짜에는 다시 안 보여요
  if (path === "/api/msgs/lostok" && M === "POST") {
    const b = await body();
    if (!isDate(b.date) || !SUBJECT[b.kind]) bad("요청을 확인해 주세요.");
    const k = `lostok:${b.kind}:${b.date}`, cur = new Set(jparse(await getConf(env, k), []));
    for (const x of Array.isArray(b.sids) ? b.sids.slice(0, 500) : []) cur.add(String(x));
    await setConf(env, k, JSON.stringify([...cur]));
    return json({ ok: true });
  }
  // 지운 메시지를 되살려 다시 만들기
  if (path === "/api/msgs/restore" && M === "POST") {
    const b = await body();
    if (!isDate(b.date) || !SUBJECT[b.kind]) bad("요청을 확인해 주세요.");
    const st = await one(env, "SELECT cls FROM students WHERE id=?", String(b.sid || ""));
    if (!st || !(await canClass(env, me, st.cls))) bad("다시 만들 수 없는 학생이에요.");
    await run(env, "DELETE FROM msgs WHERE kind=? AND date=? AND sid=? AND status='deleted'", b.kind, b.date, b.sid);
    return json({ made: await compose(env, b.kind, b.date, { only: new Set([String(b.sid)]) }) });
  }
  if (path === "/api/msgs/compose" && M === "POST") {
    const b = await body();
    if (!isDate(b.date) || !SUBJECT[b.kind]) bad("요청을 확인해 주세요.");
    const only = me.role === "director" ? null : new Set((await all(env, "SELECT st.id FROM students st JOIN classes c ON c.id=st.cls WHERE c.teacher=? OR c.teacher IS NULL OR c.teacher=''", me.id)).map((x) => x.id));
    if ((b.kind === "weekly" || b.kind === "monthly") && b.from !== undefined) {
      if (!isDate(b.from) || !isDate(b.to) || b.from > b.to) bad("기간을 확인해 주세요.");
      if (addDays(b.from, 92) < b.to) bad("기간은 3개월까지만 고를 수 있어요.");
      await setConf(env, `range:${b.kind}:${b.date}`, JSON.stringify([b.from, b.to]));
    }
    const n = await compose(env, b.kind, b.date, { force: !!b.force, only });
    if (me.role === "director") await setConf(env, `composed:${b.kind}:${b.date}`, "1");
    return json({ made: n });
  }
  if (path === "/api/msgs/update" && M === "POST") {
    const b = await body();
    const m = await one(env, "SELECT m.*, st.cls FROM msgs m JOIN students st ON st.id=m.sid WHERE m.id=?", String(b.id || ""));
    if (!m) return fail(404, "메시지를 찾지 못했어요.");
    if (!(await canClass(env, me, m.cls))) return fail(403, "이 학생 메시지를 고칠 수 없어요.");
    if (m.status === "sent" && b.kakao === undefined) return fail(400, "이미 보낸 메시지예요.");
    if (typeof b.text === "string") await run(env, "UPDATE msgs SET text=?, edited=1 WHERE id=?", clip(b.text, 2000), m.id);
    if (typeof b.checked === "boolean") await run(env, "UPDATE msgs SET checked=? WHERE id=?", b.checked ? 1 : 0, m.id);
    if (typeof b.kakao === "boolean") await run(env, "UPDATE msgs SET kakao=? WHERE id=?", b.kakao ? 1 : 0, m.id);
    if (b.delete === true) await run(env, "UPDATE msgs SET status='deleted', checked=0 WHERE id=?", m.id);
    return json({ ok: true });
  }
  if (path === "/api/msgs/style" && M === "POST") {
    const b = await body(), style = b.style === "cushion" ? "cushion" : "basic";
    if (!isDate(b.date) || !SUBJECT[b.kind]) bad("요청을 확인해 주세요.");
    let rows = await all(env, "SELECT m.id, m.sid, st.cls FROM msgs m JOIN students st ON st.id=m.sid WHERE m.kind=? AND m.date=? AND m.status NOT IN ('sent','deleted')", b.kind, b.date);
    if (b.id) rows = rows.filter((r) => r.id === String(b.id));
    const ok = []; for (const r of rows) if (await canClass(env, me, r.cls)) ok.push(r);
    if (!ok.length) return json({ made: 0 });
    await env.DB.batch(ok.map((r) => env.DB.prepare("UPDATE msgs SET style=? WHERE id=?").bind(style, r.id)));
    return json({ made: await compose(env, b.kind, b.date, { force: true, only: new Set(ok.map((r) => r.sid)) }) });
  }
  // 보낸 메시지 다시 보내기: 지금 설정(알림톡 템플릿 등)으로 다시 만들어서 그 학생에게만 보내요. 직접 고친 내용은 그대로.
  if (path === "/api/msgs/resend" && M === "POST") {
    const b = await body();
    const m = await one(env, "SELECT m.*, st.cls FROM msgs m JOIN students st ON st.id=m.sid WHERE m.id=?", String(b.id || ""));
    if (!m) return fail(404, "메시지를 찾지 못했어요.");
    if (!(await canClass(env, me, m.cls))) return fail(403, "이 학생 메시지를 보낼 수 없어요.");
    if (typeof b.kakao === "boolean") await run(env, "UPDATE msgs SET kakao=? WHERE id=?", b.kakao ? 1 : 0, m.id);
    await run(env, "UPDATE msgs SET status='draft', checked=1 WHERE id=?", m.id);
    await compose(env, m.kind, m.date, { only: new Set([m.sid]) });
    return json(await sendDrafts(env, m.kind, m.date, new Set([m.id])));
  }
  if (path === "/api/msgs/send" && M === "POST") {
    const b = await body();
    if (!isDate(b.date) || !SUBJECT[b.kind]) bad("요청을 확인해 주세요.");
    let ids = null;
    if (me.role !== "director") ids = new Set((await all(env, "SELECT m.id FROM msgs m JOIN students st ON st.id=m.sid JOIN classes c ON c.id=st.cls WHERE (c.teacher=? OR c.teacher IS NULL OR c.teacher='') AND m.kind=? AND m.date=?", me.id, b.kind, b.date)).map((x) => x.id));
    if (Array.isArray(b.ids)) { const want = new Set(b.ids.map(String)); ids = new Set([...(ids || want)].filter((x) => want.has(x))); }
    return json(await sendDrafts(env, b.kind, b.date, ids));
  }
  // 미제출 / 누적 알림을 한 명에게만 바로 보내요 (미리보기 만들기 → 체크 → 발송을 한 번에)
  if (path === "/api/msgs/sendnow" && M === "POST") {
    const b = await body();
    if (!isDate(b.date) || !["missing", "warn"].includes(b.kind) || !b.sid) bad("요청을 확인해 주세요.");
    const mine = new Set((await myClasses(env, me)).map((c) => c.id));
    const st = await one(env, "SELECT id, cls, phone FROM students WHERE id=?", b.sid);
    if (!st || !mine.has(st.cls)) return fail(403, "이 학생은 보낼 수 없어요.");
    if (!st.phone) bad("학부모 번호가 없어요.");
    await compose(env, b.kind, b.date, { force: false, only: new Set([st.id]) });
    const m = await one(env, "SELECT id, status FROM msgs WHERE kind=? AND date=? AND sid=? AND status!='deleted'", b.kind, b.date, st.id);
    if (!m) bad(b.kind === "warn" ? "아직 누적 알림 기준에 해당하지 않아요." : "이 학생은 미제출 알림 대상이 아니에요.");
    if (m.status === "sent") bad("이미 보냈어요. '학부모 메시지' 탭에서 다시 보낼 수 있어요.");
    await env.DB.prepare("UPDATE msgs SET checked=1 WHERE id=?").bind(m.id).run();
    return json(await sendDrafts(env, b.kind, b.date, new Set([m.id])));
  }
  // 승인된 알림톡 템플릿 내용을 솔라피에서 그대로 가져와요 (붙여넣기 오타로 칸이 비는 것 방지)
  if (path === "/api/ata/template" && M === "POST") {
    if (me.role !== "director") return fail(403, "원장님만 할 수 있어요.");
    const id = String((await body()).id || "").replace(/\s/g, "");
    if (!id) bad("템플릿 ID를 먼저 넣어 주세요.");
    if (!smsStatus(env).ready) return fail(400, "솔라피 연결(비밀값)이 먼저 필요해요.");
    const res = await fetch("https://api.solapi.com/kakao/v2/templates/" + encodeURIComponent(id), { headers: { authorization: await solapiAuth(env) } });
    const raw = await res.text(); let d = null; try { d = JSON.parse(raw); } catch {}
    if (!res.ok || !d || typeof d.content !== "string") return fail(400, "솔라피에서 템플릿을 찾지 못했어요: " + errText(d, raw, res.status));
    return json({ content: d.content, name: d.name || "", status: d.status || "" });
  }
  if (path === "/api/test" && M === "POST") {
    const b = await body(), s = await settings(env);
    if (b.ataKind) {
      const notes = await syncAta(env, s); // if the lookup fails, still send with the saved text and report why
      const a = s.pfId && (b.ataStyle === "cushion" ? s.ata2 : s.ata) && (b.ataStyle === "cushion" ? s.ata2 : s.ata)[b.ataKind];
      if (!a || !a.id || !a.body) return json({ ok: false, msg: "이 메시지의 알림톡 템플릿 ID와 내용을 먼저 저장해 주세요." });
      const sample = { "학원": s.academy, "학생명": "홍길동", "반": "샘플반", "날짜": dLabel(today()), "출석": "출석", "오늘 할 일": "Unit 1 Lesson 2", "숙제": "워크북 p.6~7", "다음 수업": "Unit 1 Review", "지난 숙제 결과": "완료", "지난 숙제 내용": "워크북 p.4~5", "선생님 한마디": "발음이 좋아졌어요", "현재 시각": hhmm(), "수업 시간": "16:00", "누적 횟수": "5", "누적 날짜": "11/2, 11/3, 11/5, 11/6, 11/9", "집계 기간": "11/2~11/9", "기준 수업": "12", "라이팅": "완료", "라이팅 완성": b.ataKind === "weekly" || b.ataKind === "monthly" ? "4회 중 3회 완성" : "완료", "라이팅 미완료 날짜": "12/3", "학원 연락처": s.academyPhone || "", "기간": "11/9~11/13", "출석 요약": "출석 4회", "숙제 완료율": "80% (4/5)", "진도": "Unit 1 → Unit 2", "코멘트": "열심히 했어요", "학습 내용": "Unit 2 본문 읽기 + 단어 시험", "수업 진도": "Unit 1 Review", "사진 주소": "", "사진 링크": "", "사진코드": "sample.0", "책": "Holes (Ch1-5)", "녹음 주소": "", "녹음코드": "sample.2026-01-01.0", "태도": "Excellent", "인사": "홍길동 어머님, 안녕하세요 😊", "마무리": "오늘도 감사합니다. 좋은 저녁 보내세요!", "숙제 멘트": "숙제를 꼼꼼히 해 왔어요.", "출석 멘트": "", "주간 멘트": "이번 주도 정말 잘 해냈어요." };
      const r = ataBuild(a.body, sample, a.btn);
      const sent = await sendOne(env, b.phone, r.text, s.academy, { pfId: s.pfId, templateId: a.id, variables: r.vars });
      return json({ ...sent, vars: r.vars, notes, msg: sent.ok ? undefined : sent.msg + (notes.length ? " / 템플릿 가져오기: " + notes.join(" / ") : "") });
    }
    if (s.smsOff) return json({ ok: false, msg: "'알림톡만 보내기'가 켜져 있어서 테스트 문자는 보내지 않아요. 발송 방식의 메시지 종류별 '알림톡 테스트'로 확인해 주세요." });
    return json(await sendOne(env, b.phone, `[${s.academy}] 수업 관리 앱 테스트 문자예요. 이 문자가 보이면 연결 성공!`, s.academy));
  }

  /* ----- export ----- */
  if (path === "/api/export") {
    const to = isDate(url.searchParams.get("to")) ? url.searchParams.get("to") : today();
    const from = isDate(url.searchParams.get("from")) ? url.searchParams.get("from") : monthStart(to);
    const ids = (await myClasses(env, me)).map((c) => c.id);
    if (!ids.length) return json({ rows: [] });
    const rows = await all(env, `SELECT r.date, c.name AS cname, st.name, r.att, r.hwprev, r.writing, r.note, r.by, COALESCE(lg.today, lp.today) AS today, COALESCE(lg.hw, lp.hw) AS hw, COALESCE(lg.next, lp.next) AS next
      FROM records r JOIN students st ON st.id=r.sid LEFT JOIN classes c ON c.id=r.cls
      LEFT JOIN lessonlog lg ON lg.unit='c:'||r.cls AND lg.date=r.date LEFT JOIN lessonlog lp ON lp.unit='s:'||r.sid AND lp.date=r.date
      WHERE r.date>=? AND r.date<=? AND r.cls IN (${ids.map(() => "?").join(",")}) ORDER BY r.date, c.name, st.name`, from, to, ...ids);
    return json({ from, to, rows: rows.map((r) => ({ ...r, att: ATT[r.att] || "", hwprev: HW[r.hwprev] || "", writing: r.att ? WR[wrOf(r)] || "" : WR[r.writing] || "" })) });
  }

  /* ----- setup data (read for everyone, write for director) ----- */
  if (path === "/api/setup" && M === "GET") {
    return json({
      teachers: await all(env, "SELECT id, name, room, sort, (pw IS NOT NULL) AS haspw FROM teachers ORDER BY sort, name"),
      classes: await all(env, "SELECT * FROM classes ORDER BY sort, name"),
      // 퇴원한 학생 이름 (같은 이름의 재원생이 없을 때만) → 엑셀 불러오기에서 새 학생으로 다시 만들지 않게
      left: (await all(env, "SELECT DISTINCT name FROM students WHERE active=0 AND name NOT IN (SELECT name FROM students WHERE active=1)")).map((x) => x.name),
      students: me.role === "director"
        ? await all(env, "SELECT * FROM students WHERE active=1 ORDER BY name")
        : (await all(env, "SELECT st.* FROM students st JOIN classes c ON c.id=st.cls WHERE st.active=1 AND (c.teacher=? OR c.teacher IS NULL OR c.teacher='') ORDER BY st.name", me.id)).map((s) => ({ ...s, phone: s.phone ? s.phone.replace(/^(\d{3})(\d+)(\d{4})$/, "$1-****-$3") : "" })),
      curricula: await all(env, "SELECT c.id, c.name, c.course, (SELECT COUNT(*) FROM lessons l WHERE l.cur=c.id) AS n FROM curricula c ORDER BY c.name"),
      settings: await settings(env), sms: smsStatus(env), defaults: DEFAULTS,
    });
  }
  /* ----- 학생 등록: 원장님이 안 계셔도 이어서 일할 수 있게 선생님도 새 학생을 등록해요 (내가 쓰는 반에만) ----- */
  if (path === "/api/import/students" && M === "POST") {
    const b = await body(), cls = await one(env, "SELECT id FROM classes WHERE id=?", String(b.cls || ""));
    if (!cls) bad("등록할 반을 골라 주세요.");
    if (!(await canClass(env, me, cls.id))) return fail(403, "이 반에는 등록할 수 없어요.");
    const list = (Array.isArray(b.students) ? b.students : []).slice(0, 300);
    const have = new Map((await all(env, "SELECT id, name FROM students WHERE active=1")).map((x) => [x.name.replace(/\s+/g, ""), x.id]));
    const gone = new Map((await all(env, "SELECT id, name FROM students WHERE active=0 ORDER BY rowid DESC")).map((x) => [x.name.replace(/\s+/g, ""), x.id]));
    const out = [], stmts = [];
    for (const x of list) {
      const name = clip(x.name, 30); if (!name) continue;
      const k = name.replace(/\s+/g, "");
      if (have.has(k)) { out.push({ name, id: have.get(k), made: false }); continue; }
      const ph = digits(x.phone), phone = /^01\d{8,9}$/.test(ph) ? ph : null;
      if (gone.has(k)) { // 다시 다니는 학생: 예전 기록을 이어서 써요
        const id = gone.get(k); stmts.push(env.DB.prepare("UPDATE students SET active=1, cls=?, phone=COALESCE(?, phone) WHERE id=?").bind(cls.id, phone, id));
        have.set(k, id); out.push({ name, id, made: true, back: true, phone: !!phone }); continue;
      }
      const id = rand(6);
      stmts.push(env.DB.prepare("INSERT INTO students (id, name, cls, phone, start) VALUES (?,?,?,?,1)").bind(id, name, cls.id, phone));
      have.set(k, id); out.push({ name, id, made: true, phone: !!phone, phoneBad: !!ph && !phone });
    }
    if (stmts.length) await env.DB.batch(stmts);
    return json({ students: out });
  }
  if (me.role !== "director" && path === "/api/student" && M === "POST") {
    const b = await body(), name = clip(b.name, 30), phone = digits(b.phone);
    if (b.id) return fail(403, "학생 정보 수정은 원장님만 할 수 있어요.");
    if (!name) bad("학생 이름을 입력해 주세요.");
    if (phone && !/^01\d{8,9}$/.test(phone)) bad("학부모 번호를 확인해 주세요.");
    if (!b.cls || !(await canClass(env, me, String(b.cls)))) bad("등록할 반을 골라 주세요.");
    if (await one(env, "SELECT id FROM students WHERE active=1 AND REPLACE(name,' ','')=?", name.replace(/\s+/g, ""))) bad(`이미 '${name}' 학생이 있어요. 다른 학생이면 이름 뒤에 숫자를 붙여 주세요 (예: ${name}2).`);
    const back = await one(env, "SELECT id FROM students WHERE active=0 AND REPLACE(name,' ','')=? ORDER BY rowid DESC LIMIT 1", name.replace(/\s+/g, ""));
    if (back) await run(env, "UPDATE students SET active=1, cls=?, phone=COALESCE(?, phone) WHERE id=?", String(b.cls), phone || null, back.id);
    else await run(env, "INSERT INTO students (id, name, cls, phone, start) VALUES (?,?,?,?,1)", rand(6), name, String(b.cls), phone || null);
    return json({ ok: true, back: !!back });
  }
  // 학부모 번호가 비어 있는 학생에게만 선생님이 번호를 넣을 수 있어요 (이미 있는 번호를 바꾸는 건 원장님만)
  if (path === "/api/student/phone" && M === "POST") {
    const b = await body(), phone = digits(b.phone);
    const st = await one(env, "SELECT id, cls, phone FROM students WHERE id=?", String(b.id || ""));
    if (!st || !st.cls || !(await canClass(env, me, st.cls))) return fail(403, "이 학생은 바꿀 수 없어요.");
    if (!/^01\d{8,9}$/.test(phone)) bad("학부모 번호를 확인해 주세요.");
    if (st.phone && me.role !== "director") return fail(403, "이미 번호가 있어요. 번호를 바꾸려면 원장님께 부탁해 주세요.");
    await run(env, "UPDATE students SET phone=? WHERE id=?", phone, st.id);
    return json({ ok: true });
  }
  if (me.role !== "director" && path === "/api/students/import" && M === "POST") {
    const b = await body(), list = Array.isArray(b.students) ? b.students.slice(0, 300) : [];
    const mine = await myClasses(env, me), byName = new Map(mine.map((c) => [c.name.replace(/\s+/g, ""), c.id]));
    const defCls = byName.get("클래스1") || (mine[0] && mine[0].id);
    if (!defCls) bad("등록할 수 있는 반이 없어요.");
    const existing = await all(env, "SELECT id, name, phone, active FROM students ORDER BY active DESC, rowid DESC");
    const stmts = []; let added = 0, updated = 0; const skipped = [];
    for (const x of list) {
      const name = clip(x.name, 30); if (!name) continue;
      const k = name.replace(/\s+/g, ""), phone = /^01\d{8,9}$/.test(digits(x.phone)) ? digits(x.phone) : null;
      const cls = x.cls ? byName.get(String(x.cls).replace(/\s+/g, "")) : defCls;
      if (!cls) { skipped.push(`${name} (내가 쓰는 반이 아니에요: ${x.cls})`); continue; }
      const act = existing.find((e) => e.active && e.name.replace(/\s+/g, "") === k);
      if (act) { if (phone && !act.phone) { stmts.push(env.DB.prepare("UPDATE students SET phone=? WHERE id=?").bind(phone, act.id)); updated++; } continue; } // 이미 있는 학생은 비어 있는 번호만 채워요
      const back = existing.find((e) => !e.active && e.name.replace(/\s+/g, "") === k);
      if (back) { stmts.push(env.DB.prepare("UPDATE students SET active=1, cls=?, phone=COALESCE(?, phone) WHERE id=?").bind(cls, phone, back.id)); back.active = 1; added++; continue; }
      const id = rand(6); stmts.push(env.DB.prepare("INSERT INTO students (id, name, cls, phone) VALUES (?,?,?,?)").bind(id, name, cls, phone));
      existing.unshift({ id, name, phone, active: 1 }); added++;
    }
    for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
    return json({ added, updated, madeCls: 0, skipped });
  }
  director(me);
  /* ----- 숙제함 연결 (원장님만) ----- */
  if (path === "/api/hb" && M === "GET") {
    const c = await hbConf(env), n = await one(env, "SELECT COUNT(*) AS t, SUM(CASE WHEN hb IS NOT NULL AND hb<>'' THEN 1 ELSE 0 END) AS l FROM students WHERE active=1");
    return json({ url: c.url, hasKey: !!c.key, total: (n && n.t) || 0, linked: (n && n.l) || 0 });
  }
  if (path === "/api/hb/config" && M === "POST") {
    const b = await body();
    // 숙제함의 '주소·키 복사'로 복사한 글을 어느 칸에 통째로 붙여 넣어도 주소와 키를 알아서 찾아요
    const all = String(b.url || "") + "\n" + String(b.key || "");
    const um = all.match(/https?:\/\/[^\s"'<>]+/i) || all.match(/[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev/i);
    const km = all.match(/hb_[A-Za-z0-9]+/);
    let u = um ? um[0] : "";
    if (u && !/^https?:\/\//.test(u)) u = "https://" + u;
    let origin = "";
    try { origin = new URL(u).origin; } catch { bad("숙제함 주소를 찾지 못했어요. 숙제함 설정 탭에서 '주소·키 복사'를 누르고 붙여 넣어 주세요."); }
    const key = (km ? km[0] : "") || (await getConf(env, "hbKey")) || "";
    if (!key) bad("숙제함 설정 탭에서 만든 연동 키를 넣어 주세요.");
    const d = await hbFetch(env, "/api/link/roster", null, { url: origin, key }); // 저장 전에 실제로 되는지 확인
    await setConf(env, "hbUrl", origin); await setConf(env, "hbKey", key);
    return json({ ok: true, url: origin, hbCount: (d.students || []).length });
  }
  if (path === "/api/hb/off" && M === "POST") {
    await env.DB.batch([env.DB.prepare("DELETE FROM config WHERE k IN ('hbUrl','hbKey')"), env.DB.prepare("UPDATE students SET hb=NULL, hbcode=NULL")]);
    return json({ ok: true });
  }
  if ((path === "/api/hb/match" || path === "/api/hb/pair") && M === "POST") {
    const b = await body(), d = await hbFetch(env, "/api/link/roster"), hb = d.students || [];
    const cm = (await all(env, "SELECT id, name, cls, phone, hb FROM students WHERE active=1")).map((s) => ({ ...s, phone: digits(s.phone) }));
    if (path === "/api/hb/pair") { // 직접 짝짓기 (같은 번호 형제자매, 이름을 다르게 쓴 경우 등)
      const s = cm.find((x) => x.id === b.sid); if (!s) bad("학생을 찾지 못했어요.");
      const h = b.hb ? hb.find((x) => x.id === b.hb) : null; if (b.hb && !h) bad("숙제함에서 그 학생을 찾지 못했어요. 명단을 다시 불러와 주세요.");
      const stmts = [];
      if (h) stmts.push(env.DB.prepare("UPDATE students SET hb=NULL, hbcode=NULL WHERE hb=? AND id<>?").bind(h.id, s.id));
      stmts.push(env.DB.prepare("UPDATE students SET hb=?, hbcode=? WHERE id=?").bind(h ? h.id : null, h ? h.code || null : null, s.id));
      await env.DB.batch(stmts);
      for (const x of cm) if (h && x.hb === h.id && x.id !== s.id) x.hb = null;
      s.hb = h ? h.id : null;
    }
    const plan = hbPlan(cm, hb), stmts = [];
    for (const s of cm) {
      const h = plan.get(s.id);
      if (h) stmts.push(env.DB.prepare("UPDATE students SET hb=?, hbcode=? WHERE id=?").bind(h.id, h.code || null, s.id));
      else if (s.hb) stmts.push(env.DB.prepare("UPDATE students SET hb=NULL, hbcode=NULL WHERE id=?").bind(s.id)); // 숙제함에서 지워진 학생
    }
    for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
    const used = new Set([...plan.values()].map((h) => h.id)), cls = new Map((await all(env, "SELECT id, name FROM classes")).map((c) => [c.id, c.name]));
    const fresh = cm.filter((s) => plan.has(s.id) && s.hb !== plan.get(s.id).id).length;
    return json({
      linked: plan.size, fresh, total: cm.length, hbCount: hb.length,
      unmatched: cm.filter((s) => !plan.has(s.id)).map((s) => ({ id: s.id, name: s.name, cls: cls.get(s.cls) || "", phone: s.phone ? s.phone.slice(-4) : "" })).sort((a, b) => a.name.localeCompare(b.name, "ko")),
      hbLeft: hb.filter((h) => !used.has(h.id)).map((h) => ({ id: h.id, name: h.name, cls: h.cls || "", phone: digits(h.phone).slice(-4) })).sort((a, b) => a.name.localeCompare(b.name, "ko")),
    });
  }
  if (path === "/api/teacher" && M === "POST") {
    const b = await body(), name = clip(b.name, 30);
    if (!name) bad("선생님 이름을 입력해 주세요.");
    if (b.password && String(b.password).length < 4) bad("선생님 비밀번호는 4자 이상으로 정해 주세요.");
    if (b.id) {
      await run(env, "UPDATE teachers SET name=?, room=? WHERE id=?", name, clip(b.room, 30), b.id);
      if (b.password) await run(env, "UPDATE teachers SET pw=?, ver=ver+1 WHERE id=?", await pwHash(String(b.password)), b.id);
      return json({ ok: true });
    }
    if (!b.password) bad("선생님 비밀번호를 정해 주세요.");
    await run(env, "INSERT INTO teachers (id, name, room, pw, sort) VALUES (?,?,?,?,?)", rand(6), name, clip(b.room, 30), await pwHash(String(b.password)), Date.now() % 100000);
    return json({ ok: true });
  }
  if (path === "/api/teacher/delete" && M === "POST") {
    const b = await body();
    await env.DB.batch([env.DB.prepare("UPDATE classes SET teacher=NULL WHERE teacher=?").bind(b.id), env.DB.prepare("DELETE FROM teachers WHERE id=?").bind(b.id)]);
    return json({ ok: true });
  }
  if (path === "/api/director/password" && M === "POST") {
    const b = await body();
    if (!(await pwOk(String(b.old || ""), await getConf(env, "dpw")))) return fail(401, "지금 비밀번호가 맞지 않아요.");
    if (String(b.password || "").length < 6) bad("새 비밀번호는 6자 이상으로 정해 주세요.");
    const v = String(Number(await getConf(env, "dver")) + 1);
    await setConf(env, "dpw", await pwHash(String(b.password))); await setConf(env, "dver", v);
    return json({ token: await makeToken(env, "director", v) });
  }
  if (path === "/api/class" && M === "POST") {
    const b = await body(), name = clip(b.name, 40);
    if (!name) bad("반 이름을 입력해 주세요.");
    const days = (Array.isArray(b.days) ? b.days : []).map(Number).filter((d) => d >= 0 && d <= 6);
    if (!days.length) bad("수업 요일을 하나 이상 골라 주세요.");
    const rot = (Array.isArray(b.rot) ? b.rot : []).map(String).filter(Boolean).slice(0, 8);
    const cur0 = rot[0] || b.cur || null;
    const vals = [name, b.kind === "group" ? "group" : "private", [...new Set(days)].sort().join(","), clip(b.time, 10), b.teacher || null, cur0, Math.max(1, Number(b.start) || 1), clip(b.course, 30) || null, rot.length > 1 ? rot.join(",") : null];
    if (b.id) await run(env, "UPDATE classes SET name=?, kind=?, days=?, time=?, teacher=?, cur=?, start=?, course=?, rot=? WHERE id=?", ...vals, b.id);
    else await run(env, "INSERT INTO classes (name, kind, days, time, teacher, cur, start, course, rot, id, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?)", ...vals, rand(6), Date.now() % 100000);
    return json({ ok: true });
  }
  if (path === "/api/class/delete" && M === "POST") {
    const b = await body();
    await env.DB.batch([env.DB.prepare("UPDATE students SET cls=NULL WHERE cls=?").bind(b.id), env.DB.prepare("DELETE FROM classes WHERE id=?").bind(b.id)]);
    return json({ ok: true });
  }
  // 여러 학생 한 번에 바꾸기: 보낸 항목만 바꿔요 (반 / 수업 순서 / 시작 차시 / 요일)
  if (path === "/api/students/bulk" && M === "POST") {
    const b = await body(), ids = (Array.isArray(b.ids) ? b.ids : []).map(String).slice(0, 500);
    if (!ids.length) bad("학생을 먼저 골라 주세요.");
    const sets = [], vals = [];
    if (b.cls !== undefined) { sets.push("cls=?"); vals.push(b.cls || null); }
    if (Array.isArray(b.rot)) { const rot = b.rot.map(String).filter(Boolean).slice(0, 8); sets.push("cur=?", "rot=?"); vals.push(rot[0] || null, rot.length > 1 ? rot.join(",") : null); }
    if (b.start !== undefined && b.start !== null && b.start !== "") { sets.push("start=?"); vals.push(Math.max(1, Number(b.start) || 1)); }
    if (b.days !== undefined) { sets.push("days=?"); vals.push(parseDays(b.days)); }
    if (!sets.length) bad("바꿀 항목을 골라 주세요.");
    await env.DB.batch(ids.map((id) => env.DB.prepare(`UPDATE students SET ${sets.join(", ")} WHERE id=?`).bind(...vals, id)));
    return json({ ok: true, n: ids.length });
  }
  // 엑셀 불러오기에서 앱에 없던 학생을 한 번에 등록 (이미 같은 이름이 있으면 그 학생을 그대로 써요)
  // 학습 기록 초기화 (실제 사용 시작 전, 설정 단계에서 쌓인 기록 지우기) — 학생·반·선생님·설정·문구·알림톡·진도표는 그대로
  const RESET_TABLES = [["records", "수업 기록"], ["lessonlog", "진도·숙제 기록"], ["msgs", "학부모 메시지(미리보기·보낸 기록)"], ["media", "수업 사진·영상"], ["goodbyes", "텀 종료 레포트"], ["discfb", "디스커션 피드백"], ["pens", "예전 패널티 기록"]];
  if (path === "/api/reset/learning" && M === "GET") {
    const counts = [];
    for (const [t, label] of RESET_TABLES) counts.push({ label, n: (await one(env, `SELECT COUNT(*) AS n FROM ${t}`)).n });
    return json({ counts, left: (await one(env, "SELECT COUNT(*) AS n FROM students WHERE active=0")).n });
  }
  if (path === "/api/reset/learning" && M === "POST") {
    const b = await body();
    if (String(b.confirm || "").trim() !== "초기화") bad("확인 글자 '초기화'를 정확히 적어 주세요.");
    // 사진·영상 파일도 지워요 (KV는 기한이 지나면 저절로 사라지지만 R2 영상은 남아서)
    for (const m of await all(env, "SELECT id, store FROM media")) {
      if (m.store === "r2") { if (env.VIDEO) await env.VIDEO.delete("m/" + m.id).catch(() => {}); }
      else if (env.MEDIA) await env.MEDIA.delete("m:" + m.id).catch(() => {});
    }
    const st = RESET_TABLES.map(([t]) => env.DB.prepare(`DELETE FROM ${t}`));
    // 날짜별 발송·미리보기 표시도 지워야 새로 시작한 날 자동 발송이 다시 돌아요
    st.push(env.DB.prepare("DELETE FROM config WHERE k LIKE 'composed:%' OR k LIKE 'sent:%' OR k LIKE 'range:%' OR k LIKE 'retry:%' OR k LIKE 'lostok:%'"));
    if (b.left) st.push(env.DB.prepare("DELETE FROM students WHERE active=0"));
    await env.DB.batch(st);
    return json({ ok: true });
  }
  if (path === "/api/student" && M === "POST") {
    const b = await body(), name = clip(b.name, 30), phone = digits(b.phone);
    if (!name) bad("학생 이름을 입력해 주세요.");
    if (phone && !/^01\d{8,9}$/.test(phone)) bad("학부모 번호를 확인해 주세요.");
    const rot = (Array.isArray(b.rot) ? b.rot : []).map(String).filter(Boolean).slice(0, 8);
    const vals = [name, b.cls || null, phone, rot[0] || b.cur || null, Math.max(1, Number(b.start) || 1), rot.length > 1 ? rot.join(",") : null, parseDays(b.days)];
    if (b.id) await run(env, "UPDATE students SET name=?, cls=?, phone=?, cur=?, start=?, rot=?, days=? WHERE id=?", ...vals, b.id);
    else {
      // 퇴원했던 같은 이름 학생이 있으면 새로 만들지 않고 다시 다니는 것으로 (예전 기록 이어짐)
      const back = (await one(env, "SELECT id FROM students WHERE active=1 AND name=?", name)) ? null : await one(env, "SELECT id FROM students WHERE active=0 AND name=? ORDER BY rowid DESC LIMIT 1", name);
      if (back) await run(env, "UPDATE students SET name=?, cls=?, phone=?, cur=?, start=?, rot=?, days=?, active=1 WHERE id=?", ...vals, back.id);
      else await run(env, "INSERT INTO students (name, cls, phone, cur, start, rot, days, id) VALUES (?,?,?,?,?,?,?,?)", ...vals, rand(6));
    }
    return json({ ok: true });
  }
  if (path === "/api/student/delete" && M === "POST") {
    await run(env, "UPDATE students SET active=0 WHERE id=?", (await body()).id);
    return json({ ok: true });
  }
  if (path === "/api/students/import" && M === "POST") {
    const b = await body(), list = Array.isArray(b.students) ? b.students.slice(0, 1000) : [];
    const classes = await all(env, "SELECT id, name FROM classes");
    const byName = new Map(classes.map((c) => [c.name.replace(/\s+/g, ""), c.id]));
    // class names in the list that don't exist yet are made (days = all days its students come)
    let madeCls = 0;
    for (const x of list) {
      const k = String(x.cls || "").replace(/\s+/g, ""); if (!k || byName.has(k)) continue;
      const ds = "0,1,2,3,4,5,6"; // 새 반은 월~일 (등원 요일이 정해져 있지 않아요)
      const id = rand(6); await run(env, "INSERT INTO classes (id, name, kind, days, sort) VALUES (?,?,?,?,?)", id, clip(String(x.cls).trim(), 30), "private", ds, Date.now() % 100000);
      byName.set(k, id); madeCls++;
    }
    const existing = await all(env, "SELECT id, name, cls, phone, active FROM students ORDER BY active DESC");
    // 반 칸을 비운 새 학생은 '클래스1'(없으면 반이 하나뿐일 때 그 반)에 넣어요
    const defCls = byName.get("클래스1") || (byName.size === 1 ? [...byName.values()][0] : null);
    const stmts = []; let added = 0, updated = 0;
    for (const x of list) {
      const name = clip(x.name, 30); if (!name) continue;
      const phone = /^01\d{8,9}$/.test(digits(x.phone)) ? digits(x.phone) : "";
      const cls = x.cls ? byName.get(String(x.cls).replace(/\s+/g, "")) || null : null, days = null; // 요일은 쓰지 않아요 (매일)
      const act = existing.filter((e) => e.name === name && e.active), same = act.length ? act : existing.filter((e) => e.name === name).slice(0, 1); // 재원생 우선, 없으면 퇴원했던 학생을 다시
      const hit = same.find((e) => phone && e.phone === phone) || (same.length === 1 ? same[0] : null);
      if (hit) { stmts.push(env.DB.prepare("UPDATE students SET phone=COALESCE(NULLIF(?,''), phone), cls=COALESCE(?, cls, ?), days=COALESCE(?, days), active=1 WHERE id=?").bind(phone, cls, defCls, days, hit.id)); updated++; }
      else { stmts.push(env.DB.prepare("INSERT INTO students (id, name, cls, phone, days) VALUES (?,?,?,?,?)").bind(rand(6), name, cls || defCls, phone, days)); added++; }
    }
    for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
    return json({ added, updated, madeCls });
  }
  if (path === "/api/curriculum" && M === "POST") {
    const b = await body(), name = clip(b.name, 60);
    if (!name) bad("진도표 이름을 입력해 주세요.");
    const ls = (Array.isArray(b.lessons) ? b.lessons : []).slice(0, 500).map((l, i) => ({ seq: Number(l.seq) > 0 ? Math.round(Number(l.seq)) : i + 1, title: clip(l.title, 120), content: clip(l.content, 300), hw: clip(l.hw, 500) })).filter((l) => l.title || l.content || l.hw);
    const seqs = new Set(); for (const l of ls) { if (seqs.has(l.seq)) bad(`${l.seq}번 차시가 두 번 있어요.`); seqs.add(l.seq); }
    const id = b.id || rand(6), course = clip(b.course, 30) || null;
    const loop = b.loop === false ? 0 : 1;
    const stmts = [b.id ? env.DB.prepare("UPDATE curricula SET name=?, course=?, loop=? WHERE id=?").bind(name, course, loop, id) : env.DB.prepare("INSERT INTO curricula (id, name, course, loop) VALUES (?,?,?,?)").bind(id, name, course, loop)];
    if (Array.isArray(b.lessons)) {
      stmts.push(env.DB.prepare("DELETE FROM lessons WHERE cur=?").bind(id));
      for (const l of ls) stmts.push(env.DB.prepare("INSERT INTO lessons (cur, seq, title, content, hw) VALUES (?,?,?,?,?)").bind(id, l.seq, l.title, l.content, l.hw));
    }
    for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
    return json({ ok: true, id, n: ls.length });
  }
  if (path === "/api/curriculum/get") {
    const id = url.searchParams.get("id");
    return json({ cur: await one(env, "SELECT * FROM curricula WHERE id=?", id), lessons: await lessonsOf(env, id) });
  }
  if (path === "/api/curriculum/delete" && M === "POST") {
    const id = (await body()).id;
    await env.DB.batch([env.DB.prepare("DELETE FROM lessons WHERE cur=?").bind(id), env.DB.prepare("DELETE FROM curricula WHERE id=?").bind(id), env.DB.prepare("UPDATE classes SET cur=NULL WHERE cur=?").bind(id), env.DB.prepare("UPDATE students SET cur=NULL WHERE cur=?").bind(id)]);
    return json({ ok: true });
  }
  // ----- 다른 학원 앱으로 설정 옮기기 (복제용) -----
  // 문구·쿠션 멘트·알림 설정·숙제 버튼·진도표를 파일 하나로. 학원 이름·주소·학생·기록·알림톡 템플릿 ID는 빼요.
  if (path === "/api/setup/export" && M === "GET") {
    director(me);
    const s = await settings(env), st = { ...s };
    for (const k of ["academy", "baseUrl", "pfId"]) delete st[k];
    for (const k of ["ata", "ata2"]) st[k] = Object.fromEntries(Object.entries(s[k] || {}).map(([kk, v]) => [kk, { id: "", body: (v && v.body) || "" }]));
    const curs = await all(env, "SELECT * FROM curricula ORDER BY name");
    const curricula = [];
    for (const c of curs) curricula.push({ name: c.name, course: c.course || null, loop: c.loop == null ? 1 : c.loop, lessons: await lessonsOf(env, c.id) });
    return json({ app: "class-manager", v: 1, from: s.academy, at: new Date().toISOString(), settings: st, curricula });
  }
  if (path === "/api/setup/import" && M === "POST") {
    director(me);
    const b = await body();
    if (!b || b.app !== "class-manager" || !b.settings) bad("수업 관리 앱에서 내보낸 설정 파일이 아니에요.");
    const cur = jparse(await getConf(env, "settings"), {}), keep = await settings(env);
    const inc = { ...b.settings };
    for (const k of ["academy", "baseUrl", "pfId"]) delete inc[k];
    // 알림톡: 이 학원 템플릿 ID는 그대로 두고, 비어 있는 종류에만 승인 문구(참고용)를 넣어요
    for (const k of ["ata", "ata2"]) {
      const mine = keep[k] || {}, theirs = inc[k] || {}, outA = { ...mine };
      for (const [kk, v] of Object.entries(theirs)) if (!(mine[kk] && mine[kk].id)) outA[kk] = { id: "", body: clip(v && v.body, 2000) };
      inc[k] = outA;
    }
    await setConf(env, "settings", JSON.stringify({ ...cur, ...inc, academy: keep.academy, baseUrl: keep.baseUrl, pfId: keep.pfId }));
    const have = new Set((await all(env, "SELECT name FROM curricula")).map((x) => x.name));
    let nc = 0;
    for (const c of (Array.isArray(b.curricula) ? b.curricula : []).slice(0, 100)) {
      const name = clip(c && c.name, 60);
      if (!name || have.has(name)) continue;
      const id = rand(6), ls = (Array.isArray(c.lessons) ? c.lessons : []).slice(0, 500);
      const stmts = [env.DB.prepare("INSERT INTO curricula (id, name, course, loop) VALUES (?,?,?,?)").bind(id, name, clip(c.course, 30) || null, c.loop === 0 ? 0 : 1)];
      ls.forEach((l, i) => stmts.push(env.DB.prepare("INSERT OR IGNORE INTO lessons (cur, seq, title, content, hw) VALUES (?,?,?,?,?)").bind(id, Number(l.seq) > 0 ? Math.round(Number(l.seq)) : i + 1, clip(l.title, 120), clip(l.content, 300), clip(l.hw, 500))));
      for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
      have.add(name); nc++;
    }
    return json({ ok: true, curricula: nc, settings: await settings(env) });
  }
  if (path === "/api/settings" && M === "POST") {
    const b = await body(), s = await settings(env);
    const time = (v, d) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : d);
    const n = {
      baseUrl: s.baseUrl,
      hwPresets: Array.isArray(b.hwPresets) ? b.hwPresets.map((x) => clip(x, 40)).filter(Boolean).slice(0, 30) : s.hwPresets,
      courses: Array.isArray(b.courses) ? [...new Set(b.courses.map((x) => clip(x, 30)).filter(Boolean))].slice(0, 12) : s.courses,
      academy: clip(b.academy, 30) || s.academy, academyPhone: b.academyPhone === undefined ? s.academyPhone || "" : clip(b.academyPhone, 30), composeTime: time(b.composeTime, s.composeTime), sendTime: time(b.sendTime, s.sendTime),
      notifyIn: !!b.notifyIn, notifyLate: !!b.notifyLate, notifyOut: !!b.notifyOut, atpl: { ...s.atpl },
      autoSend: !!b.autoSend, warnOn: !!b.warnOn, warnPart: !!b.warnPart, warnCount: Math.min(30, Math.max(2, Math.round(Number(b.warnCount) || 5))), wwOn: b.wwOn === undefined ? s.wwOn !== false : !!b.wwOn, wwCount: Math.min(30, Math.max(1, Math.round(Number(b.wwCount ?? s.wwCount) || 5))), wwWindow: Math.min(60, Math.max(2, Math.round(Number(b.wwWindow ?? s.wwWindow) || 12))), discAuto: b.discAuto === undefined ? s.discAuto !== false : !!b.discAuto, discTime: time(b.discTime, s.discTime || "20:30"), missingAuto: !!b.missingAuto, missingPart: !!b.missingPart, weekly: !!b.weekly, monthlyAuto: b.monthlyAuto === undefined ? !!s.monthlyAuto : !!b.monthlyAuto, weeklyAuto: b.weeklyAuto === undefined ? !!s.weeklyAuto : !!b.weeklyAuto, weeklySkipDay: b.weeklySkipDay === undefined ? s.weeklySkipDay !== false : !!b.weeklySkipDay, monthly: !!b.monthly, evalMsg: b.evalMsg === undefined ? s.evalMsg !== false : !!b.evalMsg, retryFailed: b.retryFailed === undefined ? s.retryFailed !== false : !!b.retryFailed, weeklyDay: Math.min(6, Math.max(0, Number(b.weeklyDay) || 5)), tpl: { ...s.tpl },
    };
    if (n.sendTime <= n.composeTime) bad("발송 시간은 미리보기 시간보다 늦어야 해요.");
    // fields a form didn't send keep their saved value
    n.channel = b.channel === undefined ? s.channel : b.channel === "ata" ? "ata" : "sms";
    n.smsOff = b.smsOff === undefined ? !!s.smsOff : !!b.smsOff;
    n.pfId = b.pfId === undefined ? s.pfId : clip(b.pfId, 60).replace(/\s/g, "");
    for (const key of ["ata", "ata2"]) {
      if (b[key] === undefined) { n[key] = s[key] || {}; continue; }
      n[key] = {};
      for (const k of ATA_KINDS) {
        const a = b[key] && b[key][k]; if (!a || !(a.id || a.body)) continue;
        const id = clip(a.id, 60).replace(/\s/g, ""), bodyT = clip(a.body, 1000), old = (s[key] || {})[k];
        n[key][k] = { id, body: bodyT, ...(old && old.ok === id + "#2" && old.body === bodyT ? { ok: id + "#2", btn: old.btn || "" } : {}) };
      }
    }
    n.style = b.style === undefined ? s.style || "basic" : b.style === "cushion" ? "cushion" : "basic";
    if (n.channel === "ata" && !n.pfId) bad("알림톡을 쓰려면 카카오 채널 ID(pfId)를 넣어 주세요.");
    n.phr = { ...s.phr };
    for (const k of Object.keys(DEFAULTS.phr)) if (b.phr && Array.isArray(b.phr[k])) n.phr[k] = b.phr[k].map((x) => clip(x, 200)).filter(Boolean).slice(0, 30);
    for (const k of Object.keys(DEFAULTS.atpl)) if (b.atpl && typeof b.atpl[k] === "string") { const t = clip(b.atpl[k], 500); if (!t) bad("출결 문구를 비워 둘 수 없어요."); n.atpl[k] = t; }
    for (const k of Object.keys(DEFAULTS.tpl)) if (b.tpl && typeof b.tpl[k] === "string") { const t = clip(b.tpl[k], 1500); if (!t) bad("메시지 문구를 비워 둘 수 없어요."); n.tpl[k] = t; }
    await setConf(env, "settings", JSON.stringify(n));
    const notes = n.channel === "ata" ? await syncAta(env, n) : [];
    return json({ ok: true, settings: n, notes });
  }
  return fail(404, "없는 주소예요.");
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await api(req, env, url.pathname); }
      catch (e) { if (e instanceof HttpError) return fail(e.status, e.message); console.error(e); return fail(500, "잠시 문제가 생겼어요. 다시 시도해 주세요."); }
    }
    const pm = /^\/p\/([\w]+)\.(\d{4}-\d{2}-\d{2})\.([0-9a-f]+)$/.exec(url.pathname);
    if (pm) { await init(env); return photoPage(env, pm[1], pm[2], pm[3]); }
    const rm = /^\/r\/([\w]+)\.(\d{4}-\d{2}-\d{2})\.([0-9a-f]+)$/.exec(url.pathname);
    if (rm) { await init(env); return discPage(env, rm[1], rm[2], rm[3]); }
    const gm = /^\/g\/(\w+)\.([0-9a-f]+)$/.exec(url.pathname);
    if (gm) { await init(env); return galleryPage(env, gm[1], gm[2]); }
    // 버튼 주소의 #{사진코드}가 채워지지 않은 예전 알림톡 등: 하얀 화면 대신 이유를 알려 줘요
    if (url.pathname === "/g" || url.pathname.startsWith("/g/")) return new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>수업 사진·영상</title><style>${PAGE_CSS}</style></head><body><main><h1>사진 주소가 비어 있어요</h1><p>이 알림톡 버튼에는 학생 정보가 들어 있지 않아요. 예전에 보낸 알림톡이라면 학원에서 다시 보내 드릴게요. 새로 받은 알림톡의 버튼을 눌러 주세요.</p></main></body></html>`, { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (url.pathname === "/r" || url.pathname.startsWith("/r/")) return new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>디스커션 녹음</title><style>${PAGE_CSS}</style></head><body><main><h1>녹음 주소가 비어 있어요</h1><p>이 알림톡 버튼에 녹음 정보가 들어 있지 않아요. 학원에 문의해 주시면 다시 보내 드릴게요.</p></main></body></html>`, { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    const mm = /^\/m\/(\w+)$/.exec(url.pathname);
    if (mm) { await init(env); return mediaFile(env, req, mm[1], url.searchParams.get("t") || ""); }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_e, env, ctx) { ctx.waitUntil(tick(env)); },
};
