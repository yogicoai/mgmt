"use client";

import { useEffect, useRef, useState } from "react";
import { useDepartment } from "@/hooks/useDepartment";
import { useHiddenAccounts } from "@/hooks/useHiddenAccounts";
import { useReviews } from "@/hooks/useReviews";
import { api } from "@/lib/client";
import type { BudgetAccount, DepartmentDoc, DeptCardOverride, DeptMeta, RevenuePlan } from "@/lib/types";
import { BudgetLedger } from "../budget/BudgetLedger";
import { DeptBanners } from "../budget/DeptBanners";
import { ReviewPanel } from "../budget/ReviewPanel";
import { useUi, type Viewer } from "../ui";

const BIZDEV_CODE = "0001"; // 사업개발(BC) = 임원

// 통합 대시보드의 부서 탭 — 부서 화면과 같은 원장(같은 DB 문서)을 보고 고치며, 마감/마감 해제·검토 의견을 남긴다
export function DeptLedgerTab({ meta, year, onSaved, prior2026Auto, prior2026, cardOverrides, viewer, bcOn, plan, onPlanSaved }: { meta: DeptMeta; year: number; onSaved: () => void; prior2026Auto: number; prior2026: number | null; cardOverrides: Record<string, DeptCardOverride> | null; viewer: Viewer; bcOn?: boolean; plan?: RevenuePlan | null; onPlanSaved?: (plan: RevenuePlan) => void }) {
  const { notify } = useUi();
  const state = useDepartment(meta.code, { onSaved });
  const reviews = useReviews(meta.code);
  const hiddenAccounts = useHiddenAccounts(meta.code);
  const { doc, update, statusLabel, saveNow, setClosed } = state;
  const editable = Boolean(doc && !doc.closed);
  const offMode = bcOn === false; // 사업개발(BC) OFF면 모든 부서가 각자 OFF 예산(ON과 별개)을 쓴다

  const toggleClosed = async () => {
    if (!doc) return;
    const closing = !doc.closed;
    if (!confirm(closing ? `${meta.name} 예산을 마감할까요? 부서 화면에서 더 고칠 수 없게 됩니다.` : `${meta.name} 예산 마감을 해제할까요? 부서 화면에서 다시 고칠 수 있게 됩니다.`)) return;
    try {
      await setClosed(closing);
      notify(closing ? `${meta.name} 예산을 마감했습니다.` : `${meta.name} 마감을 해제했습니다.`);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    }
  };

  if (offMode) return <OffLedger meta={meta} baseDoc={doc} loadError={state.loadError} plan={plan ?? null} onPlanSaved={onPlanSaved} viewer={viewer} prior2026Auto={prior2026Auto} prior2026={prior2026} cardOverrides={cardOverrides} />;

  return (
    <>
      <div className="section-title">
        <div>
          <h2>{meta.name} 계정별 예산</h2>
          <span className="muted">
            {year}년 계정별 원장 · 부서 화면(/dept/{meta.code})과 같은 자료입니다
          </span>
        </div>
        <div className="actions">
          <a className="button-link" href={`/dept/${meta.code}`} target="_blank" rel="noreferrer">
            부서 화면 열기 ↗
          </a>
          {editable && (
            <button
              type="button"
              onClick={async () => {
                if (await saveNow()) notify("저장했습니다.");
              }}
            >
              저장
            </button>
          )}
          {doc && (
            <button type="button" className={doc.closed ? "" : "primary"} onClick={() => void toggleClosed()}>
              {doc.closed ? "마감 해제" : "마감"}
            </button>
          )}
        </div>
      </div>
      <DeptBanners state={state} closedHint="고치려면 오른쪽 위 ‘마감 해제’를 누르세요." />
      {!doc && !state.loadError && <div className="empty">불러오는 중…</div>}
      {doc && (
        <BudgetLedger
          doc={doc}
          editable={editable}
          statusLabel={statusLabel}
          onAccountsChange={(fn) => update("accounts", fn)}
          onBeforeExport={saveNow}
          openReviews={reviews.openByAccount}
          isAdmin={viewer.isAdmin}
          master={viewer.master}
          hiddenAccounts={hiddenAccounts}
          prior2026Auto={prior2026Auto}
          prior2026={prior2026}
          cardOverrides={cardOverrides}
          onReload={async () => {
            // 계정과목 순서는 전 부서 공통 — 이 부서 문서를 다시 받고 통합 합산(손익 등)도 새로
            await state.reload();
            onSaved();
          }}
        />
      )}
      {doc && <ReviewPanel state={reviews} viewer={viewer} accounts={doc.accounts.map((a) => a.name)} deptName={meta.name} />}
    </>
  );
}

