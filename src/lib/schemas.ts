import { z } from "zod";

// API 로 들어오는 값 검사 — 원본 HTML 의 validPlan/validPersonnel 규칙(12개월·유한수·1e15 미만)
const amount = z.number().refine((v) => Number.isFinite(v) && Math.abs(v) < 1e15, "금액 범위를 확인해 주세요.");
const months = z.array(amount).length(12);
const monthKey = z.string().regex(/^(?:[0-9]|1[01])$/);

export const budgetRowSchema = z.object({
  item: z.string().max(200),
  desc: z.string().max(2000),
  values: months,
  formulas: z.record(monthKey, z.string().max(500)).optional(),
  memos: z.record(monthKey, z.string().max(5000)).optional(),
  custom: z.boolean().optional(),
  locked: z.boolean().optional(),
});

export const accountSchema = z.object({
  name: z.string().min(1).max(100),
  rows: z.array(budgetRowSchema).max(500),
  masked: z.boolean().optional(), // 서버가 다시 채우므로 저장하지 않음
  lastEdit: z.object({ at: z.string(), loginId: z.string(), deptName: z.string(), ip: z.string() }).optional(), // 서버가 다시 정함
});

export const personSchema = z.object({
  code: z.string().max(10),
  dept: z.string().max(50),
  store: z.string().max(100).optional(),
  position: z.string().max(50),
  name: z.string().max(100),
  values: z.array(z.number().int().min(0).max(100_000)).length(12),
});

export const salesRowSchema = z.object({
  kind: z.string().max(50),
  values: z.array(amount.refine((v) => v >= 0, "0 이상의 금액을 입력해 주세요.")).length(12),
});

const section = <T extends z.ZodType>(data: T) => z.object({ revision: z.number().int().min(0), data });

export const departmentPatchSchema = z
  .object({
    accounts: section(z.array(accountSchema).min(1).max(100)).optional(),
    personnel: section(z.array(personSchema).max(500)).optional(),
    sales: section(z.array(salesRowSchema).max(50)).optional(),
  })
  .refine((v) => v.accounts || v.personnel || v.sales, "저장할 내용이 없습니다.");

const planRows = z
  .array(z.object({ key: z.string().max(50), label: z.string().max(100), values: z.array(amount.refine((v) => v >= 0)).length(12) }))
  .max(30);
// 수수료 행 — 음수 허용(수수료 조정·환급 등 경영지원 입력). 매출원가(cogs)는 planRows(0 이상) 유지
const feeRows = z.array(z.object({ key: z.string().max(50), label: z.string().max(100), values: months })).max(30);

const yearKey = z.string().regex(/^\d{4}$/);

// 매출 예산안 수수료·매출원가·줄 설정 — 경영지원
export const planPatchSchema = z
  .object({
    revision: z.number().int().min(0),
    fees: feeRows.optional(), // 수수료 — 음수 허용
    cogs: planRows.optional(),
    cogsRate: z.number().min(0).max(1).nullable().optional(), // (사업개발 ON) 원가율(0~1), null = 해제(수동으로)
    cogsRateOff: z.number().min(0).max(1).nullable().optional(), // 사업개발(BC) OFF 원가율(0~1), null = 해제
    prior2026: z.record(z.string().regex(/^\d{4}$/), amount.refine((v) => v >= 0)).optional(), // 팀별 2026 추정실적 입력(부서코드 → 연 금액)
    pnl2026: z.record(z.string().min(1).max(100), amount).optional(), // 손익 기준 예산안 2026 열 수정(항목명 → 금액, 영업손익 등 음수 허용)
    sgaCompare: z
      .object({ rows: z.array(z.object({ dept: z.string().min(1).max(40), budget2026: amount.refine((v) => v >= 0), actual2026: amount.refine((v) => v >= 0), budget2027: amount.refine((v) => v >= 0), note: z.string().max(2000), noteOff: z.string().max(2000).optional() })).max(30) })
      .optional(), // 판관비 예산비교 표(부서별 2026 예산·예상실적·2027 예산·주요증감내역)
    bizDevOff: z.object({ accounts: z.array(accountSchema).max(100) }).optional(), // (구버전) 임원 OFF 예산
    deptOff: z.record(z.string().regex(/^\d{4}$/), z.object({ accounts: z.array(accountSchema).max(100) })).optional(), // 부서별 OFF 계정별 예산(부서코드 → {accounts})
    erpOverride: z.array(amount.refine((v) => v >= 0)).length(12).nullable().optional(), // (ERP) 2027 목표 매출액 월별 직접 입력 · null = 자동 합계로 되돌림
    rowOrder: z.record(yearKey, z.array(z.string().max(60)).max(80)).optional(), // 매출 예산안 줄 순서(연도별)
    rowLabels: z.record(yearKey, z.record(z.string().max(60), z.string().trim().min(1, "구분명을 입력해 주세요.").max(60, "구분명은 60자까지 쓸 수 있습니다."))).optional(), // 구분명(연도별)
    rowHidden: z.record(yearKey, z.array(z.string().max(60)).max(80)).optional(), // 삭제한 줄(연도별)
    deptOrder: z.array(z.string().regex(/^\d{4}$/)).max(30).optional(), // 부서별 월별 목표매출의 부서 순서
  })
  .refine((v) => v.fees || v.cogs || v.cogsRate !== undefined || v.cogsRateOff !== undefined || v.prior2026 || v.pnl2026 || v.sgaCompare || v.bizDevOff || v.deptOff || v.erpOverride !== undefined || v.rowOrder || v.rowLabels || v.rowHidden || v.deptOrder, "저장할 내용이 없습니다.");
