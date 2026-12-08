"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { activeChannels, zeroAccounts } from "@/lib/budget";
import { api, formatTime } from "@/lib/client";
import type { Channel, DepartmentDoc, DeptMeta, PnlPrior, Revenue2026Row, RevenuePlan, StorageKind, SyncInfo } from "@/lib/types";
import { UserMenu, useUi, type Viewer } from "../ui";
import { AccountVisibilityPanel } from "./AccountVisibilityPanel";
import { AccountsPanel } from "./AccountsPanel";
import { BackdataOverview } from "./BackdataOverview";
import { BudgetOverview } from "./BudgetOverview";
import { DeptLedgerTab } from "./DeptLedgerTab";
import { PersonnelOverview } from "./PersonnelOverview";
import { PnlOverview } from "./PnlOverview";
import { PresenceLayer, SYNC_EVENT } from "../Presence";
import { RevenueOverview } from "./RevenueOverview";

interface Health {
  storage: StorageKind;
  database: { ok: boolean; error?: string };
  onlineData: { configured: boolean; host: string };
}

const REFRESH_MS = 60_000;
const BIZDEV_CODE = "0001"; // 사업개발(BC) = 임원 부서코드 — OFF 시 전 화면 집계에서 0원 처리

// 통합 예산 대시보드 — 부서 문서들을 읽어 실시간 합산(파일 불러오기 없이)
const SETTINGS = [
  { key: "visibility", label: "계정과목 노출" },
  { key: "accounts", label: "계정 관리" },
];

