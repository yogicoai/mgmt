"use client";

import { useState } from "react";
import { MONTHS, money, sum } from "@/lib/budget";
import { api, type ApiError } from "@/lib/client";
import type { RevenuePlan } from "@/lib/types";
import { MoneyInput } from "../budget/MoneyInput";
import { Modal, useUi } from "../ui";

// (ERP) 2027 목표 매출액 월별 직접 입력 — 넣으면 채널(부서 목표매출) 자동 합계 대신 이 값을 쓴다. [자동 합계로 되돌리기]로 해제
export function ErpOverrideDialog({ plan, autoErp, onSaved, onClose }: { plan: RevenuePlan; autoErp: number[]; onSaved: (plan: RevenuePlan) => void; onClose: () => void }) {
  const { notify } = useUi();
  const [values, setValues] = useState<number[]>(plan.erpOverride?.length === 12 ? plan.erpOverride.slice() : autoErp.slice());
  const [busy, setBusy] = useState(false);

  const commit = async (payload: number[] | null, message: string) => {
    setBusy(true);
    try {
      const res = await api<{ plan: RevenuePlan }>("/api/revenue", { method: "PATCH", body: JSON.stringify({ revision: plan.revision, erpOverride: payload }) });
      onSaved(res.plan);
      notify(message);
      onClose();
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409 && err.body.plan) {
        onSaved(err.body.plan as RevenuePlan);
        notify("다른 화면에서 먼저 고쳤습니다. 최신 값으로 다시 열어 주세요.", true);
        onClose();
      } else notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      className="fee-dialog"
      title="(ERP) 2027 목표 매출액 · 월별 직접 입력"
      onClose={onClose}
      footer={
        <>
          <span className="muted">연간 합계 {money(sum(values))}원 · 계산식(=…) 가능</span>
          <button type="button" disabled={busy} onClick={() => void commit(null, "자동 합계(채널 합산)로 되돌렸습니다.")}>
            자동 합계로 되돌리기
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void commit(values.map((v) => Math.max(0, v || 0)), "2027 목표 매출액을 저장했습니다.")}>
            저장
          </button>
        </>
      }
    >
      <div className="banner info">
        <span>월별 금액을 직접 지정하면 채널(부서 목표매출) 자동 합계 대신 이 값이 전체 목표매출·손익 매출액에 쓰입니다. 비우려면 [자동 합계로 되돌리기].</span>
      </div>
      <div className="fee-fields">
        {values.map((v, m) => (
          <label key={m}>
            {MONTHS[m]}
            <MoneyInput value={v} label={`2027 목표 매출액 ${MONTHS[m]}`} onCommit={(value) => setValues((list) => list.map((x, k) => (k === m ? Math.max(0, value) : x)))} />
          </label>
        ))}
      </div>
    </Modal>
  );
}
