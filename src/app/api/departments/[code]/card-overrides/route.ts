import { z } from "zod";
import { requireAdmin } from "@/lib/auth/guard";
import { getRevenuePlan } from "@/lib/departments";
import { fail, handle, json } from "@/lib/http";
import { getStore } from "@/lib/store";
import { BUDGET_YEAR, findDeptMeta } from "@/lib/templates";
import type { DeptCardOverride } from "@/lib/types";

type Context = { params: Promise<{ code: string }> };

// 부서 상단 카드(연간 예산·월평균·입력 계정·대비·상태 등)의 라벨·값을 경영지원이 수정 — plan.cardOverrides[부서코드]에 저장.
//   카드키 → {label, value}. label·value 둘 다 비면 그 카드 제거(자동계산/기본라벨로 복귀), 부서 전체가 비면 그 부서 키 제거.
const cardSchema = z.object({ label: z.string().max(40).optional(), value: z.string().max(40).optional(), note: z.string().max(80).optional(), accounts: z.array(z.string().max(100)).max(300).optional(), negate: z.boolean().optional() });
const schema = z.object({ overrides: z.record(z.string().max(20), cardSchema) });

export const PATCH = handle(async (request: Request, { params }: Context) => {
  const { code } = await params;
  await requireAdmin(request); // 경영지원만 수정
  if (!findDeptMeta(code)) return fail("없는 부서입니다.", 404);
  const { overrides } = schema.parse(await request.json());

  // 빈 항목 정리: label·value·note·accounts·negate 모두 없는 카드는 뺀다
  const cleaned: Record<string, DeptCardOverride> = {};
  for (const [key, v] of Object.entries(overrides)) {
    const o: DeptCardOverride = {};
    if (v.label && v.label.trim()) o.label = v.label.trim();
    if (v.value && v.value.trim()) o.value = v.value.trim();
    if (v.note && v.note.trim()) o.note = v.note.trim();
    if (v.accounts) o.accounts = v.accounts;
    if (v.negate) o.negate = true; // 대비 음수(−) 표시 토글 — 켜졌을 때만 저장(끄면 자동 부호로 복귀)
    if (Object.keys(o).length) cleaned[key] = o;
  }

  // 다른 화면이 그 사이 plan 을 저장했으면 저장 번호가 바뀌므로 최신을 다시 읽어 이 부서 키만 고쳐 재저장
  for (let attempt = 0; attempt < 5; attempt++) {
    const plan = await getRevenuePlan(BUDGET_YEAR);
    const cardOverrides = { ...(plan.cardOverrides ?? {}) };
    if (Object.keys(cleaned).length) cardOverrides[code] = cleaned;
    else delete cardOverrides[code];
    const result = await getStore().savePlanRows(BUDGET_YEAR, plan.revision, { cardOverrides });
    if (result.ok) return json({ cardOverrides: result.plan?.cardOverrides?.[code] ?? null });
  }
  return fail("다른 화면에서 먼저 저장했습니다. 잠시 뒤 다시 시도해 주세요.", 409);
});