export function UnifiedDashboard({
  year,
  prevYear,
  metas,
  channels,
  revenue2026,
  pnlPrior,
  prior2026,
  viewer,
}: {
  year: number;
  prevYear: number;
  metas: DeptMeta[];
  channels: Channel[];
  revenue2026: Revenue2026Row[];
  pnlPrior: PnlPrior[];
  prior2026: Record<string, number>;
  viewer: Viewer;
}) {
  const { notify } = useUi();
  const [departments, setDepartments] = useState<DepartmentDoc[] | null>(null);
  const [plan, setPlan] = useState<RevenuePlan | null>(null);
  // 계정과목 노출 설정 — 손익에서 물류에만 보이는 계정과목 줄을 빼는 데 쓴다
  const [visibility, setVisibility] = useState<{ hidden: Record<string, string[]>; revision: number }>({ hidden: {}, revision: -1 });
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [tab, setTab] = useState("revenue");
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // 사업개발(BC)=임원 포함/제외 — OFF면 전 화면 집계에서 임원(0001)을 0원 처리(보기 전용, 브라우저에 기억)
  const [bcOn, setBcOn] = useState(true);
  useEffect(() => {
    try {
      const v = localStorage.getItem("bcOn");
      if (v !== null) setBcOn(v !== "0");
    } catch {}
  }, []);
  const toggleBc = () =>
    setBcOn((v) => {
      const next = !v;
      try {
        localStorage.setItem("bcOn", next ? "1" : "0");
      } catch {}
      return next;
    });

  const tabs = [
    { key: "revenue", label: "전체 매출 현황" },
    { key: "budget", label: "전체 예산 현황" },
    { key: "pnl", label: `${year} 손익` },
    { key: "personnel", label: "인원현황" },
    ...metas.map((m) => ({ key: `dept-${m.code}`, label: m.name })),
    { key: "backdata", label: "부서별 백데이터" },
    { key: "settings", label: "설정" },
  ];
  // 설정 탭 안의 소제목 — 주소는 #visibility·#accounts 그대로
  const settings = SETTINGS.find((t) => t.key === tab);
  const navKey = settings ? "settings" : tab;

  const load = useCallback(async () => {
    try {
      const [d, r, v] = await Promise.all([
        api<{ departments: DepartmentDoc[] }>("/api/departments"),
        api<{ plan: RevenuePlan }>("/api/revenue"),
        api<{ hidden: Record<string, string[]>; revision: number }>("/api/visibility").catch(() => null), // 못 받으면 지난 설정 그대로
      ]);
      setDepartments(d.departments);
      setPlan(r.plan);
      if (v) setVisibility(v);
      setError(null);
      setSyncedAt(new Date().toISOString());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // 다른 화면이 저장하면(접속 신호의 저장 번호) 합산·매출 예산안을 바로 다시 — 새로고침 없이
  const latest = useRef({ departments, plan, visibility });
  latest.current = { departments, plan, visibility };
  useEffect(() => {
    const onSync = (e: Event) => {
      const sync = (e as CustomEvent<SyncInfo>).detail;
      const { departments: list, plan: current, visibility: shown } = latest.current;
      if (!list || !current) return;
      const changed =
        (sync.plan !== undefined && sync.plan !== current.revision) ||
        (sync.visibility !== undefined && sync.visibility !== shown.revision) ||
        Object.values(sync.depts).some((r) => {
          const d = list.find((x) => x.code === r.code);
          return !d || d.closed !== r.closed || (["accounts", "personnel", "sales"] as const).some((s) => d.revisions[s] !== r.revisions[s]);
        });
      if (changed) void load();
    };
    window.addEventListener(SYNC_EVENT, onSync);
    return () => window.removeEventListener(SYNC_EVENT, onSync);
  }, [load]);

  useEffect(() => {
    void load();
    api<Health>("/api/health")
      .then(setHealth)
      .catch(() => undefined);
  }, [load]);

  // 주소의 #탭 (새로고침·링크·뒤로가기 모두)
  useEffect(() => {
    const fromHash = () => {
      const hash = window.location.hash.slice(1);
      if (hash) setTab(hash === "settings" ? SETTINGS[0].key : hash);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  // 실시간 반영(접속 신호)이 놓친 경우를 위한 보조 — 창으로 돌아올 때 + 1분마다
  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, REFRESH_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(timer);
    };
  }, [load]);

  // 부서 탭에서 저장하면 합산 화면도 곧 갱신
  const onDeptSaved = useCallback(() => {
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => void load(), 800);
  }, [load]);

  const choose = (key: string) => {
    if (key === "settings") key = SETTINGS[0].key;
    setTab(key);
    window.history.replaceState(null, "", `#${key}`);
    window.scrollTo({ top: 0 });
  };
  // 로고 → 첫 화면(전체 매출 현황)
  const goHome = (e: React.MouseEvent) => {
    e.preventDefault();
    setTab("revenue");
    window.history.replaceState(null, "", "/");
    window.scrollTo({ top: 0 });
  };

  // 사업개발(임원) 제외 데이터 — bcOn=false면 임원(0001)을 집계 입력에서 뺀다(화면 표시용; 저장 원본 plan/prior2026 은 그대로)
  const omitBizdev = <T,>(rec: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(rec).filter(([k]) => k !== BIZDEV_CODE));
  // OFF면 임원(0001)의 계정별 예산을 'OFF 버전(plan.bizDevOff)'으로 치환(없으면 0원에서 시작 — 경영지원이 OFF 원장에서 채워 올린다)하고,
  // 임원 목표매출(사업개발 매출)은 0원 — 전체 목표매출·사업개발 카드·손익 매출에서 빠진다.
  // 화면 집계용이라 저장 원본은 그대로(목표매출 수정 화면은 서버에서 부서 자료를 따로 불러온다)
  const visibleDepartments = !departments
    ? []
    : bcOn
      ? departments
      : departments.map((d) => (d.code === BIZDEV_CODE ? { ...d, accounts: plan?.bizDevOff?.accounts?.length ? plan.bizDevOff.accounts : zeroAccounts(d.accounts), salesForecastRows: [] } : d));
  const budgetPrior = { ...prior2026, ...(plan?.prior2026 ?? {}) };
  const visibleBudgetPrior = bcOn ? budgetPrior : omitBizdev(budgetPrior);

  const deptMeta = tab.startsWith("dept-") ? metas.find((m) => `dept-${m.code}` === tab) : undefined;
  const conn = error
    ? { dot: "err", label: "연결 오류" }
    : health?.storage === "file"
      ? { dot: "warn", label: "로컬 파일 저장소(시험용)" }
      : health
        ? { dot: "ok", label: "MongoDB 연결됨" }
        : { dot: "", label: "연결 확인 중" };

  return (
    <>
      <header className="app-header">
        <div className="brand">
          <a href="/" className="brand-home" onClick={goHome} title="첫 화면으로">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="YOGI CORPORATION 로고 — 첫 화면으로" />
          </a>
          <h1>{year} 요기코퍼레이션 통합 예산</h1>
        </div>
        <div className="header-side no-print">
          {(conn.dot === "err" || conn.dot === "warn") && (
            <span className="conn" title={health?.database.error}>
              <span className={`dot ${conn.dot}`} />
              {conn.label}
            </span>
          )}
          <button
            type="button"
            className={`bc-toggle ${bcOn ? "on" : "off"}`}
            onClick={toggleBc}
            role="switch"
            aria-checked={bcOn}
            title="사업개발(BC) 포함/제외 — 끄면 사업개발(임원) 매출·예산이 0원이 되고, 임원 OFF 예산에 경영지원이 금액을 채워 올릴 수 있습니다(스위치 위치는 이 브라우저에만 기억)"
          >
            <span className="bc-label">사업개발(BC)</span>
            <span className="bc-switch" aria-hidden="true">
              <span className="bc-knob" />
            </span>
          </button>
          <select
            aria-label="부서 화면 열기"
            value=""
            onChange={(e) => {
              if (e.target.value) window.open(`/dept/${e.target.value}`, "_blank");
            }}
          >
            <option value="">부서 화면 열기</option>
            {metas.map((m) => (
              <option key={m.code} value={m.code}>
                {m.name} [{m.code}]
              </option>
            ))}
          </select>
          <button
            type="button"
            className="icon-button"
            aria-label="새로고침"
            title="새로고침 — 다른 화면에서 저장한 최신 자료 불러오기"
            onClick={async () => {
              await load();
              notify("최신 자료를 불러왔습니다.");
            }}
          >
            ↻
          </button>
          <UserMenu viewer={viewer} />
        </div>
      </header>
      <nav className="tabs" aria-label="통합 예산 메뉴">
        {tabs.map((t, i) => (
          <span key={t.key} style={{ display: "contents" }}>
            {(t.key === `dept-${metas[0]?.code}` || t.key === "backdata") && i > 0 && <span className="tab-sep" aria-hidden="true" />}
            <button type="button" className={navKey === t.key ? "active" : ""} onClick={() => choose(t.key)}>
              {t.label}
            </button>
          </span>
        ))}
      </nav>
      <main className="page" data-anchor={`main:${tab}`}>
        {/* 부서 탭은 그 부서 화면(/dept/코드)과 같은 자료라 같은 화면으로 본다 */}
        <PresenceLayer page={deptMeta ? `dept:${deptMeta.code}` : "unified"} where={`통합 · ${settings ? `설정 · ${settings.label}` : (tabs.find((t) => t.key === tab)?.label ?? "")}`} />
        {error && (
          <div className="banner err">
            <span>{error}</span>
            <button type="button" onClick={() => void load()}>
              다시 시도
            </button>
          </div>
        )}
        {health?.storage === "file" && (
          <div className="banner info">
            <span>
              MONGODB_URI 가 비어 있어 이 PC 의 로컬 파일(.local/dev-db)에 저장하고 있습니다 — 시험용입니다. MongoDB 주소를 <b>.local/.env</b> 의 MONGODB_URI 에 넣고 서버를 다시 켜면 MongoDB 를 씁니다.
            </span>
          </div>
        )}
        {!departments || !plan ? (
          !error && <div className="empty">불러오는 중…</div>
        ) : (
          <>
            {tab === "revenue" && (
              <RevenueOverview
                year={year}
                prevYear={prevYear}
                metas={metas}
                departments={visibleDepartments}
                channels={activeChannels(channels, plan)}
                revenue2026={revenue2026}
                plan={plan}
                onPlanSaved={setPlan}
                onDeptSaved={onDeptSaved}
              />
            )}
            {tab === "budget" && <BudgetOverview year={year} prevYear={prevYear} departments={visibleDepartments} hidden={visibility.hidden} prior2026={visibleBudgetPrior} onSelect={(code) => choose(`dept-${code}`)} onImported={() => void load()} />}
            {tab === "pnl" && (
              <PnlOverview year={year} prevYear={prevYear} departments={visibleDepartments} bcOn={bcOn} channels={activeChannels(channels, plan)} plan={plan} pnlPrior={pnlPrior} hidden={visibility.hidden} onPlanSaved={setPlan} viewer={viewer} />
            )}
            {tab === "personnel" && <PersonnelOverview year={year} departments={visibleDepartments} />}
            {deptMeta && <DeptLedgerTab key={`${deptMeta.code}-${bcOn ? "on" : "off"}`} meta={deptMeta} year={year} onSaved={onDeptSaved} prior2026Auto={prior2026[deptMeta.code] ?? 0} prior2026={plan?.prior2026?.[deptMeta.code] ?? null} cardOverrides={plan?.cardOverrides?.[deptMeta.code] ?? null} viewer={viewer} bcOn={bcOn} plan={plan} onPlanSaved={setPlan} />}
            {tab === "backdata" && <BackdataOverview departments={visibleDepartments} />}
            {settings && (
              <div className="subtabs no-print" role="tablist" aria-label="설정">
                {SETTINGS.map((t) => (
                  <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? "active" : ""} onClick={() => choose(t.key)}>
                    {t.label}
                  </button>
                ))}
              </div>
            )}
            {tab === "visibility" && <AccountVisibilityPanel year={year} metas={metas} departments={departments} pnlPrior={pnlPrior} onChanged={load} onSaved={setVisibility} />}
            {tab === "accounts" && <AccountsPanel year={year} />}
          </>
        )}
        <p className="muted no-print" style={{ marginTop: 24 }}>
          부서 화면에서 저장한 값이 몇 초 안에 자동으로 합산됩니다{syncedAt ? ` · 마지막 갱신 ${formatTime(syncedAt)}` : ""}
        </p>
      </main>
    </>
  );
}