// 부서별 OFF 전용 계정별 예산 — 같은 원장 UI지만 plan.deptOff[부서코드] 에 자동 저장(ON 원장과 별개). 처음엔 ON 값 복사로 시작하고 경영지원이 차이만 수정한다.
function OffLedger({ meta, baseDoc, loadError, plan, onPlanSaved, viewer, prior2026Auto, prior2026, cardOverrides }: { meta: DeptMeta; baseDoc: DepartmentDoc | null; loadError: string | null; plan: RevenuePlan | null; onPlanSaved?: (plan: RevenuePlan) => void; viewer: Viewer; prior2026Auto: number; prior2026: number | null; cardOverrides: Record<string, DeptCardOverride> | null }) {
  const { notify } = useUi();
  const [accounts, setAccounts] = useState<BudgetAccount[] | null>(null);
  const [saving, setSaving] = useState(false);
  const inited = useRef(false);
  const planRef = useRef(plan);
  planRef.current = plan;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (!inited.current && baseDoc) {
      inited.current = true;
      const savedOff = plan?.deptOff?.[meta.code]?.accounts ?? (meta.code === BIZDEV_CODE ? plan?.bizDevOff?.accounts : undefined);
      const src = savedOff?.length ? savedOff : baseDoc.accounts; // 복사 시작: 미편집이면 ON 값 복사
      setAccounts(src.map((a) => ({ ...a, rows: a.rows.map((r) => ({ ...r, values: [...r.values] })) })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseDoc]);

  const save = async (next: BudgetAccount[]) => {
    const p = planRef.current;
    if (!p) return;
    setSaving(true);
    try {
      const deptOff = { ...(p.deptOff ?? {}), [meta.code]: { accounts: next } }; // 다른 부서 OFF 예산은 보존하고 이 부서만 갱신
      const { plan: np } = await api<{ plan: RevenuePlan }>("/api/revenue", { method: "PATCH", body: JSON.stringify({ revision: p.revision, deptOff }) });
      onPlanSaved?.(np);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setSaving(false);
    }
  };

  const onAccountsChange = (updater: (accs: BudgetAccount[]) => BudgetAccount[]) => {
    setAccounts((prev) => {
      const next = updater(prev ?? []);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(next), 700);
      return next;
    });
  };

  if (loadError) return <div className="banner err"><span>{loadError}</span></div>;
  if (!baseDoc || accounts === null) return <div className="empty">불러오는 중…</div>;
  const doc: DepartmentDoc = { ...baseDoc, accounts, closed: false };

  return (
    <>
      <div className="section-title">
        <div>
          <h2>
            {meta.name} 계정별 예산 <span className="bc-off-tag">사업개발(BC) OFF 버전</span>
          </h2>
          <span className="muted">사업개발(BC) 스위치가 OFF일 때 쓰는 {meta.name} 예산 · 여기 입력값이 OFF 집계에 반영됩니다(ON 값과 별개)</span>
        </div>
        <div className="actions">
          <span className="muted">{saving ? "저장 중…" : "자동 저장"}</span>
        </div>
      </div>
      <div className="banner info">
        <span>
          지금은 <b>사업개발(BC) OFF</b> 상태라 {meta.name} 예산을 따로 관리합니다. <b>처음엔 ON 값 복사로 시작</b>하고, 경영지원이 고친 값은 자동 저장되어 OFF일 때 전 화면 집계에 반영됩니다. (스위치를 켜면 기존 ON 예산으로 돌아갑니다.)
        </span>
      </div>
      <BudgetLedger doc={doc} editable={viewer.isAdmin} statusLabel={saving ? "저장 중" : ""} onAccountsChange={onAccountsChange} isAdmin={viewer.isAdmin} master={viewer.master} prior2026Auto={prior2026Auto} prior2026={prior2026} cardOverrides={cardOverrides} />
    </>
  );
}
