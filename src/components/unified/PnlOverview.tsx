"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { MONTHS, accountsTotal, channelTotals, hiddenInPnl, inBudgetTotal, isSensitiveAccount, money, percent, revenueMetrics, sum } from "@/lib/budget";
import { api, downloadCsv } from "@/lib/client";
import type { Channel, DepartmentDoc, PnlPrior, RevenuePlan, SgaCompareRow } from "@/lib/types";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { UnlockDialog, useSensitiveAccess } from "../SensitiveGate";
import { Modal, StatCard, useUi, type Viewer } from "../ui";
import { PlanRowDialog } from "./PlanRowDialog";

interface PnlRow {
  label: string;
  months: number[];
  prior: number | null;
  kind: "head" | "sub" | "account" | "result";
  cogsIndex?: number;
  editKey?: string; // 2026(전년) 값 수정 시 저장 키(항목명) — plan.pnl2026[editKey]
}

const ratio = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");

// 판관비 예산비교(부서별 비교 요약) 기본값 — 2027_부서별_판관비_예산비교_1.xlsx 첫 시트. 경영지원이 수정해 저장하면 plan.sgaCompare 사용
const SGA_COMPARE_DEFAULT: SgaCompareRow[] = [
  { dept: "임원", budget2026: 48500000, actual2026: 66801441, budget2027: 114240000, note: "- 사업개발 관련 수수료(이훈) 약 1,400만원 → 5,600만원\n- AI 구독료 연간 600만원\n- 사업개발 여비교통비, 복리후생비, 접대비 520만원" },
  { dept: "경영지원", budget2026: 103318578, actual2026: 77586718, budget2027: 105364078, note: "- 전사 워크숍, 기타 행사 1,420만원\n- 기술보증기금 대출 관련 보증료 4건 (5년 이상 장기보증으로 인한 이율 증가) 630만원\n- 지급수수료(AI 구독료, 채용수수료 등) 340만원\n- 매장 라운딩 관련 식대 및 교통비 190만원" },
  { dept: "공통", budget2026: 1614132763, actual2026: 1492496927, budget2027: 1386320435, note: "- 본사 및 매장 직원급여 약 1억원 감소\n- 기업부설 연구소 인건비 약 600만원 감소" },
  { dept: "마케팅", budget2026: 298176387, actual2026: 164074056, budget2027: 348081866, note: "- 마케팅피 148,000,000원\n- 포켓몬 연장 계약 MG 500만원\n- 광고비(온/오프라인 통합) 3,600만원" },
  { dept: "영업", budget2026: 888297664, actual2026: 719302100, budget2027: 718494004, note: "" },
  { dept: "온라인고객지원", budget2026: 255355770, actual2026: 166980349, budget2027: 150930736, note: "- 쿠팡 광고비 약 1,522만원 → 420만원으로 약 1,100만원 감소\n- 온라인 판매수수료 중 상계 추정 채널 예산 제외 약 500만원 감소" },
  { dept: "디자인", budget2026: 94229480, actual2026: 92369484, budget2027: 101977920, note: "- 지급수수료 (매장·팝업 원복공사, AI 구독료, 프로그램 사용료) 약 420만원\n- 앱 출시 관련 서버 호스팅 비용 140만원\n- 신규 입점 관련 그래픽 및 목공·시공 450만원" },
];
const sgaNum = (s: string) => { const n = Number(String(s).replace(/,/g, "").trim() || "0"); return Number.isFinite(n) ? n : 0; };
// 집행률 = 예상실적/예산, 증감액 = 2027예산 − 2026예상실적, 증감률 = 증감액/2026예상실적, 구분 = 증감액 ≥ 0 ? 증액 : 감액
const sgaDerive = (budget2026: number, actual2026: number, budget2027: number) => ({
  exec: budget2026 ? actual2026 / budget2026 : null,
  diff: budget2027 - actual2026,
  rate: actual2026 ? (budget2027 - actual2026) / actual2026 : null,
  kind: budget2027 - actual2026 >= 0 ? "증액" : "감액",
});
const pctNoSign = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`); // 집행률(부호 없음)
// 주요증감내역 입력칸 — 내용 길이에 맞춰 높이 자동 확장(내부 스크롤 없음)
function AutoNote({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const resize = () => { const el = ref.current; if (el) { el.style.height = "auto"; const cs = getComputedStyle(el); const b = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth); el.style.height = `${el.scrollHeight + b}px`; } };
  useEffect(resize, [value]);
  return <textarea ref={ref} className="sga-note-input" rows={1} value={value} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} onInput={resize} />;
}

// ── 판관비 예산비교 나머지 탭(계정별 전체 비교·부서별 상세·2026년 예산 요약) — 2027_손익_판관비_팝업_시뮬레이션 기준, 읽기 전용 ──
const fmtRound = (n: number) => Math.round(n).toLocaleString("ko-KR");
const sgaPctSigned = (rate: number | null, isNew: boolean) => (isNew ? "신규" : rate === null ? "—" : `${rate >= 0 ? "+" : ""}${(rate * 100).toFixed(1)}%`);
const SGA_DEPTS = ["임원", "경영지원", "공통", "마케팅", "영업", "온라인고객지원", "디자인"];
// 계정별 전체 비교 — [계정과목, 2026 예상실적, 2027 예산] · 증감액·증감률·구분은 자동
const SGA_ACCOUNTS: [string, number, number][] = [
  ["직원급여", 1097280848, 997057245],
  ["잡급", 71357638.6666667, 63800000],
  ["용역비", 70635962.33333337, 80190000],
  ["복리후생비", 96652483.66666663, 117454200],
  ["여비교통비", 36350547.99999997, 43594700],
  ["접대비", 9899957.666666672, 13125864],
  ["통신비", 6508870.999999991, 8140000],
  ["세금과공과", 54307413.333333336, 54258235],
  ["지급임차료", 307091729.333333, 286476000],
  ["보험료", 41737215.6666667, 47844157],
  ["차량유지비", 24381529, 26845000],
  ["경상연구개발비", 148086954.666667, 142450002],
  ["운반비", 482240, 960000],
  ["도서인쇄비", 724309.3333333334, 610000],
  ["소모품비", 17382165.333333366, 18760000],
  ["지급수수료", 117500261.99999994, 325810012],
  ["광고선전비", 242019329.333333, 257136640],
  ["판매촉진비", 165115214.666667, 157520000],
  ["건물관리비", 59659416, 43392504],
  ["판매수수료", 212436986.66666698, 239984480],
];
// 부서별 상세 — 부서별 [계정과목, 2026 예상실적, 2027 예산]
const SGA_DEPT_DETAIL: Record<string, [string, number, number][]> = {
  임원: [
    ["복리후생비", 16682473.3333333, 18900000],
    ["여비교통비", 11308388.3333333, 13680000],
    ["접대비", 6150666.66666667, 6800000],
    ["통신비", 2631773.33333333, 3020000],
    ["차량유지비", 7338333.33333333, 7700000],
    ["운반비", 315413.333333333, 360000],
    ["도서인쇄비", 111880, 120000],
    ["소모품비", 2616080, 1200000],
    ["지급수수료", 19646432.3333333, 62460000],
  ],
  경영지원: [
    ["복리후생비", 13287669, 27805500],
    ["여비교통비", 5710809, 7600000],
    ["접대비", 966827, 1850000],
    ["통신비", 126999, 200000],
    ["보험료", 18947933, 25200000],
    ["차량유지비", 11494845, 12305000],
    ["지급수수료", 27051636, 30403578],
  ],
  공통: [
    ["직원급여", 1097280848, 997057245],
    ["용역비", 1953029, 0],
    ["복리후생비", 51249786.6666667, 47124200],
    ["통신비", 1461877.33333333, 1560000],
    ["세금과공과", 54224080, 54158235],
    ["지급임차료", 108960000, 110776000],
    ["보험료", 21734906.6666667, 21321301],
    ["경상연구개발비", 148086954.666667, 142450002],
    ["소모품비", 637589.333333333, 1800000],
    ["지급수수료", 6907855, 10073452],
  ],
  마케팅: [
    ["용역비", 3106666.66666667, 2390000],
    ["복리후생비", 1584694.66666667, 1260000],
    ["여비교통비", 601520, 1588700],
    ["접대비", 0, 915864],
    ["통신비", 73293.3333333333, 200000],
    ["보험료", 0, 234000],
    ["소모품비", 182025.333333333, 160000],
    ["지급수수료", 219173.333333333, 153456662],
    ["광고선전비", 156904705.333333, 183556640],
    ["판매촉진비", 1070777.33333333, 4100000],
    ["판매수수료", 331200, 220000],
  ],
  영업: [
    ["잡급", 71357638.6666667, 63800000],
    ["용역비", 65576266.6666667, 77800000],
    ["복리후생비", 11396609.3333333, 15324500],
    ["여비교통비", 16088616, 16718000],
    ["접대비", 2671130.66666667, 3260000],
    ["통신비", 2209701.33333333, 2920000],
    ["세금과공과", 83333.3333333333, 100000],
    ["지급임차료", 198131729.333333, 175700000],
    ["보험료", 76130.6666666667, 120000],
    ["차량유지비", 5548350.66666667, 6840000],
    ["운반비", 166826.666666667, 600000],
    ["도서인쇄비", 7625.33333333333, 0],
    ["소모품비", 1930888, 3600000],
    ["판매촉진비", 163036358.666667, 153420000],
    ["건물관리비", 59659416, 43392504],
    ["판매수수료", 121361478.666667, 154899000],
  ],
  온라인고객지원: [
    ["복리후생비", 1215533.33333333, 3420000],
    ["여비교통비", 0, 580000],
    ["접대비", 0, 120000],
    ["통신비", 5226.66666666667, 240000],
    ["보험료", 978245.333333333, 968856],
    ["지급수수료", 50283745.3333333, 51856400],
    ["광고선전비", 22745212, 8880000],
    ["판매촉진비", 1008078.66666667, 0],
    ["판매수수료", 90744308, 84865480],
  ],
  디자인: [
    ["복리후생비", 1235717.33333333, 3620000],
    ["여비교통비", 2641214.66666667, 3428000],
    ["접대비", 111333.333333333, 180000],
    ["도서인쇄비", 604804, 490000],
    ["소모품비", 12015582.6666667, 12000000],
    ["지급수수료", 13391420, 17559920],
    ["광고선전비", 62369412, 64700000],
  ],
};
// 2026년 예산 요약 — [계정과목, 2026 예산, 2026 예상실적] · 차액·집행률 자동
const SGA_PRIOR2026: [string, number, number][] = [
  ["직원급여", 1157824134, 1097280848],
  ["잡급", 114864000, 71357639],
  ["용역비", 72370000, 70635962],
  ["복리후생비", 138634632, 96652484],
  ["여비교통비", 42560000, 36350548],
  ["접대비", 13760776, 9899958],
  ["통신비", 9072000, 6508871],
  ["세금과공과", 67934573, 54307413],
  ["지급임차료", 339478992, 307091729],
  ["보험료", 57890103, 41737216],
  ["차량유지비", 35861000, 24381529],
  ["경상연구개발비", 170712510, 148086955],
  ["운반비", 840000, 482240],
  ["도서인쇄비", 2261276, 724309],
  ["소모품비", 20175000, 17382165],
  ["지급수수료", 246612959, 117500262],
  ["광고선전비", 299162495, 242019329],
  ["판매촉진비", 186112672, 165115215],
  ["건물관리비", 69600000, 59659416],
  ["판매수수료", 256283520, 212436987],
];

// 계정 단위 6열 표(계정별 전체 비교 · 부서별 상세 공용) — 증감액/증감률 파랑(+)·빨강(−), 구분 칩
function SgaAcctTable({ rows, totalLabel }: { rows: [string, number, number][]; totalLabel: string }) {
  const tActual = rows.reduce((s, r) => s + r[1], 0);
  const tBudget = rows.reduce((s, r) => s + r[2], 0);
  const renderRow = (name: string, actual: number, budget: number, total: boolean) => {
    const diff = budget - actual;
    const isNew = actual === 0 && budget > 0;
    const rate = actual ? diff / actual : null;
    const pos = diff >= 0;
    return (
      <tr key={name} className={total ? "sga-total" : undefined}>
        <td className={total ? undefined : "sga-dept"}>{name}</td>
        <td className="num">{fmtRound(actual)}</td>
        <td className="num">{fmtRound(budget)}</td>
        <td className={`num ${pos ? "sga-up-tx" : "sga-down-tx"}`}>{pos ? "+" : ""}{fmtRound(diff)}</td>
        <td className={`num ${pos ? "sga-up-tx" : "sga-down-tx"}`}>{sgaPctSigned(rate, isNew)}</td>
        <td className="sga-kind"><span className={`sga-chip ${isNew ? "neu" : pos ? "up" : "down"}`}>{isNew ? "신규" : pos ? "증액" : "감액"}</span></td>
      </tr>
    );
  };
  return (
    <div className="sga-scroll">
      <table className="sga-table">
        <colgroup>
          <col style={{ width: "22%" }} />
          <col style={{ width: "19%" }} />
          <col style={{ width: "19%" }} />
          <col style={{ width: "16%" }} />
          <col style={{ width: "13%" }} />
          <col style={{ width: "11%" }} />
        </colgroup>
        <thead>
          <tr>
            <th>계정과목</th>
            <th>2026년 예상실적</th>
            <th>2027년 예산</th>
            <th>
              증감액<span className="sub-line">(27년−26년)</span>
            </th>
            <th>증감률</th>
            <th>구분</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => renderRow(r[0], r[1], r[2], false))}
          {renderRow(totalLabel, tActual, tBudget, true)}
        </tbody>
      </table>
    </div>
  );
}

// 2026년 예산 요약 5열 표 — 집행률 = 예상실적 ÷ 예산
function SgaPriorTable({ rows }: { rows: [string, number, number][] }) {
  const tBudget = rows.reduce((s, r) => s + r[1], 0);
  const tActual = rows.reduce((s, r) => s + r[2], 0);
  const renderRow = (name: string, budget: number, actual: number, total: boolean) => {
    const diff = budget - actual;
    const exec = budget ? actual / budget : null;
    return (
      <tr key={name} className={total ? "sga-total" : undefined}>
        <td className={total ? undefined : "sga-dept"}>{name}</td>
        <td className="num">{fmtRound(budget)}</td>
        <td className="num">{fmtRound(actual)}</td>
        <td className="num">{fmtRound(diff)}</td>
        <td className="num">{pctNoSign(exec)}</td>
      </tr>
    );
  };
  return (
    <div className="sga-scroll">
      <table className="sga-table">
        <colgroup>
          <col style={{ width: "26%" }} />
          <col style={{ width: "20%" }} />
          <col style={{ width: "20%" }} />
          <col style={{ width: "20%" }} />
          <col style={{ width: "14%" }} />
        </colgroup>
        <thead>
          <tr>
            <th>계정과목</th>
            <th>2026년 예산</th>
            <th>2026년 예상실적</th>
            <th>
              차액<span className="sub-line">(예산−실적)</span>
            </th>
            <th>집행률</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => renderRow(r[0], r[1], r[2], false))}
          {renderRow("전체 합계", tBudget, tActual, true)}
        </tbody>
      </table>
    </div>
  );
}

// 손익 기준 예산안 — 원본 HTML 에서 숨겨져 있던 '손익 기준 / 영업손익 취합본'을 되살린 것.
//   매출액(손익계산서 = ERP 목표 − 수수료) − 매출원가(경영지원 입력) = 매출총이익 − 판관비(물류를 뺀 전 부서 계정 — 물류 금액은 물류 탭에서만) = 영업손익
export function PnlOverview({
  year,
  prevYear,
  departments,
  bcOn,
  channels,
  plan,
  pnlPrior,
  hidden,
  onPlanSaved,
  viewer,
}: {
  year: number;
  prevYear: number;
  departments: DepartmentDoc[];
  bcOn: boolean; // 사업개발(BC)=임원 포함 — false면 판관비 팝업에서도 임원 제외(표시·합계)
  channels: Channel[];
  plan: RevenuePlan;
  pnlPrior: PnlPrior[];
  hidden: Record<string, string[]>; // 계정과목 노출 설정(계정과목 → 숨긴 부서코드)
  onPlanSaved: (plan: RevenuePlan) => void;
  viewer: Viewer;
}) {
  const [cogsIndex, setCogsIndex] = useState<number | null>(null);
  // 2026(전년)·증감률을 별도 칸으로 편다 — 아주 좁은 화면(모바일)에서만 아랫줄로 접어 가로 폭을 줄인다
  const compact = useMediaQuery("(max-width: 820px)");
  // 급여 등 경영지원 전용 계정 줄은 비밀번호 확인 전 가림
  const sensitive = useSensitiveAccess({ isAdmin: viewer.isAdmin, master: viewer.master });
  const [unlocking, setUnlocking] = useState(false);

  // 원가율(매출원가 = 매출액 × 원가율) — 경영지원만. 사업개발 ON/OFF마다 각각 고정(ON=cogsRate, OFF=cogsRateOff). 적용하면 저장되어 모두에게 반영
  const { notify } = useUi();
  const activeRate = bcOn ? (plan.cogsRate ?? null) : (plan.cogsRateOff ?? plan.cogsRate ?? null); // 현재 토글에서 쓰는 원가율. OFF는 cogsRateOff(없으면 ON값)
  const [rateText, setRateText] = useState(activeRate != null ? String(+(activeRate * 100).toFixed(10)) : "");
  useEffect(() => {
    const r = bcOn ? (plan.cogsRate ?? null) : (plan.cogsRateOff ?? plan.cogsRate ?? null);
    setRateText(r != null ? String(+(r * 100).toFixed(10)) : ""); // ON/OFF 전환·저장 시 해당 버전 값으로
  }, [bcOn, plan.cogsRate, plan.cogsRateOff]);
  const [savingRate, setSavingRate] = useState(false);
  // 2026(전년) 손익 열 전체 수정 — 경영지원만. [2026년 예산 수정] → 열 전체 입력칸 → 저장
  const [editing2026, setEditing2026] = useState(false);
  const [draft2026, setDraft2026] = useState<Record<string, string>>({});
  const [saving2026, setSaving2026] = useState(false);
  const saveRate = async (rate: number | null) => {
    setSavingRate(true);
    try {
      const field = bcOn ? "cogsRate" : "cogsRateOff"; // ON/OFF 각각 저장
      const { plan: next } = await api<{ plan: RevenuePlan }>("/api/revenue", { method: "PATCH", body: JSON.stringify({ revision: plan.revision, [field]: rate }) });
      onPlanSaved(next);
      const ver = bcOn ? "사업개발 ON" : "사업개발 OFF";
      notify(rate == null ? `${ver} 원가율을 해제했습니다 — 제품·상품 매출원가 수동 입력을 씁니다.` : `${ver} 원가율 ${+(rate * 100).toFixed(4)}%를 적용했습니다.`);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setSavingRate(false);
    }
  };
  const applyRate = () => {
    const pct = Number(rateText.replace(/,/g, "").trim());
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return notify("원가율은 0~100 사이 숫자로 입력해 주세요.", true);
    void saveRate(pct / 100);
  };

  const sensitiveNames = useMemo(() => new Set(departments.flatMap((d) => d.accounts.filter(isSensitiveAccount).map((a) => a.name))), [departments]);
  const maskedRow = (label: string) => !sensitive.visible && sensitiveNames.has(label);
  const priorOf = (name: string) => plan.pnl2026?.[name] ?? pnlPrior.find((p) => p.name === name)?.prior ?? null;

  const rows = useMemo<PnlRow[]>(() => {
    const { values } = channelTotals(departments, channels);
    const revenue = revenueMetrics(values, plan.fees, plan.erpOverride).net;
    // 원가율이 있으면 매출원가 = 매출액 × 원가율(월별 자동), 없으면 제품·상품 수동입력 합
    const rate = bcOn ? (plan.cogsRate ?? null) : (plan.cogsRateOff ?? plan.cogsRate ?? null); // 사업개발 ON/OFF별 원가율
    const cogs = rate != null ? revenue.map((v) => Math.round(v * rate)) : MONTHS.map((_, m) => plan.cogs.reduce((s, r) => s + (r.values[m] || 0), 0));
    const gross = revenue.map((v, m) => v - cogs[m]);
    // 계정과목 노출의 ‘2027 손익’ 칸에서 미포함한 계정은 판관비 합계·표에서 모두 뺀다(물류처럼 — 금액이 있어도 제외)
    const accountList = (departments[0]?.accounts ?? []).filter((a) => !hiddenInPnl(hidden, a.name));
    const accountNames = accountList.map((a) => a.name);
    const accountMonths = accountNames.map((name) =>
      MONTHS.map((_, m) => departments.filter((d) => inBudgetTotal(d.code)).reduce((t, d) => t + (d.accounts.find((a) => a.name === name)?.rows.reduce((s, r) => s + (r.values[m] || 0), 0) ?? 0), 0)),
    );
    const sga = MONTHS.map((_, m) => accountMonths.reduce((t, a) => t + a[m], 0));
    const operating = gross.map((v, m) => v - sga[m]);
    const accountRows = accountList.map((a, i) => ({ label: a.name, months: accountMonths[i], prior: priorOf(a.origin ?? a.name), kind: "account" as const, editKey: a.origin ?? a.name })); // 이름을 고쳐도 전년 값은 원래 이름으로
    return [
      { label: "Ⅰ.매출액", months: revenue, prior: priorOf("Ⅰ.매출액"), kind: "head", editKey: "Ⅰ.매출액" },
      { label: rate != null ? `Ⅱ.매출원가 (원가율 ${(rate * 100).toFixed(rate * 100 % 1 ? 1 : 0)}%)` : "Ⅱ.매출원가", months: cogs, prior: priorOf("Ⅱ.매출원가"), kind: "head", editKey: "Ⅱ.매출원가" },
      // 원가율 적용 중이면 제품·상품 수동줄은 숨긴다(원가율이 매출원가를 덮어쓰므로)
      ...(rate != null ? [] : plan.cogs.map((c, i) => ({ label: c.label, months: c.values, prior: null, kind: "sub" as const, cogsIndex: i }))),
      { label: "Ⅲ.매출총이익", months: gross, prior: priorOf("Ⅲ.매출총이익"), kind: "result", editKey: "Ⅲ.매출총이익" },
      ...accountRows,
      { label: "Ⅳ.판매비와관리비", months: sga, prior: priorOf("Ⅳ.판매비와관리비"), kind: "head", editKey: "Ⅳ.판매비와관리비" },
      { label: "Ⅴ.영업손익", months: operating, prior: priorOf("Ⅴ.영업손익"), kind: "result", editKey: "Ⅴ.영업손익" },
    ];
  }, [departments, channels, plan, pnlPrior, hidden, bcOn]); // priorOf 는 pnlPrior 로만 결정된다 · bcOn: 원가율 ON/OFF 반영

  const get = (label: string) => rows.find((r) => r.label === label)!;
  const total = (label: string) => sum(get(label).months);
  const revenueTotal = total("Ⅰ.매출액");
  const grossTotal = total("Ⅲ.매출총이익");
  const sgaTotal = total("Ⅳ.판매비와관리비");
  const opTotal = total("Ⅴ.영업손익");
  const cogsEmpty = activeRate == null && total("Ⅱ.매출원가") === 0; // 원가율 적용 중이면 '미입력' 안내 안 함
  const change = (now: number, before: number | null) => (before === null || before === 0 ? null : (now - before) / Math.abs(before));

  // [2026년 예산 수정] — 현재 보이는(가려지지 않은) 2026 값을 입력칸에 채우고 수정 모드로
  const enterEdit2026 = () => {
    const d: Record<string, string> = {};
    rows.forEach((r) => {
      if (r.editKey && !maskedRow(r.label)) d[r.editKey] = r.prior == null ? "" : String(r.prior);
    });
    setDraft2026(d);
    setEditing2026(true);
  };
  const savePnl2026 = async () => {
    const next: Record<string, number> = { ...(plan.pnl2026 ?? {}) }; // 가려진 줄(급여 등)은 기존 값 유지
    for (const [k, raw] of Object.entries(draft2026)) {
      const n = Number(String(raw).replace(/,/g, "").trim() || "0");
      if (!Number.isFinite(n)) return notify(`‘${k}’ 값이 숫자가 아닙니다.`, true);
      next[k] = Math.round(n);
    }
    setSaving2026(true);
    try {
      const { plan: p } = await api<{ plan: RevenuePlan }>("/api/revenue", { method: "PATCH", body: JSON.stringify({ revision: plan.revision, pnl2026: next }) });
      onPlanSaved(p);
      setEditing2026(false);
      notify("2026년 손익(전년) 값을 저장했습니다.");
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setSaving2026(false);
    }
  };

  // 판관비 예산비교(부서별 비교 요약) — 버튼으로 펼치고, 경영지원이 2026 예산·예상실적·주요증감내역만 수정 → 집행률·증감액·증감률·구분 자동계산
  const [showSga, setShowSga] = useState(false);
  const [sgaTab, setSgaTab] = useState("부서별 비교 요약");
  const [editingSga, setEditingSga] = useState(false);
  const [sgaDraft, setSgaDraft] = useState<{ budget2026: string; actual2026: string; note: string }[]>([]);
  const [savingSga, setSavingSga] = useState(false);
  const [sgaDept, setSgaDept] = useState("임원"); // 부서별 상세 탭에서 선택된 부서
  const sgaRows = plan.sgaCompare?.rows?.length ? plan.sgaCompare.rows : SGA_COMPARE_DEFAULT;
  // 팝업 금액 전부 라이브 연동(사업개발 ON/OFF 자동 반영) — 손익과 동일(hiddenInPnl 제외·물류 제외), 계정명으로 매칭. 2026(예산·예상실적)은 엑셀 참고값 유지.
  const deptSga2027: Record<string, number> = {}; // 부서명 → 2027 판관비
  const compByAcct: Record<string, number> = {}; // 계정명 → 전사 2027 합계
  const deptAcctLive: Record<string, Record<string, number>> = {}; // 부서명 → 계정명 → 2027
  for (const d of departments) {
    if (!inBudgetTotal(d.code)) continue;
    const perAcct: Record<string, number> = (deptAcctLive[d.name] = {});
    let total = 0;
    for (const a of d.accounts) {
      if (hiddenInPnl(hidden, a.name)) continue;
      const t = accountsTotal([a]);
      total += t;
      compByAcct[a.name] = (compByAcct[a.name] ?? 0) + t;
      perAcct[a.name] = (perAcct[a.name] ?? 0) + t;
    }
    deptSga2027[d.name] = total;
  }
  const visibleSgaRows = sgaRows.map((r) => ({ ...r, budget2027: deptSga2027[r.dept] ?? r.budget2027 }));
  const visibleSgaDepts = SGA_DEPTS;
  const activeSgaDept = sgaDept;
  // 주요증감내역 — ON은 note, OFF는 noteOff(별도 입력). 수정도 켜진 상태(ON/OFF)에 맞춰 저장된다.
  const noteOf = (r: SgaCompareRow) => (bcOn ? r.note : r.noteOff ?? "");
  // 계정별 전체 비교·부서별 상세도 라이브 2027에 연동(없으면 엑셀 참고값)
  const visibleSgaAccounts: [string, number, number][] = SGA_ACCOUNTS.map(([name, a26, b27]) => [name, a26, compByAcct[name] ?? b27]);
  const sgaDeptDetail = (dept: string): [string, number, number][] => (SGA_DEPT_DETAIL[dept] ?? []).map(([name, a26, b27]) => [name, a26, deptAcctLive[dept]?.[name] ?? b27] as [string, number, number]);
  const enterEditSga = () => {
    setSgaDraft(sgaRows.map((r) => ({ budget2026: String(r.budget2026), actual2026: String(r.actual2026), note: bcOn ? r.note : r.noteOff ?? "" })));
    setEditingSga(true);
  };
  const setSgaField = (i: number, f: "budget2026" | "actual2026" | "note", v: string) => setSgaDraft((d) => d.map((r, j) => (j === i ? { ...r, [f]: v } : r)));
  const saveSga = async () => {
    const rows: SgaCompareRow[] = sgaRows.map((r, i) => ({
      dept: r.dept,
      budget2026: Math.round(sgaNum(sgaDraft[i]?.budget2026 ?? "")),
      actual2026: Math.round(sgaNum(sgaDraft[i]?.actual2026 ?? "")),
      budget2027: r.budget2027, // 2027 예산은 라이브 판관비에 연동(저장값은 보존만)
      note: bcOn ? (sgaDraft[i]?.note ?? "").trim() : r.note ?? "", // ON일 때만 note 수정
      noteOff: bcOn ? r.noteOff ?? "" : (sgaDraft[i]?.note ?? "").trim(), // OFF일 때만 noteOff 수정
    }));
    if (rows.some((r) => r.budget2026 < 0 || r.actual2026 < 0)) return notify("금액은 0 이상이어야 합니다.", true);
    setSavingSga(true);
    try {
      const { plan: p } = await api<{ plan: RevenuePlan }>("/api/revenue", { method: "PATCH", body: JSON.stringify({ revision: plan.revision, sgaCompare: { rows } }) });
      onPlanSaved(p);
      setEditingSga(false);
      notify("판관비 예산비교를 저장했습니다.");
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setSavingSga(false);
    }
  };

  const exportCsv = () =>
    downloadCsv(`${year}_손익_기준_예산안.csv`, [
      ["구분", `${prevYear}`, `${year}`, "증감", "증감률", ...MONTHS],
      ...rows.map((r) => {
        const now = sum(r.months);
        const c = change(now, r.prior);
        if (maskedRow(r.label)) return [r.label, "", "", "", "", ...r.months.map(() => "")];
        return [r.label, r.prior ?? "", now, r.prior === null ? "" : now - r.prior, c === null ? "" : `${(c * 100).toFixed(1)}%`, ...r.months];
      }),
    ]);

  return (
    <>
      <div className="section-title">
        <div>
          <h2>{year} 손익 기준 예산안</h2>
          <span className="muted">매출액(손익계산서) − 매출원가 = 매출총이익 − 판매비와관리비(물류 제외 전 부서 합산) = 영업손익</span>
        </div>
        <div className="actions">
          <button type="button" className="primary" onClick={() => setShowSga((s) => !s)} title="부서별 판관비 예산 비교 표 보기/숨기기">
            판관비 예산비교
          </button>
          {!sensitive.visible && sensitive.canUnlock && (
            <button type="button" onClick={() => setUnlocking(true)} title="급여 등 경영지원 전용 계정 줄 보기">
              🔒 급여 등 보기
            </button>
          )}
          <button type="button" onClick={exportCsv}>
            손익 CSV
          </button>
        </div>
      </div>
      <div className="cards">
        <StatCard label={`${year} 매출액`} value={money(revenueTotal)} note={`${prevYear} 대비 ${percent(change(revenueTotal, priorOf("Ⅰ.매출액")))}`} />
        <StatCard label="매출총이익" value={money(grossTotal)} note={`매출총이익률 ${ratio(grossTotal, revenueTotal)}${cogsEmpty ? " · 매출원가 입력 전" : ""}`} />
        <StatCard label="판매비와관리비" value={money(sgaTotal)} note={`${prevYear} 대비 ${percent(change(sgaTotal, priorOf("Ⅳ.판매비와관리비")))} · 매출 대비 ${ratio(sgaTotal, revenueTotal)}`} />
        <StatCard label="영업손익" value={money(opTotal)} note={`영업이익률 ${ratio(opTotal, revenueTotal)} · ${prevYear} ${money(priorOf("Ⅴ.영업손익"))}원`} />
      </div>
      {cogsEmpty && (
        <div className="banner warn">
          <span>
            매출원가가 아직 입력되지 않아 매출총이익이 매출액과 같게 나옵니다. 표의 <b>제품매출원가·상품매출원가</b> 줄을 눌러 월별로 입력하세요(가이드라인 2번: 경영지원 담당).
          </span>
        </div>
      )}
      <section className="panel">
        <div className="panel-head">
          <h3>손익 기준 예산안</h3>
          {viewer.isAdmin && (
            <div className="pnl-admin-tools">
              {!editing2026 ? (
                <button type="button" className="primary" onClick={enterEdit2026} title="2026(전년) 손익 값을 전체 수정합니다. 급여 등 가려진 줄은 먼저 🔒 보기로 풀어야 수정됩니다.">
                  2026년 예산 수정
                </button>
              ) : (
                <>
                  <button type="button" className="primary" disabled={saving2026} onClick={() => void savePnl2026()}>
                    {saving2026 ? "저장 중…" : "저장"}
                  </button>
                  <button type="button" disabled={saving2026} onClick={() => setEditing2026(false)}>
                    취소
                  </button>
                </>
              )}
            <span className="cogs-rate" title="매출원가 = 매출액 × 원가율로 자동 계산됩니다. 사업개발 ON/OFF마다 원가율이 각각 저장됩니다(지금은 해당 토글 값 수정). 비우고 [해제]하면 제품·상품 매출원가 수동 입력을 씁니다.">
              원가율 <b style={{ fontWeight: 800 }}>{bcOn ? "(사업개발 ON)" : "(사업개발 OFF)"}</b>
              <input
                type="number"
                inputMode="decimal"
                min={0}
                max={100}
                step={0.1}
                value={rateText}
                disabled={savingRate}
                placeholder="예: 50"
                aria-label="매출원가 원가율(%)"
                onChange={(e) => setRateText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) applyRate();
                }}
              />
              %
              <button type="button" className="primary" disabled={savingRate} onClick={applyRate}>
                적용
              </button>
              {activeRate != null && (
                <button type="button" disabled={savingRate} onClick={() => { setRateText(""); void saveRate(null); }}>
                  해제
                </button>
              )}
            </span>
            </div>
          )}
        </div>
        <p className="muted" style={{ margin: "-4px 0 10px", fontSize: 12 }}>
          단위: 원 · {prevYear}는 원본 손익표의 전년 값 · 매출액은 전체 매출 현황의 ‘(손익계산서) 매출액’ · 판관비는 부서 화면 입력값 실시간 합산 · 원가율을 넣으면 매출원가·매출총이익·증감이 자동으로 바뀝니다
        </p>
        <div className="tablewrap free">
          <table className="pnl-table fit-table">
            <colgroup>
              <col style={{ width: "9%" }} />
              {compact ? (
                <>
                  <col style={{ width: "8.4%" }} />
                  <col style={{ width: "7.8%" }} />
                </>
              ) : (
                <>
                  <col style={{ width: "7.2%" }} />
                  <col style={{ width: "7.2%" }} />
                  <col style={{ width: "7%" }} />
                  <col style={{ width: "4.6%" }} />
                </>
              )}
              {MONTHS.map((m) => (
                <col key={m} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th>구분</th>
                {compact ? (
                  <>
                    <th>
                      {year}
                      <span className="sub-line">{prevYear}</span>
                    </th>
                    <th>
                      증감
                      <span className="sub-line">증감률</span>
                    </th>
                  </>
                ) : (
                  <>
                    <th>{prevYear}</th>
                    <th>{year}</th>
                    <th>증감</th>
                    <th>증감률</th>
                  </>
                )}
                {MONTHS.map((m) => (
                  <th key={m}>{m}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const now = sum(r.months);
                const c = change(now, r.prior);
                if (maskedRow(r.label))
                  return (
                    <tr key={r.label} className={`pnl-${r.kind}`}>
                      <td>
                        {r.label} <span className="lock-chip">🔒</span>
                      </td>
                      {Array.from({ length: (compact ? 2 : 4) + MONTHS.length }, (_, i) => (
                        <td key={i} className="masked-cell">
                          •••
                        </td>
                      ))}
                    </tr>
                  );
                return (
                  <tr key={r.label} className={`pnl-${r.kind}`}>
                    <td>
                      {r.cogsIndex !== undefined ? (
                        <button type="button" className="link" onClick={() => setCogsIndex(r.cogsIndex!)} title="월별 매출원가 입력">
                          {r.label} ✎
                        </button>
                      ) : (
                        r.label
                      )}
                    </td>
                    {compact ? (
                      <>
                        <td>
                          <b>{money(now)}</b>
                          {editing2026 && r.editKey ? (
                            <input
                              className="pnl-edit-input compact"
                              inputMode="numeric"
                              value={draft2026[r.editKey] ?? ""}
                              aria-label={`${r.label} ${prevYear} 값`}
                              onChange={(e) => { const v = e.target.value; setDraft2026((d) => ({ ...d, [r.editKey!]: v })); }}
                            />
                          ) : (
                            r.prior !== null && <span className="sub-line">{money(r.prior)}</span>
                          )}
                        </td>
                        <td className={r.prior !== null && now - r.prior < 0 ? "neg" : undefined}>
                          {r.prior === null ? "" : money(now - r.prior)}
                          {r.prior !== null && <span className={`sub-line${c !== null && c < 0 ? " neg" : ""}`}>{percent(c)}</span>}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="muted">
                          {editing2026 && r.editKey ? (
                            <input
                              className="pnl-edit-input"
                              inputMode="numeric"
                              value={draft2026[r.editKey] ?? ""}
                              aria-label={`${r.label} ${prevYear} 값`}
                              onChange={(e) => { const v = e.target.value; setDraft2026((d) => ({ ...d, [r.editKey!]: v })); }}
                            />
                          ) : r.prior === null ? (
                            ""
                          ) : (
                            money(r.prior)
                          )}
                        </td>
                        <td>
                          <b>{money(now)}</b>
                        </td>
                        <td className={r.prior !== null && now - r.prior < 0 ? "neg" : undefined}>{r.prior === null ? "" : money(now - r.prior)}</td>
                        <td className={c !== null && c < 0 ? "neg" : undefined}>{r.prior === null ? "" : percent(c)}</td>
                      </>
                    )}
                    {r.months.map((v, m) => (
                      <td key={m} className={v < 0 ? "neg" : undefined}>
                        {money(v)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {showSga && (() => {
        const s26b = visibleSgaRows.reduce((s, r, i) => s + (editingSga ? sgaNum(sgaDraft[i]?.budget2026 ?? "") : r.budget2026), 0);
        const s26a = visibleSgaRows.reduce((s, r, i) => s + (editingSga ? sgaNum(sgaDraft[i]?.actual2026 ?? "") : r.actual2026), 0);
        const s27 = visibleSgaRows.reduce((s, r) => s + r.budget2027, 0);
        const tot = sgaDerive(s26b, s26a, s27);
        const closeSga = () => { setEditingSga(false); setShowSga(false); };
        return (
          <Modal
            className="sga-dialog"
            title={
              <span className="sga-head">
                <span className="sga-crumb">2027 통합 예산 / 판관비</span>
                <span className="sga-title">2027년 부서별 판관비 예산 비교</span>
                <span className="sga-sub">2026년 예산·예상실적 대비 2027년 예산 증감 분석</span>
              </span>
            }
            onClose={closeSga}
            footer={
              <>
                <span className="sga-foot-note">기준: 2027_부서별_판관비_예산비교 · 2026년 예상실적 대비 증감 · 단위 원 · 증감액은 양수(증액)·음수(감액)</span>
                <span className="sga-foot-btns">
                  <button type="button" className="primary" onClick={closeSga}>
                    닫기
                  </button>
                </span>
              </>
            }
          >
            <div className="modal-body sga-body">
              <div className="sga-cards">
                <StatCard label="2026년 예산" value={money(s26b)} unit="" note="연간 편성액" />
                <StatCard label="2026년 예상실적" value={money(s26a)} unit="" note="연간 예상 집행액" />
                <StatCard label="2027년 예산" value={money(s27)} unit="" note="최종 편성액" />
                <StatCard
                  label="2026년 실적 대비 증감"
                  value={<span className={tot.diff >= 0 ? "sga-up-tx" : "sga-down-tx"}>{tot.diff >= 0 ? "+" : ""}{money(tot.diff)}</span>}
                  unit=""
                  note={`${percent(tot.rate)} · ${tot.kind}`}
                />
              </div>
              <div className="sga-tabbar">
                <div className="sga-tabs" role="tablist">
                  {["부서별 비교 요약", "계정별 전체 비교", "부서별 상세", "2026년 예산 요약"].map((t) => (
                    <button key={t} type="button" role="tab" aria-selected={sgaTab === t} className={sgaTab === t ? "active" : undefined} onClick={() => setSgaTab(t)}>
                      {t}
                    </button>
                  ))}
                </div>
                {viewer.isAdmin && sgaTab === "부서별 비교 요약" && (
                  <span className="sga-tab-actions">
                    {editingSga ? (
                      <>
                        <button type="button" className="primary" disabled={savingSga} onClick={() => void saveSga()}>
                          {savingSga ? "저장 중…" : "저장"}
                        </button>
                        <button type="button" disabled={savingSga} onClick={() => setEditingSga(false)}>
                          취소
                        </button>
                      </>
                    ) : (
                      <button type="button" className="primary" onClick={enterEditSga} title="2026년 예산·2026년 예상실적·주요증감내역을 수정합니다">
                        수정
                      </button>
                    )}
                  </span>
                )}
              </div>
              {sgaTab === "부서별 비교 요약" ? (
                <>
                  <p className="sga-cap">
                    <span className="sga-cap-right">단위: 원 · 7개 부서 · <b>2027 예산은 부서 예산에 자동 연동</b>(사업개발 ON/OFF 반영) · 2026 예산·예상실적·주요증감내역(ON/OFF 각각)만 수정</span>
                  </p>
                  <div className="sga-scroll">
                    <table className="sga-table">
                      <colgroup>
                        <col style={{ width: "7%" }} />
                        <col style={{ width: "10%" }} />
                        <col style={{ width: "10%" }} />
                        <col style={{ width: "6.5%" }} />
                        <col style={{ width: "10%" }} />
                        <col style={{ width: "10.5%" }} />
                        <col style={{ width: "7%" }} />
                        <col style={{ width: "5%" }} />
                        <col style={{ width: "34%" }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <th>부서</th>
                          <th className="sga-edit-col">2026년 예산</th>
                          <th className="sga-edit-col">2026년 예상실적</th>
                          <th>집행률</th>
                          <th>2027년 예산</th>
                          <th>
                            증감액<span className="sub-line">(27년−26년)</span>
                          </th>
                          <th>증감률</th>
                          <th>구분</th>
                          <th className="sga-edit-col">주요증감내역</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleSgaRows.map((r, i) => {
                          const b26 = editingSga ? sgaNum(sgaDraft[i]?.budget2026 ?? "") : r.budget2026;
                          const a26 = editingSga ? sgaNum(sgaDraft[i]?.actual2026 ?? "") : r.actual2026;
                          const d = sgaDerive(b26, a26, r.budget2027);
                          const pos = d.diff >= 0;
                          return (
                            <tr key={r.dept}>
                              <td className="sga-dept">{r.dept}</td>
                              <td className="num sga-edit-col">
                                {editingSga ? (
                                  <input className="pnl-edit-input" inputMode="numeric" value={sgaDraft[i]?.budget2026 ?? ""} aria-label={`${r.dept} 2026년 예산`} onChange={(e) => setSgaField(i, "budget2026", e.target.value)} />
                                ) : (
                                  money(r.budget2026)
                                )}
                              </td>
                              <td className="num sga-edit-col">
                                {editingSga ? (
                                  <input className="pnl-edit-input" inputMode="numeric" value={sgaDraft[i]?.actual2026 ?? ""} aria-label={`${r.dept} 2026년 예상실적`} onChange={(e) => setSgaField(i, "actual2026", e.target.value)} />
                                ) : (
                                  money(r.actual2026)
                                )}
                              </td>
                              <td className="num">{pctNoSign(d.exec)}</td>
                              <td className="num">{money(r.budget2027)}</td>
                              <td className={`num ${pos ? "sga-up-tx" : "sga-down-tx"}`}>
                                {pos ? "+" : ""}
                                {money(d.diff)}
                              </td>
                              <td className={`num ${pos ? "sga-up-tx" : "sga-down-tx"}`}>{percent(d.rate)}</td>
                              <td className="sga-kind">
                                <span className={pos ? "sga-chip up" : "sga-chip down"}>{d.kind}</span>
                              </td>
                              <td className="sga-note sga-edit-col">
                                {editingSga ? <AutoNote value={sgaDraft[i]?.note ?? ""} ariaLabel={`${r.dept} 주요증감내역`} onChange={(v) => setSgaField(i, "note", v)} /> : noteOf(r)}
                              </td>
                            </tr>
                          );
                        })}
                        <tr className="sga-total">
                          <td>전체 합계</td>
                          <td className="num">{money(s26b)}</td>
                          <td className="num">{money(s26a)}</td>
                          <td className="num">{pctNoSign(tot.exec)}</td>
                          <td className="num">{money(s27)}</td>
                          <td className={`num ${tot.diff >= 0 ? "sga-up-tx" : "sga-down-tx"}`}>
                            {tot.diff >= 0 ? "+" : ""}
                            {money(tot.diff)}
                          </td>
                          <td className={`num ${tot.diff >= 0 ? "sga-up-tx" : "sga-down-tx"}`}>{percent(tot.rate)}</td>
                          <td className="sga-kind">
                            <span className={tot.diff >= 0 ? "sga-chip up" : "sga-chip down"}>{tot.kind}</span>
                          </td>
                          <td />
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </>
              ) : sgaTab === "계정별 전체 비교" ? (
                <>
                  <p className="sga-cap">
                    <span className="sga-cap-right">단위: 원 · {SGA_ACCOUNTS.length}개 계정 · 2026년 예상실적 → 2027년 예산</span>
                  </p>
                  <SgaAcctTable rows={visibleSgaAccounts} totalLabel="전체 합계" />
                  <p className="sga-foot-note">※ 최종 제출 엑셀 기준 고정 참고표(부서별 비교 요약 수정과 별개) · 증감액·증감률 = 2027년 예산 − 2026년 예상실적</p>
                </>
              ) : sgaTab === "부서별 상세" ? (
                <>
                  <div className="sga-dept-tabs" role="tablist">
                    {visibleSgaDepts.map((d) => (
                      <button key={d} type="button" className={`sga-dept-chip ${activeSgaDept === d ? "selected" : ""}`} aria-selected={activeSgaDept === d} onClick={() => setSgaDept(d)}>
                        {d}
                      </button>
                    ))}
                  </div>
                  <p className="sga-cap">
                    <span className="sga-cap-right">
                      <b>{activeSgaDept}</b> · {sgaDeptDetail(activeSgaDept).length}개 계정 · 단위: 원
                    </span>
                  </p>
                  <SgaAcctTable rows={sgaDeptDetail(activeSgaDept)} totalLabel="부서 합계" />
                  <p className="sga-foot-note">※ 최종 제출 엑셀 기준 고정 참고표(부서별 비교 요약 수정과 별개) · 주요 증감 사유는 ‘부서별 비교 요약’ 탭 참고</p>
                </>
              ) : (
                <>
                  <p className="sga-cap">
                    <span className="sga-cap-right">단위: 원 · {SGA_PRIOR2026.length}개 계정 · 2026년 예산 집행 현황</span>
                  </p>
                  <SgaPriorTable rows={SGA_PRIOR2026} />
                  <p className="sga-foot-note">※ 최종 제출 엑셀 기준 고정 참고표(부서별 비교 요약 수정과 별개) · 집행률 = 2026년 예상실적 ÷ 예산</p>
                </>
              )}
            </div>
          </Modal>
        );
      })()}
      {unlocking && <UnlockDialog onClose={() => setUnlocking(false)} />}
      {cogsIndex !== null && <PlanRowDialog plan={plan} field="cogs" index={cogsIndex} onSaved={onPlanSaved} onClose={() => setCogsIndex(null)} />}
    </>
  );
}
